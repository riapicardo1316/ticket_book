/**
 * Slack Channel Adapter
 *
 * Uses @slack/bolt in Socket Mode (no public URL needed).
 * Requires SLACK_BOT_TOKEN and SLACK_APP_TOKEN env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN || '';
const SLACK_APP_TOKEN = process.env.SLACK_APP_TOKEN || '';

class SlackChannelAdapter implements ChannelAdapter {
  readonly name = 'slack';
  readonly displayName = 'Slack';
  private app: any = null;
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    const { App } = await import('@slack/bolt');

    this.app = new App({
      token: SLACK_BOT_TOKEN,
      appToken: SLACK_APP_TOKEN,
      socketMode: true,
    });

    this.app.message(async ({ message, say }: any) => {
      // Ignore bot messages and message edits
      if (message.subtype) return;

      this.messageCallback?.({
        channelType: 'slack',
        channelUserId: message.user,
        text: message.text || '',
        raw: message,
      });
    });

    await this.app.start();
    this.connected = true;
    console.log('Slack bot connected via Socket Mode');
  }

  async disconnect(): Promise<void> {
    await this.app?.stop();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    try {
      // Open DM channel with user, then send
      const result = await this.app.client.conversations.open({
        users: channelUserId,
      });
      const channelId = result.channel?.id;
      if (channelId) {
        await this.app.client.chat.postMessage({
          channel: channelId,
          text,
        });
      }
    } catch (err) {
      console.error(`Slack send failed for user ${channelUserId}:`, err);
    }
  }

  async sendFile(
    channelUserId: string,
    filePath: string,
    _fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void> {
    try {
      const fs = await import('fs');
      const result = await this.app.client.conversations.open({
        users: channelUserId,
      });
      const channelId = result.channel?.id;
      if (channelId) {
        await this.app.client.files.uploadV2({
          channel_id: channelId,
          file: fs.createReadStream(filePath),
          filename: filePath.split('/').pop(),
          initial_comment: caption || '',
        });
      }
    } catch (err) {
      console.error(`Slack file send failed for user ${channelUserId}:`, err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('slack', () => {
  if (!SLACK_BOT_TOKEN || !SLACK_APP_TOKEN) return null;
  return new SlackChannelAdapter();
});

export { SlackChannelAdapter };
