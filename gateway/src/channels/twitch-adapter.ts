/**
 * Twitch Channel Adapter
 *
 * Uses Twitch IRC (TMI) protocol.
 * Requires TWITCH_BOT_TOKEN, TWITCH_BOT_USERNAME, TWITCH_CHANNEL env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';
import net from 'net';

const TWITCH_BOT_TOKEN = process.env.TWITCH_BOT_TOKEN || '';
const TWITCH_BOT_USERNAME = process.env.TWITCH_BOT_USERNAME || '';
const TWITCH_CHANNEL = process.env.TWITCH_CHANNEL || '';

class TwitchChannelAdapter implements ChannelAdapter {
  readonly name = 'twitch';
  readonly displayName = 'Twitch';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private socket: net.Socket | null = null;

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection(6667, 'irc.chat.twitch.tv', () => {
        this.socket!.write(`PASS oauth:${TWITCH_BOT_TOKEN}\r\n`);
        this.socket!.write(`NICK ${TWITCH_BOT_USERNAME}\r\n`);
        this.socket!.write(`JOIN #${TWITCH_CHANNEL}\r\n`);
        this.connected = true;
        console.log('Twitch adapter connected');
        resolve();
      });

      this.socket.on('data', (data) => {
        const lines = data.toString().split('\r\n');
        for (const line of lines) {
          if (line.startsWith('PING')) {
            this.socket!.write('PONG :tmi.twitch.tv\r\n');
            continue;
          }
          const match = line.match(
            /^:(\w+)!\w+@\w+\.tmi\.twitch\.tv PRIVMSG #\w+ :(.+)$/,
          );
          if (match) {
            this.messageCallback?.({
              channelType: 'twitch',
              channelUserId: match[1],
              text: match[2],
            });
          }
        }
      });

      this.socket.on('error', reject);
    });
  }

  async disconnect(): Promise<void> {
    this.socket?.end();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    if (!this.socket) return;
    // Twitch messages go to channel, not DM
    this.socket.write(
      `PRIVMSG #${TWITCH_CHANNEL} :@${channelUserId} ${text}\r\n`,
    );
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('twitch', () => {
  if (!TWITCH_BOT_TOKEN || !TWITCH_BOT_USERNAME) return null;
  return new TwitchChannelAdapter();
});

export { TwitchChannelAdapter };
