import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';

import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { google } from 'googleapis';
import pino from 'pino';
import { WebSocket, WebSocketServer } from 'ws';

import { DATA_DIR, MAIN_GROUP_FOLDER, STORE_DIR } from './config.js';
import { readEnvFile, removeEnvValues, writeEnvValue } from './env.js';
import { logger } from './logger.js';
import { RegisteredGroup } from './types.js';

const API_PORT = parseInt(process.env.API_PORT || '3001', 10);
const FRONTEND_PORT = parseInt(process.env.FRONTEND_PORT || '5173', 10);
const FRONTEND_ORIGIN = `http://localhost:${FRONTEND_PORT}`;

export interface ApiDeps {
  getWhatsAppStatus?: () => boolean;
  registerGroup?: (jid: string, group: RegisteredGroup) => void;
  fetchGroups?: () => Promise<
    Array<{ jid: string; name: string; participantCount: number }>
  >;
  hasMainGroup?: () => boolean;
  clearRegisteredGroups?: () => void;
}

export function startApi(deps: ApiDeps): http.Server {
  const app = express();
  // Track whether WhatsApp was authenticated via the onboarding QR flow
  let whatsappAuthedViaOnboarding = false;

  app.use(express.json());

  // CORS for Vite dev server
  app.use((_req, res, next) => {
    res.header('Access-Control-Allow-Origin', FRONTEND_ORIGIN);
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    if (_req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // --- Google OAuth ---

  app.get('/api/auth/google/url', (_req, res) => {
    const env = readEnvFile(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      res.status(500).json({
        error:
          'Google OAuth not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env',
      });
      return;
    }
    const oauth2 = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      `${FRONTEND_ORIGIN}/callback`,
    );
    const url = oauth2.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/spreadsheets.readonly',
      ],
    });
    res.json({ url });
  });

  app.get('/api/auth/google/callback', async (req, res) => {
    const code = req.query.code as string;
    if (!code) {
      res.status(400).json({ error: 'Missing authorization code' });
      return;
    }
    const env = readEnvFile(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
    const oauth2 = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      `${FRONTEND_ORIGIN}/callback`,
    );
    try {
      const { tokens } = await oauth2.getToken(code);
      if (tokens.refresh_token) {
        writeEnvValue('GOOGLE_REFRESH_TOKEN', tokens.refresh_token);
      }
      if (tokens.access_token) {
        writeEnvValue('GOOGLE_ACCESS_TOKEN', tokens.access_token);
      }
      res.json({ success: true });
    } catch (err: unknown) {
      logger.error({ err }, 'Google OAuth token exchange failed');
      res.status(500).json({ error: 'Token exchange failed' });
    }
  });

  app.get('/api/auth/status', (_req, res) => {
    const env = readEnvFile(['GOOGLE_REFRESH_TOKEN']);
    // WhatsApp is "connected" for onboarding if:
    // 1. It was authenticated via the onboarding QR in this session, OR
    // 2. A main group is already registered (onboarding was completed before)
    const whatsappReady =
      whatsappAuthedViaOnboarding || (deps.hasMainGroup?.() ?? false);
    res.json({
      google: !!env.GOOGLE_REFRESH_TOKEN,
      whatsapp: whatsappReady,
    });
  });

  // --- Groups ---

  app.get('/api/groups', async (_req, res) => {
    try {
      if (!deps.fetchGroups) {
        res.status(500).json({ error: 'Groups fetcher not available' });
        return;
      }
      const groups = await deps.fetchGroups();
      res.json({ groups });
    } catch (err: unknown) {
      logger.error({ err }, 'Failed to fetch WhatsApp groups');
      const message =
        err instanceof Error ? err.message : 'Failed to fetch groups';
      res.status(500).json({ error: message });
    }
  });

  // --- Logout / Reset ---

  app.post('/api/reset', (_req, res) => {
    logger.info('Onboarding reset requested — flushing auth data');
    try {
      // 1. Clear WhatsApp auth
      const authDir = path.join(STORE_DIR, 'auth');
      if (fs.existsSync(authDir)) {
        for (const file of fs.readdirSync(authDir)) {
          fs.unlinkSync(path.join(authDir, file));
        }
      }

      // 2. Clear Google tokens from .env
      removeEnvValues(['GOOGLE_REFRESH_TOKEN', 'GOOGLE_ACCESS_TOKEN']);

      // 3. Clear registered groups from database
      if (deps.clearRegisteredGroups) {
        deps.clearRegisteredGroups();
      }

      // 4. Clear discovery profile
      const discoveryDir = path.join(DATA_DIR, 'discovery', MAIN_GROUP_FOLDER);
      if (fs.existsSync(discoveryDir)) {
        for (const file of fs.readdirSync(discoveryDir)) {
          fs.unlinkSync(path.join(discoveryDir, file));
        }
      }

      whatsappAuthedViaOnboarding = false;

      res.json({
        success: true,
        message: 'Logout complete. NanoClaw will restart.',
      });

      setTimeout(() => {
        logger.info('Reset complete — restarting NanoClaw');
        process.exit(0);
      }, 500);
    } catch (err: unknown) {
      logger.error({ err }, 'Reset failed');
      const message = err instanceof Error ? err.message : 'Reset failed';
      res.status(500).json({ error: message });
    }
  });

  // --- Setup Complete ---

  app.post('/api/setup/complete', async (req, res) => {
    const { groupJid, groupName } = req.body;
    if (!groupJid || !groupName) {
      res.status(400).json({ error: 'Missing groupJid or groupName' });
      return;
    }

    try {
      if (deps.registerGroup) {
        deps.registerGroup(groupJid, {
          name: groupName,
          folder: MAIN_GROUP_FOLDER,
          trigger: '',
          added_at: new Date().toISOString(),
        });
      }

      res.json({
        success: true,
        message: 'Setup complete. NanoClaw will restart.',
      });

      // Give response time to send, then exit so launchd restarts with full config
      setTimeout(() => {
        logger.info('Onboarding complete — restarting NanoClaw');
        process.exit(0);
      }, 1000);
    } catch (err: unknown) {
      logger.error({ err }, 'Setup complete failed');
      const message = err instanceof Error ? err.message : 'Setup failed';
      res.status(500).json({ error: message });
    }
  });

  // --- HTTP Server + WebSocket ---

  const server = http.createServer(app);

  // WhatsApp QR WebSocket
  const wss = new WebSocketServer({ noServer: true });
  let activeQrClient: WebSocket | null = null;

  server.on('upgrade', (request, socket, head) => {
    if (request.url === '/api/whatsapp/qr') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    // Clear stale references
    if (
      activeQrClient &&
      activeQrClient.readyState !== WebSocket.OPEN &&
      activeQrClient.readyState !== WebSocket.CONNECTING
    ) {
      activeQrClient = null;
    }
    if (activeQrClient) {
      ws.send(
        JSON.stringify({
          type: 'error',
          message: 'Another session is already connecting',
        }),
      );
      ws.close();
      return;
    }
    activeQrClient = ws;

    ws.on('close', () => {
      activeQrClient = null;
    });

    startWhatsAppAuth(ws).catch((err) => {
      logger.error({ err }, 'WhatsApp auth via WebSocket failed');
      ws.send(
        JSON.stringify({ type: 'error', message: 'Authentication failed' }),
      );
      ws.close();
      activeQrClient = null;
    });
  });

  async function startWhatsAppAuth(ws: WebSocket): Promise<void> {
    const authDir = path.join(process.cwd(), 'store', 'auth');
    fs.mkdirSync(authDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    // If already authenticated, skip QR (check me.id since registered may be false)
    if (state.creds.me?.id) {
      whatsappAuthedViaOnboarding = true;
      ws.send(JSON.stringify({ type: 'connected' }));
      ws.close();
      activeQrClient = null;
      return;
    }

    const waLogger = pino({ level: 'warn' });
    const { version } = await fetchLatestWaWebVersion({}).catch(() => ({
      version: undefined,
    }));

    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, waLogger),
      },
      printQRInTerminal: false,
      logger: waLogger,
      browser: Browsers.macOS('Chrome'),
    });

    const cleanup = () => {
      try {
        sock.end(undefined);
      } catch {}
      activeQrClient = null;
    };

    ws.on('close', cleanup);

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'qr', data: qr }));
      }

      if (connection === 'open') {
        logger.info('WhatsApp authenticated via onboarding');
        whatsappAuthedViaOnboarding = true;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'connected' }));
          ws.close();
        }
        // Let creds save before ending socket
        setTimeout(() => {
          try {
            sock.end(undefined);
          } catch {}
        }, 2000);
        activeQrClient = null;
      }

      if (connection === 'close') {
        const reason = (
          lastDisconnect?.error as { output?: { statusCode?: number } }
        )?.output?.statusCode;
        if (reason === DisconnectReason.loggedOut) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Logged out' }));
            ws.close();
          }
          cleanup();
        } else if (reason === 515) {
          // Stream error after pairing — reconnect to finish handshake
          logger.info(
            'WhatsApp 515 stream error during onboarding — reconnecting',
          );
          startWhatsAppAuth(ws).catch(() => cleanup());
        }
      }
    });
  }

  server.listen(API_PORT, () => {
    logger.info({ port: API_PORT }, 'Onboarding API started');
  });

  return server;
}
