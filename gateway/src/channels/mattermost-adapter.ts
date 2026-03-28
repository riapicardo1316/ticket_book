/**
 * Mattermost Channel Adapter
 *
 * Uses Mattermost WebSocket API.
 * Requires MATTERMOST_URL, MATTERMOST_TOKEN env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';
import { WebSocket } from 'ws';

const MATTERMOST_URL = process.env.MATTERMOST_URL || '';
const MATTERMOST_TOKEN = process.env.MATTERMOST_TOKEN || '';

class MattermostChannelAdapter implements ChannelAdapter {
  readonly name = 'mattermost';
  readonly displayName = 'Mattermost';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private ws: WebSocket | null = null;

  async connect(): Promise<void> {
    const wsUrl = MATTERMOST_URL.replace(/^http/, 'ws') + '/api/v4/websocket';
    this.ws = new WebSocket(wsUrl);

    this.ws.on('open', () => {
      // Authenticate
      this.ws!.send(
        JSON.stringify({
          seq: 1,
          action: 'authentication_challenge',
          data: { token: MATTERMOST_TOKEN },
        }),
      );
      this.connected = true;
      console.log('Mattermost adapter connected');
    });

    this.ws.on('message', (data) => {
      try {
        const event = JSON.parse(data.toString());
        if (event.event === 'posted') {
          const post = JSON.parse(event.data.post);
          this.messageCallback?.({
            channelType: 'mattermost',
            channelUserId: post.user_id,
            text: post.message,
            raw: event,
          });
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
    try {
      await fetch(`${MATTERMOST_URL}/api/v4/posts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${MATTERMOST_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel_id: channelUserId,
          message: text,
        }),
      });
    } catch (err) {
      console.error('Mattermost send failed:', err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('mattermost', () => {
  if (!MATTERMOST_URL || !MATTERMOST_TOKEN) return null;
  return new MattermostChannelAdapter();
});

export { MattermostChannelAdapter };
