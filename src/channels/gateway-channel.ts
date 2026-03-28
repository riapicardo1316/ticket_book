import express from 'express';
import http from 'http';
import { logger } from '../logger.js';
import type {
  Channel,
  OnInboundMessage,
  OnChatMetadata,
  RegisteredGroup,
} from '../types.js';

interface GatewayChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  registeredGroups: () => Record<string, RegisteredGroup>;
}

export class GatewayChannel implements Channel {
  name = 'telegram';
  private opts: GatewayChannelOpts;
  private gatewayUrl: string;
  private userId: string;
  private port: number;
  private server: http.Server | null = null;

  constructor(opts: GatewayChannelOpts) {
    this.opts = opts;
    this.gatewayUrl = process.env.GATEWAY_URL || 'http://localhost:4000';
    this.userId = process.env.USER_ID || '';
    this.port = parseInt(process.env.API_PORT || '3001', 10);
  }

  async connect(): Promise<void> {
    const app = express();
    app.use(express.json());

    app.post('/api/inbound', (req, res) => {
      const { from, text, timestamp } = req.body;
      if (!from || !text) {
        res.status(400).json({ error: 'Missing from or text' });
        return;
      }

      const chatJid = from;
      const ts = timestamp || new Date().toISOString();

      this.opts.onChatMetadata(chatJid, ts, 'Telegram User', 'telegram', false);

      this.opts.onMessage(chatJid, {
        id: `tg-${Date.now()}`,
        chat_jid: chatJid,
        sender: from,
        sender_name: 'User',
        content: text,
        timestamp: ts,
        is_from_me: false,
        is_bot_message: false,
      });

      res.json({ success: true });
    });

    app.get('/api/health', (_req, res) => {
      res.json({ status: 'ok' });
    });

    this.server = http.createServer(app);
    await new Promise<void>((resolve) => {
      this.server!.listen(this.port, () => {
        logger.info({ port: this.port }, 'GatewayChannel listening');
        resolve();
      });
    });
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    const res = await fetch(`${this.gatewayUrl}/api/outbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: this.userId, text }),
    });
    if (!res.ok) {
      throw new Error(`Gateway outbound failed: ${res.status}`);
    }
  }

  isConnected(): boolean {
    return this.server !== null;
  }

  ownsJid(jid: string): boolean {
    return jid.startsWith('tg:');
  }

  async disconnect(): Promise<void> {
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
