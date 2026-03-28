# Multi-Messenger Onboarding Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add Telegram as an alternative messenger during onboarding, managed by a Gateway Service that hosts a shared `@SynthBot`, routes messages to per-user NanoClaw containers, and handles the full onboarding flow.

**Architecture:** New `gateway/` project (Node.js + Express + grammy + dockerode + SQLite) sits between the onboarding frontend and per-user NanoClaw Docker containers. Frontend gets a new "Pick Messenger" step, Telegram connection screen, and branching logic. NanoClaw gets a new `GatewayChannel` for receiving/sending messages via the Gateway.

**Tech Stack:** Gateway: grammy, express, ws, dockerode, better-sqlite3, googleapis, uuid. Frontend: React 19, Vite, TypeScript. NanoClaw: existing stack + new GatewayChannel.

---

### Task 1: Gateway Project Scaffolding

**Files:**
- Create: `gateway/package.json`
- Create: `gateway/tsconfig.json`
- Create: `gateway/src/config.ts`
- Create: `gateway/src/index.ts`

**Step 1: Create gateway directory and package.json**

```bash
mkdir -p gateway/src gateway/data
```

```json
// gateway/package.json
{
  "name": "nanoclaw-gateway",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "build": "tsc",
    "dev": "node --watch dist/index.js",
    "start": "node dist/index.js"
  },
  "dependencies": {
    "better-sqlite3": "^11.0.0",
    "cors": "^2.8.5",
    "dockerode": "^4.0.0",
    "express": "^5.1.0",
    "googleapis": "^148.0.0",
    "grammy": "^1.35.0",
    "uuid": "^11.1.0",
    "ws": "^8.18.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.8",
    "@types/cors": "^2.8.17",
    "@types/dockerode": "^3.3.31",
    "@types/express": "^5.0.0",
    "@types/uuid": "^10.0.0",
    "@types/ws": "^8.5.10",
    "typescript": "^5.5.0"
  }
}
```

```json
// gateway/tsconfig.json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "declaration": true
  },
  "include": ["src"],
  "exclude": ["node_modules", "dist"]
}
```

**Step 2: Create config.ts**

```typescript
// gateway/src/config.ts
export const GATEWAY_PORT = parseInt(process.env.GATEWAY_PORT || '4000', 10);
export const FRONTEND_PORT = parseInt(process.env.FRONTEND_PORT || '5174', 10);
export const FRONTEND_ORIGIN = `http://localhost:${FRONTEND_PORT}`;

export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
export const NANOCLAW_IMAGE = process.env.NANOCLAW_IMAGE || 'nanoclaw:latest';

export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
export const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';

export const LINK_TOKEN_EXPIRY_MINUTES = 10;
export const CONTAINER_PORT_START = 3001;
export const HEALTH_CHECK_INTERVAL_MS = 30_000;
```

**Step 3: Create minimal index.ts entry point**

```typescript
// gateway/src/index.ts
import { GATEWAY_PORT } from './config.js';

async function main(): Promise<void> {
  console.log(`Gateway starting on port ${GATEWAY_PORT}...`);
  // TODO: initialize db, api, bot, container manager
  console.log('Gateway ready');
}

main().catch((err) => {
  console.error('Failed to start Gateway:', err);
  process.exit(1);
});
```

**Step 4: Install dependencies and verify build**

Run: `cd gateway && npm install && npm run build`
Expected: Clean compile, no errors.

**Step 5: Commit**

```bash
git add gateway/
git commit -m "feat(gateway): scaffold gateway project with config and entry point"
```

---

### Task 2: Gateway Database

**Files:**
- Create: `gateway/src/db.ts`

**Step 1: Implement database module**

```typescript
// gateway/src/db.ts
import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'data', 'gateway.db');

let db: Database.Database;

export function initDatabase(): void {
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      google_access_token TEXT,
      google_refresh_token TEXT,
      messenger TEXT,
      telegram_user_id TEXT,
      container_id TEXT,
      container_port INTEGER,
      status TEXT NOT NULL DEFAULT 'onboarding',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS link_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );
  `);
}

export interface UserRow {
  id: string;
  email: string;
  google_access_token: string | null;
  google_refresh_token: string | null;
  messenger: string | null;
  telegram_user_id: string | null;
  container_id: string | null;
  container_port: number | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export function createUser(id: string, email: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, email, status, created_at, updated_at) VALUES (?, ?, 'onboarding', ?, ?)`
  ).run(id, email, now, now);
}

export function getUserById(id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function getUserByEmail(email: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
}

export function getUserByTelegramId(telegramUserId: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE telegram_user_id = ?').get(telegramUserId) as UserRow | undefined;
}

export function updateUser(id: string, fields: Partial<Omit<UserRow, 'id' | 'created_at'>>): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const column = key === 'updatedAt' ? 'updated_at' : key;
    sets.push(`${column} = ?`);
    values.push(value);
  }
  sets.push('updated_at = ?');
  values.push(new Date().toISOString());
  values.push(id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteUser(id: string): void {
  db.prepare('DELETE FROM link_tokens WHERE user_id = ?').run(id);
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
}

export function createLinkToken(token: string, userId: string, expiresAt: string): void {
  db.prepare(
    'INSERT INTO link_tokens (token, user_id, expires_at) VALUES (?, ?, ?)'
  ).run(token, userId, expiresAt);
}

export function consumeLinkToken(token: string): UserRow | undefined {
  const row = db.prepare(
    `SELECT lt.user_id, lt.used, lt.expires_at FROM link_tokens lt WHERE lt.token = ?`
  ).get(token) as { user_id: string; used: number; expires_at: string } | undefined;

  if (!row) return undefined;
  if (row.used) return undefined;
  if (new Date(row.expires_at) < new Date()) return undefined;

  db.prepare('UPDATE link_tokens SET used = 1 WHERE token = ?').run(token);
  return getUserById(row.user_id);
}

export function getNextAvailablePort(startPort: number): number {
  const row = db.prepare(
    'SELECT MAX(container_port) as max_port FROM users WHERE container_port IS NOT NULL'
  ).get() as { max_port: number | null };
  return row.max_port ? row.max_port + 1 : startPort;
}
```

**Step 2: Wire database into index.ts**

```typescript
// gateway/src/index.ts — update to:
import { GATEWAY_PORT } from './config.js';
import { initDatabase } from './db.js';

async function main(): Promise<void> {
  console.log(`Gateway starting on port ${GATEWAY_PORT}...`);
  initDatabase();
  console.log('Database initialized');
  // TODO: api, bot, container manager
  console.log('Gateway ready');
}

main().catch((err) => {
  console.error('Failed to start Gateway:', err);
  process.exit(1);
});
```

**Step 3: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 4: Commit**

```bash
git add gateway/src/db.ts gateway/src/index.ts
git commit -m "feat(gateway): add SQLite database with users and link_tokens tables"
```

---

### Task 3: Gateway API Scaffold

**Files:**
- Create: `gateway/src/api.ts`
- Modify: `gateway/src/index.ts`

**Step 1: Create Express API with health check and CORS**

```typescript
// gateway/src/api.ts
import express from 'express';
import cors from 'cors';
import http from 'http';
import { FRONTEND_ORIGIN, GATEWAY_PORT } from './config.js';

export function startApi(): http.Server {
  const app = express();
  app.use(express.json());
  app.use(cors({ origin: FRONTEND_ORIGIN, methods: ['GET', 'POST', 'OPTIONS'] }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const server = http.createServer(app);

  server.listen(GATEWAY_PORT, () => {
    console.log(`Gateway API listening on port ${GATEWAY_PORT}`);
  });

  return server;
}
```

**Step 2: Wire into index.ts**

Update `gateway/src/index.ts`:

```typescript
import { GATEWAY_PORT } from './config.js';
import { initDatabase } from './db.js';
import { startApi } from './api.js';

async function main(): Promise<void> {
  console.log(`Gateway starting on port ${GATEWAY_PORT}...`);
  initDatabase();
  const server = startApi();
  console.log('Gateway ready');
}

main().catch((err) => {
  console.error('Failed to start Gateway:', err);
  process.exit(1);
});
```

**Step 3: Build and test**

Run: `cd gateway && npm run build && node dist/index.js &`
Then: `curl http://localhost:4000/api/health`
Expected: `{"status":"ok"}`

Kill the background process after testing.

**Step 4: Commit**

```bash
git add gateway/src/api.ts gateway/src/index.ts
git commit -m "feat(gateway): add Express API with health endpoint"
```

---

### Task 4: Gateway Google OAuth Endpoints

**Files:**
- Modify: `gateway/src/api.ts`

**Step 1: Add Google OAuth URL and callback endpoints**

Add to `gateway/src/api.ts` inside `startApi()`, before the server.listen:

```typescript
import { google } from 'googleapis';
import { v4 as uuidv4 } from 'uuid';
import {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  FRONTEND_ORIGIN,
} from './config.js';
import {
  createUser,
  getUserByEmail,
  updateUser,
} from './db.js';

// Inside startApi():

  // Session tracking: map session tokens to user IDs
  // For local dev, we use a simple in-memory map. Production would use signed cookies.
  const sessions = new Map<string, string>(); // sessionToken -> userId

  function getOrCreateSession(req: express.Request, res: express.Response): string {
    let token = req.headers['x-session-token'] as string | undefined;
    if (token && sessions.has(token)) return sessions.get(token)!;
    token = uuidv4();
    res.setHeader('X-Session-Token', token);
    return ''; // No user yet
  }

  app.get('/api/auth/google/url', (_req, res) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      res.status(500).json({ error: 'Google OAuth not configured' });
      return;
    }
    const oauth2 = new google.auth.OAuth2(
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      `${FRONTEND_ORIGIN}/callback`,
    );
    const url = oauth2.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/userinfo.email',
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
    const oauth2 = new google.auth.OAuth2(
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      `${FRONTEND_ORIGIN}/callback`,
    );
    try {
      const { tokens } = await oauth2.getToken(code);
      oauth2.setCredentials(tokens);

      // Get user email
      const people = google.oauth2({ version: 'v2', auth: oauth2 });
      const { data } = await people.userinfo.get();
      const email = data.email!;

      // Create or get user
      let user = getUserByEmail(email);
      if (!user) {
        const userId = uuidv4();
        createUser(userId, email);
        user = { id: userId, email } as any;
      }

      // Store tokens
      updateUser(user!.id, {
        google_access_token: tokens.access_token || null,
        google_refresh_token: tokens.refresh_token || null,
      });

      // Set session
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
```

Add the missing import for `getUserById` as well.

**Step 2: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 3: Commit**

```bash
git add gateway/src/api.ts
git commit -m "feat(gateway): add Google OAuth and auth status endpoints"
```

---

### Task 5: Gateway Messenger Selection + Telegram Link Endpoints

**Files:**
- Modify: `gateway/src/api.ts`

**Step 1: Add messenger choice and Telegram link endpoints**

Add to `gateway/src/api.ts` inside `startApi()`:

```typescript
import { LINK_TOKEN_EXPIRY_MINUTES } from './config.js';
import { createLinkToken } from './db.js';

  app.post('/api/onboarding/messenger', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const { messenger } = req.body;
    if (messenger !== 'whatsapp' && messenger !== 'telegram') {
      res.status(400).json({ error: 'Invalid messenger. Must be "whatsapp" or "telegram"' });
      return;
    }
    updateUser(userId, { messenger });
    res.json({ success: true });
  });

  app.get('/api/onboarding/telegram/link', (req, res) => {
    const sessionToken = req.headers['x-session-token'] as string;
    const userId = sessionToken ? sessions.get(sessionToken) : undefined;
    if (!userId) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const token = uuidv4();
    const expiresAt = new Date(Date.now() + LINK_TOKEN_EXPIRY_MINUTES * 60 * 1000).toISOString();
    createLinkToken(token, userId, expiresAt);
    res.json({ url: `https://t.me/SynthBot?start=${token}` });
  });
```

**Step 2: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 3: Commit**

```bash
git add gateway/src/api.ts
git commit -m "feat(gateway): add messenger selection and Telegram link endpoints"
```

---

### Task 6: Telegram Bot with /start Linking

**Files:**
- Create: `gateway/src/bot.ts`
- Modify: `gateway/src/api.ts` (add WebSocket for telegram status)
- Modify: `gateway/src/index.ts`

**Step 1: Create Telegram bot module**

```typescript
// gateway/src/bot.ts
import { Bot } from 'grammy';
import { TELEGRAM_BOT_TOKEN } from './config.js';
import { consumeLinkToken, getUserByTelegramId, updateUser } from './db.js';

type OnLinked = (userId: string, telegramUserId: string) => void;

let onLinkedCallback: OnLinked | undefined;

export function setOnLinkedCallback(cb: OnLinked): void {
  onLinkedCallback = cb;
}

let bot: Bot;

// Message forwarding callback
type OnTelegramMessage = (userId: string, telegramUserId: string, text: string) => void;
let onMessageCallback: OnTelegramMessage | undefined;

export function setOnMessageCallback(cb: OnTelegramMessage): void {
  onMessageCallback = cb;
}

export async function startBot(): Promise<Bot> {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN not set');
  }

  bot = new Bot(TELEGRAM_BOT_TOKEN);

  bot.command('start', async (ctx) => {
    const payload = ctx.match; // The part after /start
    if (!payload) {
      await ctx.reply('Welcome! Visit nanoclaw.com to get started.');
      return;
    }

    // Try to consume the link token
    const user = consumeLinkToken(payload);
    if (!user) {
      await ctx.reply('This link has expired or is invalid. Please try again from the setup page.');
      return;
    }

    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) {
      await ctx.reply('Could not identify your Telegram account. Please try again.');
      return;
    }

    // Link the Telegram user to the NanoClaw user
    updateUser(user.id, { telegram_user_id: telegramUserId });

    await ctx.reply("Connected! Setting up your assistant — you'll hear from me in a moment.");

    if (onLinkedCallback) {
      onLinkedCallback(user.id, telegramUserId);
    }
  });

  // Handle regular messages
  bot.on('message:text', async (ctx) => {
    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) return;

    const user = getUserByTelegramId(telegramUserId);
    if (!user) {
      await ctx.reply('Your assistant is not set up yet. Visit nanoclaw.com to get started.');
      return;
    }

    if (user.status === 'paused') {
      await ctx.reply('Your assistant is currently paused.');
      return;
    }

    if (onMessageCallback) {
      onMessageCallback(user.id, telegramUserId, ctx.message.text);
    }
  });

  await bot.start();
  console.log('Telegram bot started (@SynthBot)');
  return bot;
}

export async function sendTelegramMessage(telegramUserId: string, text: string): Promise<void> {
  await bot.api.sendMessage(parseInt(telegramUserId), text);
}

export function stopBot(): void {
  bot?.stop();
}
```

**Step 2: Add Telegram status WebSocket to api.ts**

Add to `gateway/src/api.ts`:

```typescript
import { WebSocket, WebSocketServer } from 'ws';
import { setOnLinkedCallback } from './bot.js';

// Inside startApi(), before server.listen:

  // Telegram linking WebSocket
  const telegramWss = new WebSocketServer({ noServer: true });
  const pendingLinks = new Map<string, WebSocket>(); // userId -> ws

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url!, `http://${request.headers.host}`);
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
    if (!userId) {
      ws.send(JSON.stringify({ type: 'error', message: 'Not authenticated' }));
      ws.close();
      return;
    }
    pendingLinks.set(userId, ws);
    ws.on('close', () => pendingLinks.delete(userId));
  });

  setOnLinkedCallback((userId, telegramUserId) => {
    const ws = pendingLinks.get(userId);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'linked', telegramUserId }));
      ws.close();
      pendingLinks.delete(userId);
    }
  });
```

**Step 3: Wire bot into index.ts**

```typescript
// gateway/src/index.ts
import { GATEWAY_PORT } from './config.js';
import { initDatabase } from './db.js';
import { startApi } from './api.js';
import { startBot } from './bot.js';

async function main(): Promise<void> {
  console.log(`Gateway starting on port ${GATEWAY_PORT}...`);
  initDatabase();
  startApi();

  try {
    await startBot();
  } catch (err) {
    console.warn('Telegram bot failed to start:', err);
    console.warn('Telegram onboarding will not be available');
  }

  console.log('Gateway ready');
}

main().catch((err) => {
  console.error('Failed to start Gateway:', err);
  process.exit(1);
});
```

**Step 4: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 5: Commit**

```bash
git add gateway/src/bot.ts gateway/src/api.ts gateway/src/index.ts
git commit -m "feat(gateway): add Telegram bot with /start linking and status WebSocket"
```

---

### Task 7: Gateway Message Routing

**Files:**
- Create: `gateway/src/router.ts`
- Modify: `gateway/src/api.ts` (add /api/outbound endpoint)
- Modify: `gateway/src/bot.ts` (wire message callback)

**Step 1: Create router module**

```typescript
// gateway/src/router.ts
import { getUserByTelegramId, getUserById, type UserRow } from './db.js';
import { sendTelegramMessage } from './bot.js';

/**
 * Forward an inbound Telegram message to the user's NanoClaw container.
 */
export async function forwardToContainer(user: UserRow, text: string): Promise<void> {
  if (!user.container_port) {
    console.warn(`No container for user ${user.id}, dropping message`);
    return;
  }

  const url = `http://localhost:${user.container_port}/api/inbound`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `tg:${user.telegram_user_id}`,
        text,
        timestamp: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      console.error(`Container returned ${res.status} for user ${user.id}`);
    }
  } catch (err) {
    console.error(`Failed to forward to container for user ${user.id}:`, err);
  }
}

/**
 * Send an outbound message from a container back to the user's Telegram.
 */
export async function forwardToTelegram(userId: string, text: string): Promise<void> {
  const user = getUserById(userId);
  if (!user || !user.telegram_user_id) {
    console.warn(`No Telegram user for ${userId}, dropping outbound message`);
    return;
  }
  await sendTelegramMessage(user.telegram_user_id, text);
}
```

**Step 2: Add /api/outbound endpoint to api.ts**

Add to `gateway/src/api.ts`:

```typescript
import { forwardToTelegram } from './router.js';

  // Outbound: containers POST here to send messages to users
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
```

**Step 3: Wire Telegram message handler in bot.ts**

Update `gateway/src/bot.ts` — the `setOnMessageCallback` is already in place. Wire it in `index.ts`:

```typescript
// gateway/src/index.ts — add after startBot():
import { setOnMessageCallback } from './bot.js';
import { forwardToContainer } from './router.js';
import { getUserByTelegramId } from './db.js';

// After startBot():
  setOnMessageCallback((userId, telegramUserId, text) => {
    const user = getUserByTelegramId(telegramUserId);
    if (user) {
      forwardToContainer(user, text).catch((err) => {
        console.error('Failed to forward message:', err);
      });
    }
  });
```

**Step 4: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 5: Commit**

```bash
git add gateway/src/router.ts gateway/src/api.ts gateway/src/bot.ts gateway/src/index.ts
git commit -m "feat(gateway): add message routing between Telegram and containers"
```

---

### Task 8: Gateway Container Management

**Files:**
- Create: `gateway/src/containers.ts`
- Modify: `gateway/src/api.ts` (add setup complete endpoint)
- Modify: `gateway/src/index.ts`

**Step 1: Create container management module**

```typescript
// gateway/src/containers.ts
import Dockerode from 'dockerode';
import { NANOCLAW_IMAGE, CONTAINER_PORT_START, GATEWAY_PORT } from './config.js';
import { getNextAvailablePort, updateUser, getUserById } from './db.js';

const docker = new Dockerode();

export interface ContainerInfo {
  containerId: string;
  port: number;
}

export async function startContainer(
  userId: string,
  messenger: string,
  googleAccessToken: string | null,
  googleRefreshToken: string | null,
): Promise<ContainerInfo> {
  const port = getNextAvailablePort(CONTAINER_PORT_START);
  const containerName = `nanoclaw-${userId.slice(0, 8)}`;

  // Create volumes for persistence
  const storeName = `nanoclaw-${userId.slice(0, 8)}-store`;
  const dataName = `nanoclaw-${userId.slice(0, 8)}-data`;

  const env = [
    `MESSENGER=${messenger}`,
    `GATEWAY_URL=http://host.docker.internal:${GATEWAY_PORT}`,
    `USER_ID=${userId}`,
    `API_PORT=${port}`,
  ];
  if (googleAccessToken) env.push(`GOOGLE_ACCESS_TOKEN=${googleAccessToken}`);
  if (googleRefreshToken) env.push(`GOOGLE_REFRESH_TOKEN=${googleRefreshToken}`);

  const container = await docker.createContainer({
    Image: NANOCLAW_IMAGE,
    name: containerName,
    Env: env,
    HostConfig: {
      PortBindings: {
        [`${port}/tcp`]: [{ HostPort: `${port}` }],
      },
      Binds: [
        `${storeName}:/app/store`,
        `${dataName}:/app/data`,
      ],
    },
    ExposedPorts: {
      [`${port}/tcp`]: {},
    },
  });

  await container.start();

  updateUser(userId, {
    container_id: containerName,
    container_port: port,
    status: 'active',
  });

  console.log(`Started container ${containerName} on port ${port} for user ${userId}`);
  return { containerId: containerName, port };
}

export async function stopContainer(userId: string): Promise<void> {
  const user = getUserById(userId);
  if (!user?.container_id) return;

  try {
    const container = docker.getContainer(user.container_id);
    await container.stop({ t: 5 });
    await container.remove();
    console.log(`Stopped container ${user.container_id}`);
  } catch (err) {
    console.warn(`Failed to stop container ${user.container_id}:`, err);
  }

  updateUser(userId, {
    container_id: null,
    container_port: null,
    status: 'paused',
  });
}

export async function healthCheck(userId: string): Promise<boolean> {
  const user = getUserById(userId);
  if (!user?.container_port) return false;

  try {
    const res = await fetch(`http://localhost:${user.container_port}/api/health`);
    return res.ok;
  } catch {
    return false;
  }
}
```

**Step 2: Add setup complete and reset endpoints to api.ts**

Add to `gateway/src/api.ts`:

```typescript
import { startContainer, stopContainer } from './containers.js';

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

    const { groupJid, groupName } = req.body; // Only for WhatsApp

    try {
      // Start container if not already running
      if (!user.container_id) {
        await startContainer(
          userId,
          user.messenger!,
          user.google_access_token,
          user.google_refresh_token,
        );
      }

      // For WhatsApp: register group in container
      if (user.messenger === 'whatsapp' && groupJid) {
        const updated = getUserById(userId)!;
        await fetch(`http://localhost:${updated.container_port}/api/setup/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ groupJid, groupName }),
        });
      }

      res.json({ success: true });
    } catch (err) {
      console.error('Setup complete failed:', err);
      res.status(500).json({ error: 'Failed to complete setup' });
    }
  });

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
```

**Step 3: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 4: Commit**

```bash
git add gateway/src/containers.ts gateway/src/api.ts
git commit -m "feat(gateway): add container lifecycle management and setup endpoints"
```

---

### Task 9: NanoClaw GatewayChannel

**Files:**
- Create: `src/channels/gateway-channel.ts`

**Step 1: Implement GatewayChannel**

```typescript
// src/channels/gateway-channel.ts
import express from 'express';
import http from 'http';
import { logger } from '../logger.js';
import type { Channel, NewMessage } from '../types.js';

interface GatewayChannelOpts {
  onMessage: (chatJid: string, message: NewMessage) => void;
  onChatMetadata: (
    chatJid: string,
    timestamp: string,
    name?: string,
    channel?: string,
    isGroup?: boolean,
  ) => void;
  registeredGroups: () => Record<string, unknown>;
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
    // Start internal HTTP server for receiving messages from Gateway
    const app = express();
    app.use(express.json());

    app.post('/api/inbound', (req, res) => {
      const { from, text, timestamp } = req.body;
      if (!from || !text) {
        res.status(400).json({ error: 'Missing from or text' });
        return;
      }

      const msg: NewMessage = {
        jid: from,
        sender: from,
        text,
        timestamp: timestamp || new Date().toISOString(),
        isGroup: false,
        pushName: 'User',
      };

      this.opts.onMessage(from, msg);
      this.opts.onChatMetadata(from, msg.timestamp, 'Telegram User', 'telegram', false);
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
```

**Step 2: Build and verify**

Run: `npm run build`
Expected: Clean compile.

**Step 3: Commit**

```bash
git add src/channels/gateway-channel.ts
git commit -m "feat: add GatewayChannel for Telegram message forwarding via Gateway"
```

---

### Task 10: NanoClaw Conditional Channel Startup

**Files:**
- Modify: `src/index.ts`

**Step 1: Add conditional channel creation based on MESSENGER env var**

Find the channel creation section in `src/index.ts` (around line 505-520) and update:

```typescript
import { GatewayChannel } from './channels/gateway-channel.js';

// Replace the existing WhatsApp channel creation with:

  const messenger = process.env.MESSENGER || 'whatsapp';

  if (messenger === 'whatsapp') {
    whatsapp = new WhatsAppChannel(channelOpts);
    channels.push(whatsapp);
    try {
      await whatsapp.connect();
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'whatsapp_auth_required') {
        logger.info('WhatsApp not authenticated — onboarding API will handle auth');
      } else {
        throw err;
      }
    }
  } else if (messenger === 'telegram') {
    const gatewayChannel = new GatewayChannel(channelOpts);
    channels.push(gatewayChannel);
    await gatewayChannel.connect();
    logger.info('Telegram channel connected via Gateway');
  }
```

**Step 2: Build and verify**

Run: `npm run build`
Expected: Clean compile.

**Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat: add conditional channel startup based on MESSENGER env var"
```

---

### Task 11: Frontend — PickMessenger Screen

**Files:**
- Create: `onboarding/src/screens/PickMessenger.tsx`
- Create: `onboarding/src/components/MessengerCard.tsx`

**Step 1: Create MessengerCard component**

```tsx
// onboarding/src/components/MessengerCard.tsx
interface MessengerCardProps {
  name: string;
  description: string;
  icon: React.ReactNode;
  selected: boolean;
  onClick: () => void;
}

export default function MessengerCard({
  name,
  description,
  icon,
  selected,
  onClick,
}: MessengerCardProps) {
  return (
    <button
      onClick={onClick}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
        padding: '32px 24px',
        background: selected ? 'var(--accent-dim)' : 'var(--bg-surface)',
        border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
        borderRadius: 12,
        cursor: 'pointer',
        flex: 1,
        minWidth: 160,
        transition: 'all 0.2s ease',
        color: 'var(--text-primary)',
      }}
    >
      <div style={{ fontSize: '2.5rem' }}>{icon}</div>
      <div style={{ fontSize: '1.1rem', fontWeight: 600 }}>{name}</div>
      <div
        style={{
          fontSize: '0.85rem',
          color: 'var(--text-secondary)',
          lineHeight: 1.4,
        }}
      >
        {description}
      </div>
    </button>
  );
}
```

**Step 2: Create PickMessenger screen**

```tsx
// onboarding/src/screens/PickMessenger.tsx
import { useState } from 'react';
import Layout from '../components/Layout';
import MessengerCard from '../components/MessengerCard';
import ErrorBanner from '../components/ErrorBanner';

interface PickMessengerProps {
  onSelected: (messenger: 'whatsapp' | 'telegram') => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function PickMessenger({
  onSelected,
  error,
  onError,
}: PickMessengerProps) {
  const [selected, setSelected] = useState<'whatsapp' | 'telegram' | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleContinue = async () => {
    if (!selected) return;
    setSubmitting(true);
    onError(null);
    try {
      const res = await fetch('/api/onboarding/messenger', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Token': sessionStorage.getItem('sessionToken') || '',
        },
        body: JSON.stringify({ messenger: selected }),
      });
      const data = await res.json();
      if (res.ok) {
        onSelected(selected);
      } else {
        onError(data.error || 'Failed to save choice');
        setSubmitting(false);
      }
    } catch {
      onError('Failed to connect to server');
      setSubmitting(false);
    }
  };

  return (
    <Layout step={2}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: '1.8rem', marginBottom: 12 }}>
          Pick your messenger
        </h1>
        <p
          style={{
            color: 'var(--text-secondary)',
            marginBottom: 32,
            lineHeight: 1.5,
          }}
        >
          Choose where your assistant will live.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        <div style={{ display: 'flex', gap: 16, marginBottom: 32 }}>
          <MessengerCard
            name="WhatsApp"
            description="Scan a QR code to connect"
            icon={<span>💬</span>}
            selected={selected === 'whatsapp'}
            onClick={() => setSelected('whatsapp')}
          />
          <MessengerCard
            name="Telegram"
            description="One click — open in Telegram"
            icon={<span>✈️</span>}
            selected={selected === 'telegram'}
            onClick={() => setSelected('telegram')}
          />
        </div>

        <button
          onClick={handleContinue}
          disabled={!selected || submitting}
          style={{
            width: '100%',
            padding: '14px 32px',
            background: selected ? 'var(--accent)' : 'var(--bg-surface)',
            color: selected ? '#000' : 'var(--text-secondary)',
            border: 'none',
            borderRadius: 8,
            fontSize: '1rem',
            fontWeight: 600,
            cursor: selected && !submitting ? 'pointer' : 'not-allowed',
            opacity: submitting ? 0.5 : 1,
          }}
        >
          {submitting ? 'Saving...' : 'Continue'}
        </button>
      </div>
    </Layout>
  );
}
```

**Step 3: Build frontend**

Run: `cd onboarding && npx vite build`
Expected: Clean build.

**Step 4: Commit**

```bash
git add onboarding/src/components/MessengerCard.tsx onboarding/src/screens/PickMessenger.tsx
git commit -m "feat(onboarding): add PickMessenger screen with WhatsApp and Telegram cards"
```

---

### Task 12: Frontend — ConnectTelegram Screen

**Files:**
- Create: `onboarding/src/screens/ConnectTelegram.tsx`

**Step 1: Create ConnectTelegram screen**

```tsx
// onboarding/src/screens/ConnectTelegram.tsx
import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import ErrorBanner from '../components/ErrorBanner';

interface ConnectTelegramProps {
  onConnected: () => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function ConnectTelegram({
  onConnected,
  error,
  onError,
}: ConnectTelegramProps) {
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Fetch the deep link URL
    const sessionToken = sessionStorage.getItem('sessionToken') || '';
    fetch('/api/onboarding/telegram/link', {
      headers: { 'X-Session-Token': sessionToken },
    })
      .then((res) => res.json())
      .then((data) => {
        setLinkUrl(data.url);
        setLoading(false);
      })
      .catch(() => {
        onError('Failed to generate Telegram link');
        setLoading(false);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for linking via WebSocket
  useEffect(() => {
    const sessionToken = sessionStorage.getItem('sessionToken') || '';
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${protocol}//localhost:4000/api/onboarding/telegram/status?session=${sessionToken}`,
    );

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.type === 'linked') {
        onConnected();
      } else if (data.type === 'error') {
        onError(data.message);
      }
    };

    ws.onerror = () => {
      onError('WebSocket connection failed');
    };

    return () => {
      ws.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Layout step={3}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: '1.8rem', marginBottom: 12 }}>
          Connect Telegram
        </h1>
        <p
          style={{
            color: 'var(--text-secondary)',
            marginBottom: 32,
            lineHeight: 1.5,
          }}
        >
          Click the button below to open Synth on Telegram.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {loading ? (
          <p style={{ color: 'var(--text-secondary)' }}>Generating link...</p>
        ) : linkUrl ? (
          <>
            <a
              href={linkUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'inline-block',
                padding: '16px 40px',
                background: '#2AABEE',
                color: '#fff',
                borderRadius: 8,
                fontSize: '1.1rem',
                fontWeight: 600,
                textDecoration: 'none',
                marginBottom: 32,
              }}
            >
              Open Synth on Telegram
            </a>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                color: 'var(--text-secondary)',
                fontSize: '0.9rem',
              }}
            >
              <div
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: 'var(--accent)',
                  animation: 'pulse 1.5s ease-in-out infinite',
                }}
              />
              Waiting for connection...
            </div>

            <style>{`
              @keyframes pulse {
                0%, 100% { opacity: 1; }
                50% { opacity: 0.3; }
              }
            `}</style>
          </>
        ) : (
          <p style={{ color: 'var(--error)' }}>Failed to generate link</p>
        )}
      </div>
    </Layout>
  );
}
```

**Step 2: Build frontend**

Run: `cd onboarding && npx vite build`
Expected: Clean build.

**Step 3: Commit**

```bash
git add onboarding/src/screens/ConnectTelegram.tsx
git commit -m "feat(onboarding): add ConnectTelegram screen with deep link and status WebSocket"
```

---

### Task 13: Frontend — Updated Hook and Routing

**Files:**
- Modify: `onboarding/src/hooks/useOnboarding.ts`
- Modify: `onboarding/src/App.tsx`
- Modify: `onboarding/vite.config.ts`

**Step 1: Update useOnboarding hook**

Rewrite `onboarding/src/hooks/useOnboarding.ts` to support messenger choice and branching:

```typescript
import { useState, useEffect, useCallback } from 'react';

export interface Group {
  jid: string;
  name: string;
  participantCount: number;
}

export interface OnboardingState {
  step: 1 | 2 | 3 | '3b' | 'complete';
  messenger: 'whatsapp' | 'telegram' | null;
  googleConnected: boolean;
  messengerConnected: boolean;
  groups: Group[];
  error: string | null;
  loading: boolean;
}

export function useOnboarding() {
  const [state, setState] = useState<OnboardingState>({
    step: 1,
    messenger: null,
    googleConnected: false,
    messengerConnected: false,
    groups: [],
    error: null,
    loading: true,
  });

  useEffect(() => {
    const sessionToken = sessionStorage.getItem('sessionToken') || '';
    fetch('/api/auth/status', {
      headers: { 'X-Session-Token': sessionToken },
    })
      .then((res) => res.json())
      .then((data) => {
        let step: OnboardingState['step'] = 1;
        if (data.google && data.messengerConnected) step = 'complete';
        else if (data.google && data.messenger) step = 3;
        else if (data.google) step = 2;

        setState((s) => ({
          ...s,
          step,
          googleConnected: !!data.google,
          messenger: data.messenger || null,
          messengerConnected: !!data.messengerConnected,
          loading: false,
        }));
      })
      .catch(() => {
        setState((s) => ({ ...s, loading: false }));
      });
  }, []);

  const setGoogleConnected = useCallback((sessionToken: string) => {
    sessionStorage.setItem('sessionToken', sessionToken);
    setState((s) => ({ ...s, googleConnected: true, step: 2, error: null }));
  }, []);

  const setMessenger = useCallback((messenger: 'whatsapp' | 'telegram') => {
    setState((s) => ({ ...s, messenger, step: 3, error: null }));
  }, []);

  const setMessengerConnected = useCallback(() => {
    setState((s) => {
      // WhatsApp needs group selection, Telegram goes straight to complete
      const nextStep = s.messenger === 'whatsapp' ? '3b' as const : 'complete' as const;
      return { ...s, messengerConnected: true, step: nextStep, error: null };
    });
  }, []);

  const setGroups = useCallback((groups: Group[]) => {
    setState((s) => ({ ...s, groups }));
  }, []);

  const setComplete = useCallback(() => {
    setState((s) => ({ ...s, step: 'complete' }));
  }, []);

  const setError = useCallback((error: string | null) => {
    setState((s) => ({ ...s, error }));
  }, []);

  const resetAll = useCallback(() => {
    sessionStorage.removeItem('sessionToken');
    setState({
      step: 1,
      messenger: null,
      googleConnected: false,
      messengerConnected: false,
      groups: [],
      error: null,
      loading: false,
    });
  }, []);

  return {
    ...state,
    setGoogleConnected,
    setMessenger,
    setMessengerConnected,
    setGroups,
    setComplete,
    setError,
    resetAll,
  };
}
```

**Step 2: Update App.tsx with new routing**

Rewrite the `OnboardingFlow` component in `onboarding/src/App.tsx`:

```tsx
import {
  BrowserRouter,
  Routes,
  Route,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { useEffect } from 'react';
import { useOnboarding } from './hooks/useOnboarding';
import GoogleSignIn from './screens/GoogleSignIn';
import PickMessenger from './screens/PickMessenger';
import ConnectWhatsApp from './screens/ConnectWhatsApp';
import ConnectTelegram from './screens/ConnectTelegram';
import PickGroup from './screens/PickGroup';
import Complete from './screens/Complete';

function OAuthCallback({
  onSuccess,
  onError,
}: {
  onSuccess: (sessionToken: string) => void;
  onError: (msg: string) => void;
}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    const code = params.get('code');
    if (!code) {
      onError('No authorization code received');
      navigate('/');
      return;
    }

    fetch(`/api/auth/google/callback?code=${encodeURIComponent(code)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.success && data.sessionToken) {
          onSuccess(data.sessionToken);
        } else {
          onError(data.error || 'OAuth failed');
        }
        navigate('/');
      })
      .catch(() => {
        onError('Failed to complete Google sign-in');
        navigate('/');
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      style={{
        color: 'var(--text-secondary)',
        textAlign: 'center',
        marginTop: '40vh',
      }}
    >
      Completing sign-in...
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

function AppRoutes() {
  const state = useOnboarding();

  return (
    <Routes>
      <Route
        path="/callback"
        element={
          <OAuthCallback
            onSuccess={state.setGoogleConnected}
            onError={state.setError}
          />
        }
      />
      <Route path="/*" element={<OnboardingFlow {...state} />} />
    </Routes>
  );
}

function OnboardingFlow(props: ReturnType<typeof useOnboarding>) {
  const {
    step,
    messenger,
    googleConnected,
    groups,
    error,
    loading,
    setGoogleConnected,
    setMessenger,
    setMessengerConnected,
    setGroups,
    setComplete,
    setError,
    resetAll,
  } = props;

  if (loading) {
    return (
      <div
        style={{
          color: 'var(--text-secondary)',
          textAlign: 'center',
          marginTop: '40vh',
          fontFamily: 'Orbitron',
        }}
      >
        Loading...
      </div>
    );
  }

  switch (step) {
    case 1:
      return (
        <GoogleSignIn
          onConnected={setGoogleConnected}
          alreadyConnected={googleConnected}
          error={error}
          onError={setError}
        />
      );
    case 2:
      return (
        <PickMessenger
          onSelected={setMessenger}
          error={error}
          onError={setError}
        />
      );
    case 3:
      if (messenger === 'telegram') {
        return (
          <ConnectTelegram
            onConnected={setMessengerConnected}
            error={error}
            onError={setError}
          />
        );
      }
      return (
        <ConnectWhatsApp
          onConnected={setMessengerConnected}
          alreadyConnected={false}
          error={error}
          onError={setError}
        />
      );
    case '3b':
      return (
        <PickGroup
          groups={groups}
          onGroupsFetched={setGroups}
          onComplete={setComplete}
          error={error}
          onError={setError}
        />
      );
    case 'complete':
      return <Complete onLogout={resetAll} messenger={messenger} />;
  }
}
```

**Step 3: Update Complete.tsx to accept messenger prop**

Update the "Open WhatsApp" / "Open Telegram" button in `onboarding/src/screens/Complete.tsx`:

Change the interface and button:

```tsx
interface CompleteProps {
  onLogout?: () => void;
  messenger?: 'whatsapp' | 'telegram' | null;
}

// In the button area:
<a
  href={messenger === 'telegram' ? 'https://t.me/SynthBot' : 'https://wa.me'}
  target="_blank"
  rel="noopener noreferrer"
  style={{ /* ... existing styles ... */ }}
>
  {messenger === 'telegram' ? 'Open Telegram' : 'Open WhatsApp'}
</a>
```

**Step 4: Update GoogleSignIn.tsx to accept sessionToken**

The `onConnected` callback now passes a `sessionToken` string. Update `GoogleSignIn.tsx`'s `onConnected` prop type from `() => void` to `(sessionToken: string) => void`.

**Step 5: Update vite.config.ts proxy to Gateway port**

```typescript
// onboarding/vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
```

**Step 6: Build both frontend and backend**

Run: `cd onboarding && npx vite build`
Expected: Clean build.

Run: `npm run build` (from project root)
Expected: Clean compile.

**Step 7: Commit**

```bash
git add onboarding/src/hooks/useOnboarding.ts onboarding/src/App.tsx onboarding/src/screens/Complete.tsx onboarding/src/screens/GoogleSignIn.tsx onboarding/vite.config.ts
git commit -m "feat(onboarding): add messenger choice, Telegram connection, and branching flow"
```

---

### Task 14: Gateway .env and Startup Script

**Files:**
- Create: `gateway/.env.example`
- Modify: `gateway/src/config.ts` (read from .env)

**Step 1: Create .env.example**

```
TELEGRAM_BOT_TOKEN=your-bot-token-from-botfather
GOOGLE_CLIENT_ID=your-google-client-id
GOOGLE_CLIENT_SECRET=your-google-client-secret
GATEWAY_PORT=4000
FRONTEND_PORT=5174
NANOCLAW_IMAGE=nanoclaw:latest
```

**Step 2: Update config.ts to read .env**

Add at the top of `gateway/src/config.ts`:

```typescript
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '..', '.env');

if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

// ... rest of config exports unchanged
```

**Step 3: Build and verify**

Run: `cd gateway && npm run build`
Expected: Clean compile.

**Step 4: Commit**

```bash
git add gateway/.env.example gateway/src/config.ts
git commit -m "feat(gateway): add .env support and example config"
```

---

### Task 15: Update StepIndicator for 4 Steps

**Files:**
- Modify: `onboarding/src/components/StepIndicator.tsx`
- Modify: `onboarding/src/components/Layout.tsx`

**Step 1: Update StepIndicator to support 4 steps**

The step indicator currently shows 3 dots. Update it to show 4 dots (Google, Messenger Choice, Connect, Complete). The `step` prop now maps:
- Step 1 = dot 1 active
- Step 2 = dot 2 active
- Step 3 / 3b = dot 3 active
- Complete = dot 4 active (all green)

Update the StepIndicator component to accept `totalSteps={4}` and adjust the active/completed logic.

**Step 2: Update Layout.tsx**

Pass `totalSteps={4}` to StepIndicator. Map the `step` prop (which can be 1, 2, 3, '3b', or 'complete') to a numeric step for the indicator.

**Step 3: Build and verify**

Run: `cd onboarding && npx vite build`
Expected: Clean build.

**Step 4: Commit**

```bash
git add onboarding/src/components/StepIndicator.tsx onboarding/src/components/Layout.tsx
git commit -m "feat(onboarding): update step indicator for 4-step flow"
```

---

### Task 16: Integration Test

**Step 1: Start all services**

```bash
# Terminal 1: Gateway
cd gateway && cp .env.example .env  # fill in real values
npm run build && node dist/index.js

# Terminal 2: Onboarding frontend
cd onboarding && npx vite --port 5174

# Terminal 3: (optional) watch Gateway logs
```

**Step 2: Test Google Sign-In flow**

1. Open `http://localhost:5174`
2. Click "Sign in with Google"
3. Complete OAuth
4. Verify redirect back to step 2 (Pick Messenger)

**Step 3: Test Telegram flow**

1. Select "Telegram" on step 2
2. Click "Continue"
3. Click "Open Synth on Telegram"
4. In Telegram, verify bot received `/start` with token
5. Verify frontend auto-advances to Complete
6. Verify "Open Telegram" button on Complete screen

**Step 4: Test WhatsApp flow**

1. Reset (click Logout)
2. Complete Google sign-in again
3. Select "WhatsApp" on step 2
4. Scan QR code
5. Pick a group
6. Verify Complete screen with "Open WhatsApp" button

**Step 5: Test Logout/Reset**

1. Click "Logout & Reset" on Complete screen
2. Verify returns to step 1
3. Verify container was stopped

**Step 6: Commit any fixes**

```bash
git add -A
git commit -m "fix: integration test fixes for multi-messenger onboarding"
```
