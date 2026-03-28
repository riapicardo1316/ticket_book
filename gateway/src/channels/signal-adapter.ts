/**
 * Signal Channel Adapter
 *
 * Uses Signal CLI REST API for messaging.
 * Requires SIGNAL_CLI_URL and SIGNAL_PHONE_NUMBER env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const SIGNAL_CLI_URL = process.env.SIGNAL_CLI_URL || '';
const SIGNAL_PHONE_NUMBER = process.env.SIGNAL_PHONE_NUMBER || '';

class SignalChannelAdapter implements ChannelAdapter {
  readonly name = 'signal';
  readonly displayName = 'Signal';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  async connect(): Promise<void> {
    // Poll for messages via Signal CLI REST API
    this.pollTimer = setInterval(() => this.pollMessages(), 2000);
    this.connected = true;
    console.log('Signal adapter connected via REST API');
  }

  async disconnect(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    try {
      await fetch(`${SIGNAL_CLI_URL}/v2/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          number: SIGNAL_PHONE_NUMBER,
          recipients: [channelUserId],
        }),
      });
    } catch (err) {
      console.error(`Signal send failed:`, err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  private async pollMessages(): Promise<void> {
    try {
      const res = await fetch(
        `${SIGNAL_CLI_URL}/v1/receive/${SIGNAL_PHONE_NUMBER}`,
      );
      if (!res.ok) return;
      const messages = (await res.json()) as any[];
      for (const msg of messages) {
        if (msg.envelope?.dataMessage?.message) {
          this.messageCallback?.({
            channelType: 'signal',
            channelUserId: msg.envelope.source,
            text: msg.envelope.dataMessage.message,
            raw: msg,
          });
        }
      }
    } catch {
      /* ignore poll errors */
    }
  }
}

registerChannel('signal', () => {
  if (!SIGNAL_CLI_URL || !SIGNAL_PHONE_NUMBER) return null;
  return new SignalChannelAdapter();
});

export { SignalChannelAdapter };
