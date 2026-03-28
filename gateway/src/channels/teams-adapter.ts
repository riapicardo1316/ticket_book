/**
 * Microsoft Teams Channel Adapter
 *
 * Uses Microsoft Graph API for messaging.
 * Requires TEAMS_APP_ID, TEAMS_APP_SECRET, TEAMS_TENANT_ID env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const TEAMS_APP_ID = process.env.TEAMS_APP_ID || '';
const TEAMS_APP_SECRET = process.env.TEAMS_APP_SECRET || '';
const TEAMS_TENANT_ID = process.env.TEAMS_TENANT_ID || '';

class TeamsChannelAdapter implements ChannelAdapter {
  readonly name = 'teams';
  readonly displayName = 'Microsoft Teams';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private accessToken: string | null = null;

  async connect(): Promise<void> {
    // Get OAuth token
    const tokenRes = await fetch(
      `https://login.microsoftonline.com/${TEAMS_TENANT_ID}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: TEAMS_APP_ID,
          client_secret: TEAMS_APP_SECRET,
          scope: 'https://graph.microsoft.com/.default',
          grant_type: 'client_credentials',
        }),
      },
    );
    const tokenData = (await tokenRes.json()) as { access_token: string };
    this.accessToken = tokenData.access_token;
    this.connected = true;
    console.log('Teams adapter connected');
  }

  async disconnect(): Promise<void> {
    this.accessToken = null;
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    if (!this.accessToken) return;
    try {
      await fetch(
        `https://graph.microsoft.com/v1.0/users/${channelUserId}/chats`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            body: { content: text, contentType: 'text' },
          }),
        },
      );
    } catch (err) {
      console.error('Teams send failed:', err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('teams', () => {
  if (!TEAMS_APP_ID || !TEAMS_APP_SECRET || !TEAMS_TENANT_ID) return null;
  return new TeamsChannelAdapter();
});

export { TeamsChannelAdapter };
