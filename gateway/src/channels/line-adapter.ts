/**
 * LINE Channel Adapter
 *
 * Uses LINE Messaging API.
 * Requires LINE_CHANNEL_TOKEN and LINE_CHANNEL_SECRET env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const LINE_CHANNEL_TOKEN = process.env.LINE_CHANNEL_TOKEN || '';
const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET || '';

class LineChannelAdapter implements ChannelAdapter {
  readonly name = 'line';
  readonly displayName = 'LINE';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    // LINE uses webhook-based messaging — requires Express route
    this.connected = true;
    console.log('LINE adapter ready (webhook mode)');
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    try {
      await fetch('https://api.line.me/v2/bot/message/push', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${LINE_CHANNEL_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: channelUserId,
          messages: [{ type: 'text', text }],
        }),
      });
    } catch (err) {
      console.error('LINE send failed:', err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  /** Call from webhook handler when LINE sends events */
  handleWebhookEvent(event: any): void {
    if (event.type === 'message' && event.message?.type === 'text') {
      this.messageCallback?.({
        channelType: 'line',
        channelUserId: event.source?.userId || '',
        text: event.message.text,
        raw: event,
      });
    }
  }
}

registerChannel('line', () => {
  if (!LINE_CHANNEL_TOKEN) return null;
  return new LineChannelAdapter();
});

export { LineChannelAdapter };
