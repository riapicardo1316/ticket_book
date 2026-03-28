/**
 * Telegram Channel Adapter
 *
 * Wraps the existing bot.ts into the ChannelAdapter interface.
 * This is a thin wrapper — all actual Telegram logic stays in bot.ts.
 * The adapter delegates to bot.ts functions, adding no new behavior.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import {
  startBot,
  stopBot,
  setOnMessageCallback,
  sendTelegramMessage,
  sendTelegramFile,
} from '../bot.js';
import { TELEGRAM_BOT_TOKEN } from '../config.js';
import { registerChannel } from './registry.js';

class TelegramChannelAdapter implements ChannelAdapter {
  readonly name = 'telegram';
  readonly displayName = 'Telegram';
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    if (!TELEGRAM_BOT_TOKEN) {
      throw new Error('TELEGRAM_BOT_TOKEN not set');
    }

    // Wire bot.ts messages to the adapter callback
    setOnMessageCallback((_userId, telegramUserId, text) => {
      this.messageCallback?.({
        channelType: 'telegram',
        channelUserId: telegramUserId,
        text,
      });
    });

    await startBot();
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    stopBot();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    await sendTelegramMessage(channelUserId, text);
  }

  async sendFile(
    channelUserId: string,
    filePath: string,
    fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void> {
    await sendTelegramFile(channelUserId, filePath, fileType, caption);
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

// Register with the channel registry
registerChannel('telegram', () => {
  if (!TELEGRAM_BOT_TOKEN) return null;
  return new TelegramChannelAdapter();
});

export { TelegramChannelAdapter };
