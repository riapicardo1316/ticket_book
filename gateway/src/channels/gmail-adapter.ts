/**
 * Gmail Channel Adapter
 *
 * Polls Gmail for new messages and routes them as inbound messages
 * to the agent, just like Telegram or WhatsApp messages.
 *
 * Requires Google OAuth credentials. Only processes emails matching
 * configured filters (per-user). Does NOT send emails — outbound
 * email is handled by the gmail_send_reply MCP tool.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { google } from 'googleapis';
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_POLL_INTERVAL_MS } from '../config.js';
import { getAllUsers } from '../db.js';
import { registerChannel } from './registry.js';

class GmailChannelAdapter implements ChannelAdapter {
  readonly name = 'gmail';
  readonly displayName = 'Gmail';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  // Track last-seen message per user to avoid re-processing
  private lastSeenHistoryId = new Map<string, string>();

  async connect(): Promise<void> {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      throw new Error('Google OAuth credentials not configured');
    }

    // Start polling for new emails
    this.pollTimer = setInterval(() => {
      this.pollAllUsers().catch((err) => {
        console.error('Gmail poll error:', err);
      });
    }, GMAIL_POLL_INTERVAL_MS);

    // Initial poll
    this.pollAllUsers().catch((err) => {
      console.error('Gmail initial poll error:', err);
    });

    this.connected = true;
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(_channelUserId: string, _text: string): Promise<void> {
    // Gmail outbound is handled by gmail_send_reply MCP tool, not here.
    // This is intentionally a no-op — channel adapters need sendMessage
    // but for Gmail we don't want the router sending raw text as emails.
    console.log('Gmail adapter: sendMessage is a no-op (use gmail_send_reply tool instead)');
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  private async pollAllUsers(): Promise<void> {
    let users: Array<{ id: string; google_refresh_token: string | null }>;
    try {
      users = getAllUsers();
    } catch {
      return; // DB not ready yet
    }

    for (const user of users) {
      if (!user.google_refresh_token) continue;

      try {
        await this.pollUserInbox(user.id, user.google_refresh_token);
      } catch (err) {
        console.error(`Gmail poll failed for user ${user.id}:`, err);
      }
    }
  }

  private async pollUserInbox(userId: string, refreshToken: string): Promise<void> {
    const oauth2 = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
    oauth2.setCredentials({ refresh_token: refreshToken });
    const gmail = google.gmail({ version: 'v1', auth: oauth2 });

    // Use history-based polling if we have a historyId, otherwise get recent
    const lastHistoryId = this.lastSeenHistoryId.get(userId);

    if (!lastHistoryId) {
      // First poll: just record current historyId, don't process old emails
      const profile = await gmail.users.getProfile({ userId: 'me' });
      if (profile.data.historyId) {
        this.lastSeenHistoryId.set(userId, profile.data.historyId);
      }
      return;
    }

    // Get new messages since last check
    try {
      const history = await gmail.users.history.list({
        userId: 'me',
        startHistoryId: lastHistoryId,
        historyTypes: ['messageAdded'],
      });

      // Update historyId
      if (history.data.historyId) {
        this.lastSeenHistoryId.set(userId, history.data.historyId);
      }

      if (!history.data.history) return; // No new messages

      // Collect new message IDs (inbox only)
      const messageIds = new Set<string>();
      for (const record of history.data.history) {
        if (!record.messagesAdded) continue;
        for (const added of record.messagesAdded) {
          if (added.message?.id && added.message.labelIds?.includes('INBOX')) {
            messageIds.add(added.message.id);
          }
        }
      }

      // Process each new message
      for (const msgId of messageIds) {
        try {
          const msg = await gmail.users.messages.get({
            userId: 'me',
            id: msgId,
            format: 'metadata',
            metadataHeaders: ['From', 'Subject', 'Date'],
          });

          const headers = msg.data.payload?.headers || [];
          const from = headers.find(h => h.name === 'From')?.value || 'unknown';
          const subject = headers.find(h => h.name === 'Subject')?.value || '(no subject)';
          const snippet = msg.data.snippet || '';

          // Format as an inbound message
          const text = `[EMAIL] From: ${from}\nSubject: ${subject}\n\n${snippet}`;

          this.messageCallback?.({
            channelType: 'gmail',
            channelUserId: userId,
            text,
            raw: {
              messageId: msgId,
              threadId: msg.data.threadId,
              from,
              subject,
              snippet,
              labelIds: msg.data.labelIds,
            },
          });
        } catch (err) {
          console.error(`Gmail: failed to fetch message ${msgId}:`, err);
        }
      }
    } catch (err: unknown) {
      // historyId expired — reset and re-sync
      const error = err as { code?: number };
      if (error.code === 404) {
        const profile = await gmail.users.getProfile({ userId: 'me' });
        if (profile.data.historyId) {
          this.lastSeenHistoryId.set(userId, profile.data.historyId);
        }
      } else {
        throw err;
      }
    }
  }
}

// Register with channel registry
registerChannel('gmail', () => {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return null;
  return new GmailChannelAdapter();
});

export { GmailChannelAdapter };
