/**
 * Discord Channel Adapter
 *
 * Uses discord.js to connect to Discord as a bot.
 * Requires DISCORD_BOT_TOKEN env var.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';

class DiscordChannelAdapter implements ChannelAdapter {
  readonly name = 'discord';
  readonly displayName = 'Discord';
  private client: any = null;
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    const { Client, GatewayIntentBits } = await import('discord.js');

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    this.client.on('messageCreate', (message: any) => {
      // Ignore bot's own messages
      if (message.author.bot) return;

      this.messageCallback?.({
        channelType: 'discord',
        channelUserId: message.author.id,
        text: message.content,
        raw: message,
      });
    });

    await this.client.login(DISCORD_BOT_TOKEN);
    this.connected = true;
    console.log(`Discord bot connected as ${this.client.user?.tag}`);
  }

  async disconnect(): Promise<void> {
    await this.client?.destroy();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    try {
      const user = await this.client.users.fetch(channelUserId);
      const dm = await user.createDM();
      // Discord has a 2000 char limit per message
      if (text.length <= 2000) {
        await dm.send(text);
      } else {
        // Split into chunks
        for (let i = 0; i < text.length; i += 2000) {
          await dm.send(text.slice(i, i + 2000));
        }
      }
    } catch (err) {
      console.error(`Discord send failed for user ${channelUserId}:`, err);
    }
  }

  async sendFile(
    channelUserId: string,
    filePath: string,
    _fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void> {
    try {
      const user = await this.client.users.fetch(channelUserId);
      const dm = await user.createDM();
      await dm.send({ content: caption || '', files: [filePath] });
    } catch (err) {
      console.error(`Discord file send failed for user ${channelUserId}:`, err);
    }
  }

  async setTyping(channelUserId: string): Promise<void> {
    try {
      const user = await this.client.users.fetch(channelUserId);
      const dm = await user.createDM();
      await dm.sendTyping();
    } catch {
      /* ignore */
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('discord', () => {
  if (!DISCORD_BOT_TOKEN) return null;
  return new DiscordChannelAdapter();
});

export { DiscordChannelAdapter };
