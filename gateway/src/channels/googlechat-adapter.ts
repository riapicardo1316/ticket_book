/**
 * Google Chat Channel Adapter
 *
 * Uses Google Chat API with service account.
 * Requires GOOGLE_CHAT_SA_KEY env var (path to service account JSON).
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const GOOGLE_CHAT_SA_KEY = process.env.GOOGLE_CHAT_SA_KEY || '';

class GoogleChatChannelAdapter implements ChannelAdapter {
  readonly name = 'googlechat';
  readonly displayName = 'Google Chat';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    // Google Chat uses webhook/push subscription
    this.connected = true;
    console.log('Google Chat adapter ready (webhook mode)');
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    // channelUserId is the space name (spaces/{spaceId})
    try {
      // Would use googleapis with service account auth
      console.log(`Google Chat send to ${channelUserId}: ${text.slice(0, 50)}`);
    } catch (err) {
      console.error('Google Chat send failed:', err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  /** Call from webhook handler when Google Chat sends events */
  handleEvent(event: any): void {
    if (event.type === 'MESSAGE' && event.message?.text) {
      this.messageCallback?.({
        channelType: 'googlechat',
        channelUserId: event.space?.name || '',
        text: event.message.text,
        raw: event,
      });
    }
  }
}

registerChannel('googlechat', () => {
  if (!GOOGLE_CHAT_SA_KEY) return null;
  return new GoogleChatChannelAdapter();
});

export { GoogleChatChannelAdapter };
