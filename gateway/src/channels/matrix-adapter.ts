/**
 * Matrix Channel Adapter
 *
 * Uses Matrix client-server API.
 * Requires MATRIX_HOMESERVER, MATRIX_ACCESS_TOKEN env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const MATRIX_HOMESERVER = process.env.MATRIX_HOMESERVER || '';
const MATRIX_ACCESS_TOKEN = process.env.MATRIX_ACCESS_TOKEN || '';

class MatrixChannelAdapter implements ChannelAdapter {
  readonly name = 'matrix';
  readonly displayName = 'Matrix';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private syncToken: string | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  async connect(): Promise<void> {
    this.pollTimer = setInterval(() => this.syncMessages(), 3000);
    this.connected = true;
    console.log('Matrix adapter connected');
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
      const txnId = `txn-${Date.now()}`;
      await fetch(
        `${MATRIX_HOMESERVER}/_matrix/client/v3/rooms/${channelUserId}/send/m.room.message/${txnId}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${MATRIX_ACCESS_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ msgtype: 'm.text', body: text }),
        },
      );
    } catch (err) {
      console.error('Matrix send failed:', err);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  private async syncMessages(): Promise<void> {
    try {
      const url = `${MATRIX_HOMESERVER}/_matrix/client/v3/sync?timeout=1000${this.syncToken ? `&since=${this.syncToken}` : ''}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${MATRIX_ACCESS_TOKEN}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as any;
      this.syncToken = data.next_batch;

      const rooms = data.rooms?.join || {};
      for (const [roomId, room] of Object.entries(rooms) as any[]) {
        for (const event of room.timeline?.events || []) {
          if (event.type === 'm.room.message' && event.content?.body) {
            this.messageCallback?.({
              channelType: 'matrix',
              channelUserId: roomId,
              text: event.content.body,
              raw: event,
            });
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
}

registerChannel('matrix', () => {
  if (!MATRIX_HOMESERVER || !MATRIX_ACCESS_TOKEN) return null;
  return new MatrixChannelAdapter();
});

export { MatrixChannelAdapter };
