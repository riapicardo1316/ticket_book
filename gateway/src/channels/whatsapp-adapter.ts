/**
 * WhatsApp Channel Adapter
 *
 * Uses Baileys (WhiskeySockets) for WhatsApp Web multi-device.
 * Requires WHATSAPP_AUTH_DIR env var pointing to auth state directory.
 */

import type { ChannelAdapter, InboundMessageCallback } from './types.js';
import { registerChannel } from './registry.js';

const WHATSAPP_ENABLED = process.env.WHATSAPP_ENABLED === 'true';
const WHATSAPP_AUTH_DIR = process.env.WHATSAPP_AUTH_DIR || '';

class WhatsAppChannelAdapter implements ChannelAdapter {
  readonly name = 'whatsapp';
  readonly displayName = 'WhatsApp';
  private sock: any = null;
  private connected = false;
  private messageCallback: InboundMessageCallback | null = null;

  async connect(): Promise<void> {
    const {
      default: makeWASocket,
      useMultiFileAuthState,
      DisconnectReason,
    } = await import('@whiskeysockets/baileys');

    const { state, saveCreds } = await useMultiFileAuthState(WHATSAPP_AUTH_DIR);

    this.sock = makeWASocket({
      auth: state,
      printQRInTerminal: true,
    });

    this.sock.ev.on('creds.update', saveCreds);

    this.sock.ev.on('connection.update', (update: any) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'close') {
        const shouldReconnect =
          lastDisconnect?.error?.output?.statusCode !==
          DisconnectReason.loggedOut;
        console.warn(
          'WhatsApp connection closed',
          lastDisconnect?.error?.message,
        );
        if (shouldReconnect) {
          this.connect().catch(console.error);
        } else {
          this.connected = false;
        }
      } else if (connection === 'open') {
        this.connected = true;
        console.log('WhatsApp connected');
      }
    });

    this.sock.ev.on('messages.upsert', ({ messages }: any) => {
      for (const msg of messages) {
        if (msg.key.fromMe) continue;
        const text =
          msg.message?.conversation ||
          msg.message?.extendedTextMessage?.text ||
          '';
        if (!text) continue;

        const jid = msg.key.remoteJid || '';
        this.messageCallback?.({
          channelType: 'whatsapp',
          channelUserId: jid,
          text,
          raw: msg,
        });
      }
    });
  }

  async disconnect(): Promise<void> {
    this.sock?.end();
    this.connected = false;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async sendMessage(channelUserId: string, text: string): Promise<void> {
    if (!this.sock) return;
    await this.sock.sendMessage(channelUserId, { text });
  }

  async sendFile(
    channelUserId: string,
    filePath: string,
    fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void> {
    if (!this.sock) return;
    const fs = await import('fs');
    const buffer = fs.readFileSync(filePath);

    if (fileType === 'photo') {
      await this.sock.sendMessage(channelUserId, { image: buffer, caption });
    } else {
      await this.sock.sendMessage(channelUserId, {
        document: buffer,
        fileName: filePath.split('/').pop(),
        caption,
      });
    }
  }

  onMessage(callback: InboundMessageCallback): void {
    this.messageCallback = callback;
  }
}

registerChannel('whatsapp', () => {
  if (!WHATSAPP_ENABLED || !WHATSAPP_AUTH_DIR) return null;
  return new WhatsAppChannelAdapter();
});

export { WhatsAppChannelAdapter };
