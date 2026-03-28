import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { google } from 'googleapis';
import { v4 as uuidv4 } from 'uuid';
import {
  FRONTEND_BASE_PATH,
  FRONTEND_ORIGIN,
  GATEWAY_PORT,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  LINK_TOKEN_EXPIRY_MINUTES,
  ENABLE_WEBHOOKS,
  ENABLE_ADMIN_UI,
  ENABLE_COST_TRACKING,
  ENABLE_CANVAS,
} from './config.js';
import {
  createUser,
  getUserByEmail,
  getUserById,
  updateUser,
  createLinkToken,
  deleteUser,
  getUserChannels,
  linkUserChannel,
  unlinkUserChannel,
} from './db.js';
import { setOnLinkedCallback } from './bot.js';
import { forwardToTelegram } from './router.js';
import { startContainer, stopContainer } from './containers.js';
import { getXBotStatus } from './x-scheduler.js';
import { getModelCatalog } from './models/model-registry.js';
import { getUsageSummary } from './cost-tracker.js';
import { ssrfProtection } from './security.js';
import type { UserQueue } from './user-queue.js';
import type { ChannelManager } from './channels/index.js';

// Session tracking: map session tokens to user IDs
export const sessions = new Map<string, string>();

let activeChannelManager: ChannelManager | null = null;

export function setChannelManager(cm: ChannelManager): void {
  activeChannelManager = cm;
}

export function startApi(
  userQueue?: UserQueue,
  channelManager?: ChannelManager | null,
): http.Server {
  if (channelManager) activeChannelManager = channelManager;

  const app = express();
  app.use(express.json());
  app.use(
    cors({
      origin: true,
      methods: ['GET', 'POST', 'OPTIONS', 'DELETE'],
      credentials: true,
    }),
  );

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/x-bot/status', (_req, res) => {
    res.json(getXBotStatus());
  });

  // --- Google OAuth ---

  app.get('/api/auth/google/url', (_req, res) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      res.status(500).json({ error: 'Google OAuth not configured' });
      return;
    }
    const oauth2 = new google.auth.OAuth2(
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      `${FRONTEND_ORIGIN}${FRONTEND_BASE_PATH}/callback`,
    );
    const url = oauth2.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/calendar',
        'https://www.googleapis.com/auth/spreadsheets',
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
    const redirectUri = `${FRONTEND_ORIGIN}${FRONTEND_BASE_PATH}/callback`;
    console.log('OAuth callback:', {
      code: code.slice(0, 20) + '...',
      redirectUri,
    });
    const oauth2 = new google.auth.OAuth2(
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      redirectUri,
    );
    try {
      const { tokens } = await oauth2.getToken(code);
      console.log('OAuth token exchange successful');
      oauth2.setCredentials(tokens);

      const people = google.oauth2({ version: 'v2', auth: oauth2 });
      const { data } = await people.userinfo.get();
      const email = data.email!;

      let user = getUserByEmail(email);
      if (!user) {
        const userId = uuidv4();
        createUser(userId, email);
        user = getUserById(userId);
      }

      updateUser(user!.id, {
        google_access_token: tokens.access_token || null,
        google_refresh_token: tokens.refresh_token || null,
      });

      const sessionToken = uuidv4();
      sessions.set(sessionToken, user!.id);

      res.json({ success: true, sessionToken });
    } catch (err) {
      console.error('Google OAuth failed:', err);
      res.status(500).json({ error: 'Token exchange failed' });
    }
  });

  app.get('/api/auth/status', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.json({ google: false, messenger: null, messengerConnected: false });
      return;
    }
    const user = getUserById(userId);
    if (!user) {
      res.json({ google: false, messenger: null, messengerConnected: false });
      return;
    }
    res.json({
      google: !!user.google_refresh_token,
      messenger: user.messenger,
      messengerConnected: !!user.telegram_user_id || user.status === 'active',
    });
  });

  // --- Messenger Selection ---

  app.post('/api/onboarding/messenger', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const { messenger } = req.body;
    if (messenger !== 'whatsapp' && messenger !== 'telegram') {
      res
        .status(400)
        .json({ error: 'Invalid messenger. Must be "whatsapp" or "telegram"' });
      return;
    }
    updateUser(userId, { messenger });
    res.json({ success: true });
  });

  // --- Telegram Link ---

  app.get('/api/onboarding/telegram/link', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const token = uuidv4();
    const expiresAt = new Date(
      Date.now() + LINK_TOKEN_EXPIRY_MINUTES * 60 * 1000,
    ).toISOString();
    createLinkToken(token, userId, expiresAt);
    res.json({ url: `https://t.me/SynthAssistBot?start=${token}` });
  });

  // --- Outbound: containers POST here to send messages to users ---

  app.post('/api/outbound', async (req, res) => {
    const { userId, text } = req.body;
    if (!userId || !text) {
      res.status(400).json({ error: 'Missing userId or text' });
      return;
    }
    try {
      await forwardToTelegram(userId, text);
      res.json({ success: true });
    } catch (err) {
      console.error('Outbound failed:', err);
      res.status(500).json({ error: 'Failed to send message' });
    }
  });

  // --- Setup Complete ---

  app.post('/api/onboarding/complete', async (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const user = getUserById(userId);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { groupJid, groupName } = req.body;

    try {
      if (!user.container_id) {
        await startContainer(
          userId,
          user.messenger!,
          user.google_access_token,
          user.google_refresh_token,
        );
      }

      if (user.messenger === 'whatsapp' && groupJid) {
        const updated = getUserById(userId)!;
        await fetch(
          `http://localhost:${updated.container_port}/api/setup/complete`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ groupJid, groupName }),
          },
        );
      }

      res.json({ success: true });
    } catch (err) {
      console.error('Setup complete failed:', err);
      res.status(500).json({ error: 'Failed to complete setup' });
    }
  });

  // --- Reset ---

  app.post('/api/reset', async (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    try {
      await stopContainer(userId);
      deleteUser(userId);
      sessions.delete(sessionToken);
      res.json({ success: true });
    } catch (err) {
      console.error('Reset failed:', err);
      res.status(500).json({ error: 'Reset failed' });
    }
  });

  // --- Channel Management ---

  app.get('/api/channels/status', (_req, res) => {
    if (!activeChannelManager) {
      res.json({ channels: [], enabled: false });
      return;
    }
    res.json({ channels: activeChannelManager.getStatus(), enabled: true });
  });

  app.post('/api/channels/:name/link', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const { channelUserId } = req.body;
    if (!channelUserId) {
      res.status(400).json({ error: 'Missing channelUserId' });
      return;
    }
    linkUserChannel(userId, req.params.name, channelUserId);
    res.json({ success: true });
  });

  app.post('/api/channels/:name/unlink', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    unlinkUserChannel(userId, req.params.name);
    res.json({ success: true });
  });

  app.get('/api/channels/user/:userId', (req, res) => {
    const channels = getUserChannels(req.params.userId);
    res.json({ channels });
  });

  // --- Models API ---

  app.get('/api/models', (_req, res) => {
    res.json({ models: getModelCatalog() });
  });

  // --- Usage/Cost API ---

  if (ENABLE_COST_TRACKING) {
    app.get('/api/usage/:userId', (req, res) => {
      res.json(getUsageSummary(req.params.userId));
    });
  }

  // --- Webhooks (feature-flagged) ---

  if (ENABLE_WEBHOOKS) {
    import('./webhooks/webhook-handler.js')
      .then(({ registerWebhookRoutes }) => {
        registerWebhookRoutes(app, (userId, prompt) => {
          userQueue?.sendMessage(userId, prompt);
        });
      })
      .catch((err) => console.warn('Webhook routes failed to load:', err));
  }

  // --- Admin UI (feature-flagged) ---

  if (ENABLE_ADMIN_UI) {
    import('./admin.js')
      .then(({ registerAdminRoutes }) => {
        registerAdminRoutes(app, activeChannelManager, userQueue);
      })
      .catch((err) => console.warn('Admin routes failed to load:', err));
  }

  const server = http.createServer(app);

  // --- Canvas WebSocket (feature-flagged) ---

  if (ENABLE_CANVAS) {
    import('./canvas/canvas-server.js')
      .then(({ initCanvasServer }) => {
        initCanvasServer(server);
        console.log('Canvas WebSocket server initialized');
      })
      .catch((err) => console.warn('Canvas server failed to init:', err));
  }

  // --- Telegram Linking WebSocket ---

  const telegramWss = new WebSocketServer({ noServer: true });
  const pendingLinks = new Map<string, WebSocket>();

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
    console.log('WS upgrade request:', url.pathname);
    if (url.pathname === '/api/onboarding/telegram/status') {
      telegramWss.handleUpgrade(request, socket, head, (ws) => {
        telegramWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  telegramWss.on('connection', (ws, req) => {
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const sessionToken = url.searchParams.get('session');
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    console.log('WS connection:', {
      sessionToken: sessionToken?.slice(0, 8),
      userId: userId?.slice(0, 8),
      activeSessions: sessions.size,
    });
    if (!userId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Not authenticated' }));
      ws.close();
      return;
    }
    pendingLinks.set(userId, ws);
    ws.on('close', () => pendingLinks.delete(userId));
  });

  setOnLinkedCallback(async (userId, telegramUserId) => {
    console.log('onLinked callback:', {
      userId: userId.slice(0, 8),
      telegramUserId,
      pendingLinksCount: pendingLinks.size,
      pendingLinkKeys: [...pendingLinks.keys()].map((k) => k.slice(0, 8)),
    });
    const ws = pendingLinks.get(userId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      console.log('Sending linked event to WebSocket');
      ws.send(JSON.stringify({ type: 'linked', telegramUserId }));
      ws.close();
      pendingLinks.delete(userId);
    } else {
      console.log('No WebSocket found for user or WS not open:', {
        hasWs: !!ws,
        readyState: ws?.readyState,
      });
    }

    // Auto-provision so the agent is ready for the user's first reply
    try {
      const user = getUserById(userId);
      if (user && user.status !== 'active') {
        await startContainer(
          userId,
          user.messenger!,
          user.google_access_token,
          user.google_refresh_token,
        );
      }
    } catch (err) {
      console.error('Auto-provision on link failed:', err);
    }
  });

  server.listen(GATEWAY_PORT, () => {
    console.log(`Gateway API listening on port ${GATEWAY_PORT}`);
  });

  return server;
}
