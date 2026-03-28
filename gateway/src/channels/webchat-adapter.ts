/**
 * WebChat Channel Adapter
 *
 * Built-in web chat using Express + WebSocket.
 * Always available (no external credentials needed).
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';
import { WebSocket, WebSocketServer } from 'ws';

class WebChatChannelAdapter implements ChannelAdapter {
  readonly name = 'webchat';
  readonly displayName = 'Web Chat';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private clients = new Map<string, WebSocket>();
  private wss: WebSocketServer | null = null;

  async connect(): Promise<void> {
    // WebSocket server is created separately and attached to the HTTP server
    // This adapter just tracks state
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    for (const ws of this.clients.values()) {
      ws.close();
    }
    this.clients.clear();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    const ws = this.clients.get(channelUserId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'message', text }));
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }

  /** Called by the HTTP server to register a new WebSocket client */
  registerClient(userId: string, ws: WebSocket): void {
    this.clients.set(userId, ws);
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'message' && msg.text) {
          this.messageCallback?.({
            channelType: 'webchat',
            channelUserId: userId,
            text: msg.text,
          });
        }
      } catch {
        /* ignore */
      }
    });
    ws.on('close', () => this.clients.delete(userId));
  }
}

registerChannel('webchat', () => new WebChatChannelAdapter());

export { WebChatChannelAdapter };
