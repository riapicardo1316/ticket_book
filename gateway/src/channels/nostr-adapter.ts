/**
 * Nostr Channel Adapter
 *
 * Uses Nostr protocol via WebSocket relay connections.
 * Requires NOSTR_PRIVATE_KEY and NOSTR_RELAY_URL env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';
import { WebSocket } from 'ws';

const NOSTR_PRIVATE_KEY = process.env.NOSTR_PRIVATE_KEY || '';
const NOSTR_RELAY_URL = process.env.NOSTR_RELAY_URL || 'wss://relay.damus.io';

class NostrChannelAdapter implements ChannelAdapter {
  readonly name = 'nostr';
  readonly displayName = 'Nostr';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private ws: WebSocket | null = null;

  async connect(): Promise<void> {
    this.ws = new WebSocket(NOSTR_RELAY_URL);

    this.ws.on('open', () => {
      // Subscribe to DMs
      this.ws!.send(JSON.stringify(['REQ', 'dm-sub', { kinds: [4] }]));
      this.connected = true;
      console.log('Nostr adapter connected');
    });

    this.ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (Array.isArray(msg) && msg[0] === 'EVENT') {
          const event = msg[2];
          if (event.kind === 4) {
            this.messageCallback?.({
              channelType: 'nostr',
              channelUserId: event.pubkey,
              text: event.content,
              raw: event,
            });
          }
        }
      } catch {
        /* ignore */
      }
    });

    this.ws.on('close', () => {
      this.connected = false;
    });
  }

  async disconnect(): Promise<void> {
    this.ws?.close();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    // Simplified: would need proper Nostr event signing
    console.log(
      `Nostr send to ${channelUserId.slice(0, 8)}: ${text.slice(0, 50)}`,
    );
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('nostr', () => {
  if (!NOSTR_PRIVATE_KEY) return null;
  return new NostrChannelAdapter();
});

export { NostrChannelAdapter };
