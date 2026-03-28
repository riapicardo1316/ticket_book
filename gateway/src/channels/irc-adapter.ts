/**
 * IRC Channel Adapter
 *
 * Uses raw IRC protocol via net sockets.
 * Requires IRC_SERVER, IRC_NICK env vars.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';
import net from 'net';

const IRC_SERVER = process.env.IRC_SERVER || '';
const IRC_PORT = parseInt(process.env.IRC_PORT || '6667', 10);
const IRC_NICK = process.env.IRC_NICK || 'synthbot';

class IrcChannelAdapter implements ChannelAdapter {
  readonly name = 'irc';
  readonly displayName = 'IRC';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;
  private socket: net.Socket | null = null;

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection(IRC_PORT, IRC_SERVER, () => {
        this.socket!.write(`NICK ${IRC_NICK}\r\n`);
        this.socket!.write(`USER ${IRC_NICK} 0 * :Synth Bot\r\n`);
        this.connected = true;
        console.log('IRC adapter connected');
        resolve();
      });

      this.socket.on('data', (data) => {
        const lines = data.toString().split('\r\n');
        for (const line of lines) {
          if (line.startsWith('PING')) {
            this.socket!.write(`PONG${line.slice(4)}\r\n`);
            continue;
          }
          // Parse PRIVMSG
          const match = line.match(/^:(\S+)!\S+ PRIVMSG (\S+) :(.+)$/);
          if (match) {
            this.messageCallback?.({
              channelType: 'irc',
              channelUserId: match[1],
              text: match[3],
            });
          }
        }
      });

      this.socket.on('error', reject);
    });
  }

  async disconnect(): Promise<void> {
    this.socket?.end('QUIT :Goodbye\r\n');
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    if (!this.socket) return;
    // Split long messages
    const lines = text.split('\n');
    for (const line of lines) {
      this.socket.write(`PRIVMSG ${channelUserId} :${line}\r\n`);
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('irc', () => {
  if (!IRC_SERVER) return null;
  return new IrcChannelAdapter();
});

export { IrcChannelAdapter };
