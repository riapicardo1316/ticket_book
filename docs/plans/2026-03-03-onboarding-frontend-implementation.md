# Onboarding Frontend Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a 3-screen onboarding web app (Google Sign-In → WhatsApp QR → Pick Group) with a dark futuristic UI, powered by a lightweight Express API inside the existing NanoClaw process.

**Architecture:** Separate React + Vite app (`onboarding/`) talks to Express API on port 3001 (`src/api.ts`). WhatsApp QR is streamed via WebSocket using a standalone Baileys socket (same pattern as `src/whatsapp-auth.ts`). Google OAuth uses the already-installed `googleapis` package. API starts in `main()` inside `src/index.ts` before WhatsApp channel connects.

**Tech Stack:** React 19, Vite, TypeScript, react-router-dom, qrcode.react, Express, ws (WebSocket), googleapis.

**Design doc:** `docs/plans/2026-03-03-onboarding-frontend-design.md`

---

## Task 1: Install Backend Dependencies

**Files:**
- Modify: `package.json`

**Step 1: Install express and ws with types**

```bash
cd /Users/sidgraph/NanoClaw
npm install express ws
npm install -D @types/express @types/ws
```

**Step 2: Verify installation**

```bash
npm ls express ws
```

Expected: Shows `express@X.X.X` and `ws@X.X.X` in the dependency tree.

**Step 3: Verify TypeScript can find types**

```bash
npx tsc --noEmit src/api.ts 2>&1 || true
```

This will fail (file doesn't exist yet) — just confirming the type packages are installed.

**Step 4: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: add express and ws dependencies for onboarding API"
```

---

## Task 2: Backend API Scaffold (`src/api.ts`)

**Files:**
- Create: `src/api.ts`
- Modify: `src/index.ts` (import and start API)

**Context:**
- The API runs on port 3001 (configurable via `API_PORT` env var)
- CORS allows `localhost:5173` (Vite dev server)
- No authentication — local-only API
- The API starts in `main()` BEFORE WhatsApp channel connects, so it can serve QR codes during first-time setup
- Keep the scaffold minimal — just Express app, CORS, health endpoint, error handler
- WebSocket upgrade for `/api/whatsapp/qr` will be added in Task 4

**Step 1: Create `src/api.ts` with Express scaffold**

Create `src/api.ts`:

```typescript
import express from 'express';
import http from 'http';
import { logger } from './logger.js';

const API_PORT = parseInt(process.env.API_PORT || '3001', 10);

export interface ApiDeps {
  // Will be populated in later tasks
}

export function startApi(deps: ApiDeps): http.Server {
  const app = express();

  app.use(express.json());

  // CORS for Vite dev server
  app.use((_req, res, next) => {
    res.header('Access-Control-Allow-Origin', 'http://localhost:5173');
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

  const server = http.createServer(app);

  server.listen(API_PORT, () => {
    logger.info({ port: API_PORT }, 'Onboarding API started');
  });

  return server;
}
```

**Step 2: Wire API into `src/index.ts`**

Add import at the top of `src/index.ts` (after the other imports):
```typescript
import { startApi } from './api.js';
```

Inside `main()`, add API start as the FIRST thing after `ensureContainerSystemRunning()` and `initDatabase()`:
```typescript
  // Start onboarding API (must be before WhatsApp connect so it can serve QR during first setup)
  startApi({});
```

Place it right after `loadState();` and before the channel creation block.

**Step 3: Build and verify**

```bash
npm run build
```

Expected: No TypeScript errors.

**Step 4: Test health endpoint manually**

```bash
# Start NanoClaw briefly, hit the health endpoint
timeout 5 node dist/index.js &
sleep 2
curl -s http://localhost:3001/api/health
kill %1 2>/dev/null || true
```

Expected: `{"status":"ok"}`

**Step 5: Commit**

```bash
git add src/api.ts src/index.ts
git commit -m "feat: add onboarding API scaffold with Express on port 3001"
```

---

## Task 3: Google OAuth Endpoints

**Files:**
- Modify: `src/api.ts` (add OAuth routes)
- Modify: `src/env.ts` (add `writeEnvValue` helper)

**Context:**
- Google OAuth uses `googleapis` package (already installed)
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` must already be in `.env`
- The OAuth flow: frontend redirects to Google consent URL → Google redirects back to `localhost:5173/callback?code=X` → frontend sends code to backend → backend exchanges for tokens → writes refresh token to `.env`
- Scopes: Gmail (read/send), Drive (readonly), Calendar (readonly), Sheets (readonly)
- `src/env.ts` currently only has `readEnvFile()` — need to add `writeEnvValue()`
- The callback redirects to the FRONTEND (localhost:5173), not the backend. The frontend then calls the backend with the code.

**Step 1: Add `writeEnvValue` to `src/env.ts`**

Add this function after the existing `readEnvFile`:

```typescript
/**
 * Write or update a single key=value pair in the .env file.
 * Creates the file if it doesn't exist. Preserves existing content.
 */
export function writeEnvValue(key: string, value: string): void {
  const envFile = path.join(process.cwd(), '.env');
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(envFile, 'utf-8').split('\n');
  } catch {
    // File doesn't exist yet
  }

  let found = false;
  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return line;
    const lineKey = trimmed.slice(0, eqIdx).trim();
    if (lineKey === key) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });

  if (!found) {
    updated.push(`${key}=${value}`);
  }

  fs.writeFileSync(envFile, updated.join('\n'));
}
```

**Step 2: Add Google OAuth routes to `src/api.ts`**

Update `ApiDeps` interface:
```typescript
export interface ApiDeps {
  getGoogleAuthStatus: () => boolean;
}
```

Add these imports at the top of `src/api.ts`:
```typescript
import { google } from 'googleapis';
import { readEnvFile, writeEnvValue } from './env.js';
```

Add these routes after the health check endpoint:

```typescript
  // --- Google OAuth ---

  app.get('/api/auth/google/url', (_req, res) => {
    const env = readEnvFile(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']);
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      res.status(500).json({ error: 'Google OAuth not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env' });
      return;
    }
    const oauth2 = new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      'http://localhost:5173/callback',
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
      'http://localhost:5173/callback',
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
    } catch (err: any) {
      logger.error({ err }, 'Google OAuth token exchange failed');
      res.status(500).json({ error: 'Token exchange failed' });
    }
  });

  app.get('/api/auth/status', (_req, res) => {
    const env = readEnvFile(['GOOGLE_REFRESH_TOKEN']);
    res.json({
      google: !!env.GOOGLE_REFRESH_TOKEN,
      whatsapp: deps.getWhatsAppStatus?.() ?? false,
    });
  });
```

Update `ApiDeps`:
```typescript
export interface ApiDeps {
  getWhatsAppStatus?: () => boolean;
}
```

**Step 3: Update `startApi` call in `src/index.ts`**

```typescript
  startApi({
    getWhatsAppStatus: () => whatsapp?.isConnected() ?? false,
  });
```

Note: `WhatsAppChannel` needs an `isConnected()` method. Check if it exists — if the `connected` property is private, add a public getter. The `WhatsAppChannel` class has `private connected = false;` at line 40. Add a public method:

In `src/channels/whatsapp.ts`, add after the constructor:
```typescript
  isConnected(): boolean {
    return this.connected;
  }
```

However, in the `main()` function in `src/index.ts`, the API starts BEFORE `whatsapp` is initialized. So pass a function that safely handles the undefined case:
```typescript
  startApi({
    getWhatsAppStatus: () => whatsapp?.isConnected?.() ?? false,
  });
```

**Step 4: Build and verify**

```bash
npm run build
```

Expected: No TypeScript errors.

**Step 5: Commit**

```bash
git add src/api.ts src/env.ts src/index.ts src/channels/whatsapp.ts
git commit -m "feat: add Google OAuth endpoints and auth status to onboarding API"
```

---

## Task 4: WhatsApp QR WebSocket Streaming

**Files:**
- Modify: `src/api.ts` (add WebSocket upgrade for QR streaming)

**Context:**
- When a client connects to `ws://localhost:3001/api/whatsapp/qr`, the API creates a Baileys socket (same pattern as `src/whatsapp-auth.ts`)
- Baileys emits QR data via `connection.update` events — each QR is sent as `{ type: 'qr', data: '<qr-string>' }`
- On successful connection: sends `{ type: 'connected' }` and closes the Baileys socket (the main NanoClaw process will reconnect with the saved creds)
- Auth state is saved to `store/auth/` (same directory as `src/whatsapp-auth.ts` and the main WhatsApp channel)
- If auth state already exists and is valid, immediately send `{ type: 'connected' }` without creating a new socket
- Only ONE WebSocket client at a time (reject if already streaming)
- The existing `WhatsAppChannel` in `src/index.ts` currently exits on QR (line 85-92). We do NOT modify this behavior — the onboarding API handles auth BEFORE the channel connects. After onboarding completes, NanoClaw restarts and the channel finds valid auth.

**Step 1: Add WebSocket upgrade handling to `src/api.ts`**

Add import:
```typescript
import { WebSocketServer, WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
```

After `const server = http.createServer(app);` and before `server.listen(...)`, add:

```typescript
  // --- WhatsApp QR WebSocket ---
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
    if (activeQrClient) {
      ws.send(JSON.stringify({ type: 'error', message: 'Another session is already connecting' }));
      ws.close();
      return;
    }
    activeQrClient = ws;

    ws.on('close', () => {
      activeQrClient = null;
    });

    startWhatsAppAuth(ws).catch((err) => {
      logger.error({ err }, 'WhatsApp auth via WebSocket failed');
      ws.send(JSON.stringify({ type: 'error', message: 'Authentication failed' }));
      ws.close();
      activeQrClient = null;
    });
  });

  async function startWhatsAppAuth(ws: WebSocket): Promise<void> {
    const authDir = path.join(process.cwd(), 'store', 'auth');
    fs.mkdirSync(authDir, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    // If already authenticated, skip QR
    if (state.creds.registered) {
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
      try { sock.end(undefined); } catch {}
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
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'connected' }));
          ws.close();
        }
        // Don't end the sock immediately — let creds save
        setTimeout(() => {
          try { sock.end(undefined); } catch {}
        }, 2000);
        activeQrClient = null;
      }

      if (connection === 'close') {
        const reason = (lastDisconnect?.error as any)?.output?.statusCode;
        if (reason === DisconnectReason.loggedOut) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: 'Logged out' }));
            ws.close();
          }
          cleanup();
        } else if (reason === 515) {
          // Stream error after pairing — reconnect to finish handshake
          logger.info('WhatsApp 515 stream error during onboarding — reconnecting');
          startWhatsAppAuth(ws).catch(() => cleanup());
        }
      }
    });
  }
```

**Step 2: Build and verify**

```bash
npm run build
```

Expected: No TypeScript errors.

**Step 3: Commit**

```bash
git add src/api.ts
git commit -m "feat: add WhatsApp QR WebSocket streaming to onboarding API"
```

---

## Task 5: Groups & Setup Complete Endpoints

**Files:**
- Modify: `src/api.ts` (add `/api/groups` and `/api/setup/complete`)

**Context:**
- `/api/groups` fetches WhatsApp groups using a temporary Baileys socket OR from the database if WhatsApp is already connected
- `/api/setup/complete` takes `{ groupJid, groupName }`, registers the group, triggers cold-start, then exits the process so launchd restarts NanoClaw with the new config
- The `registerGroup` function from `src/index.ts` needs to be passed via `ApiDeps`
- `initColdStart` from `src/discovery/cold-start.ts` needs to be callable from the API
- After setup completes, the process should restart (launchd will restart it) so the WhatsApp channel connects normally

**Step 1: Update `ApiDeps` and add routes**

Update `ApiDeps`:
```typescript
export interface ApiDeps {
  getWhatsAppStatus?: () => boolean;
  registerGroup?: (jid: string, group: RegisteredGroup) => void;
  getAvailableGroups?: () => Array<{ jid: string; name: string; participantCount?: number }>;
}
```

Add import:
```typescript
import { RegisteredGroup } from './types.js';
import { MAIN_GROUP_FOLDER } from './config.js';
import { initColdStart } from './discovery/cold-start.js';
```

Add routes after the auth endpoints:

```typescript
  // --- Groups ---

  app.get('/api/groups', async (_req, res) => {
    // Try to fetch groups from a fresh Baileys socket
    try {
      const authDir = path.join(process.cwd(), 'store', 'auth');
      const { state } = await useMultiFileAuthState(authDir);

      if (!state.creds.registered) {
        res.status(400).json({ error: 'WhatsApp not authenticated yet' });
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

      // Wait for connection, then fetch groups
      const groups = await new Promise<any[]>((resolve, reject) => {
        const timeout = setTimeout(() => {
          try { sock.end(undefined); } catch {}
          reject(new Error('Connection timeout'));
        }, 30000);

        sock.ev.on('connection.update', async (update) => {
          if (update.connection === 'open') {
            clearTimeout(timeout);
            try {
              const allGroups = await sock.groupFetchAllParticipating();
              const result = Object.entries(allGroups).map(([jid, meta]) => ({
                jid,
                name: meta.subject || jid,
                participantCount: meta.participants?.length || 0,
              }));
              resolve(result);
            } catch (err) {
              reject(err);
            } finally {
              setTimeout(() => {
                try { sock.end(undefined); } catch {}
              }, 1000);
            }
          }
          if (update.connection === 'close') {
            clearTimeout(timeout);
            try { sock.end(undefined); } catch {}
            reject(new Error('Connection closed'));
          }
        });

        sock.ev.on('creds.update', async () => {
          const { saveCreds } = await useMultiFileAuthState(authDir);
          saveCreds();
        });
      });

      res.json({ groups });
    } catch (err: any) {
      logger.error({ err }, 'Failed to fetch WhatsApp groups');
      res.status(500).json({ error: err.message || 'Failed to fetch groups' });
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
      // Register the group as main
      if (deps.registerGroup) {
        deps.registerGroup(groupJid, {
          name: groupName,
          folder: MAIN_GROUP_FOLDER,
          trigger: '', // Main group doesn't need a trigger
          added_at: new Date().toISOString(),
        });
      }

      res.json({ success: true, message: 'Setup complete. NanoClaw will restart.' });

      // Give response time to send, then exit so launchd restarts with full config
      setTimeout(() => {
        logger.info('Onboarding complete — restarting NanoClaw');
        process.exit(0);
      }, 1000);
    } catch (err: any) {
      logger.error({ err }, 'Setup complete failed');
      res.status(500).json({ error: err.message || 'Setup failed' });
    }
  });
```

**Step 2: Update `startApi` call in `src/index.ts`**

```typescript
  startApi({
    getWhatsAppStatus: () => whatsapp?.isConnected?.() ?? false,
    registerGroup,
  });
```

**Step 3: Build and verify**

```bash
npm run build
```

Expected: No TypeScript errors.

**Step 4: Commit**

```bash
git add src/api.ts src/index.ts
git commit -m "feat: add groups list and setup-complete endpoints to onboarding API"
```

---

## Task 6: Make WhatsApp Channel Resilient to Missing Auth

**Files:**
- Modify: `src/channels/whatsapp.ts` (don't exit on QR — emit event and wait)
- Modify: `src/index.ts` (handle WhatsApp auth-needed gracefully)

**Context:**
- Currently, `WhatsAppChannel.connect()` EXITS the process when QR is needed (line 85-92)
- For onboarding, NanoClaw needs to stay alive when WhatsApp isn't authenticated yet — the API serves the QR to the frontend
- Change: Instead of exiting, emit a log and reject the connect() promise with a specific error
- `main()` in `src/index.ts` should catch this and continue without WhatsApp — the API will handle auth, then the process restarts

**Step 1: Modify QR handling in `src/channels/whatsapp.ts`**

Replace the QR handler block (lines 85-93) with:

```typescript
      if (qr) {
        // In onboarding mode, don't exit — let the API handle QR streaming
        logger.warn('WhatsApp authentication required — use onboarding UI or run /setup');
        if (onFirstOpen) {
          // First connect attempt — reject so main() knows auth is needed
          onFirstOpen = undefined;
          reject(new Error('whatsapp_auth_required'));
          return;
        }
      }
```

Wait — `onFirstOpen` and `reject` are in the `connect()` wrapper, not directly accessible in `connectInternal`. Let me look at the structure again.

The `connect()` method wraps `connectInternal(resolve)`. The `onFirstOpen` callback is called in the `connection === 'open'` branch. We need `reject` too.

Better approach: modify `connect()` to also pass `reject`:

In `connect()`:
```typescript
  async connect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.connectInternal(resolve, reject).catch(reject);
    });
  }
```

In `connectInternal`, change signature:
```typescript
  private async connectInternal(onFirstOpen?: () => void, onFirstReject?: (err: Error) => void): Promise<void> {
```

Replace the QR block:
```typescript
      if (qr) {
        logger.warn('WhatsApp authentication required — use onboarding UI or run /setup');
        if (onFirstReject) {
          onFirstReject(new Error('whatsapp_auth_required'));
          onFirstReject = undefined;
          onFirstOpen = undefined;
          // End the socket — onboarding API will create its own
          try { this.sock.end(undefined); } catch {}
          return;
        }
      }
```

**Step 2: Handle auth-needed gracefully in `src/index.ts`**

Change the WhatsApp connect block in `main()`:

```typescript
  // Create and connect channels
  whatsapp = new WhatsAppChannel(channelOpts);
  channels.push(whatsapp);
  try {
    await whatsapp.connect();
  } catch (err: any) {
    if (err?.message === 'whatsapp_auth_required') {
      logger.info('WhatsApp not authenticated — onboarding API will handle auth');
    } else {
      throw err; // Re-throw unexpected errors
    }
  }
```

**Step 3: Build and verify**

```bash
npm run build
```

Expected: No TypeScript errors.

**Step 4: Commit**

```bash
git add src/channels/whatsapp.ts src/index.ts
git commit -m "feat: WhatsApp channel rejects gracefully on missing auth instead of exiting"
```

---

## Task 7: Frontend Scaffold (React + Vite)

**Files:**
- Create: `onboarding/` directory with Vite + React + TypeScript project
- Create: `onboarding/package.json`
- Create: `onboarding/vite.config.ts`
- Create: `onboarding/tsconfig.json`
- Create: `onboarding/index.html`
- Create: `onboarding/src/main.tsx`
- Create: `onboarding/src/App.tsx`

**Context:**
- Completely separate project from the root NanoClaw package
- Uses Vite dev server on port 5173 (default)
- API proxy in vite config for development (proxy `/api` to `localhost:3001`)
- Minimal setup — just enough to render "Hello" and confirm it works

**Step 1: Create the Vite project**

```bash
cd /Users/sidgraph/NanoClaw
mkdir -p onboarding/src
```

**Step 2: Create `onboarding/package.json`**

```json
{
  "name": "nanoclaw-onboarding",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "react-router-dom": "^7.0.0",
    "qrcode.react": "^4.2.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "typescript": "^5.7.0",
    "vite": "^6.0.0"
  }
}
```

**Step 3: Create `onboarding/vite.config.ts`**

```typescript
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
```

**Step 4: Create `onboarding/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "moduleDetection": "force",
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true,
    "noUncheckedSideEffectImports": true
  },
  "include": ["src"]
}
```

**Step 5: Create `onboarding/index.html`**

```html
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>NanoClaw — Setup</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Orbitron:wght@400;700&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

**Step 6: Create `onboarding/src/main.tsx`**

```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/global.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

**Step 7: Create `onboarding/src/App.tsx`**

```tsx
import { BrowserRouter, Routes, Route } from 'react-router-dom';

function Home() {
  return <div style={{ color: '#f0f0f5', textAlign: 'center', marginTop: '40vh' }}>
    <h1 style={{ fontFamily: 'Orbitron' }}>NanoClaw Setup</h1>
    <p>Onboarding app loading...</p>
  </div>;
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/*" element={<Home />} />
      </Routes>
    </BrowserRouter>
  );
}
```

**Step 8: Create placeholder `onboarding/src/styles/global.css`**

```css
:root {
  --bg-primary: #0a0a0f;
  --text-primary: #f0f0f5;
}

* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: 'IBM Plex Sans', sans-serif;
  min-height: 100vh;
}
```

**Step 9: Install dependencies and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding
npm install
npm run build
```

Expected: Vite builds successfully, output in `onboarding/dist/`.

**Step 10: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/
git commit -m "feat: scaffold onboarding React + Vite frontend project"
```

---

## Task 8: Global CSS & Shared Layout Component

**Files:**
- Modify: `onboarding/src/styles/global.css` (full dark theme)
- Create: `onboarding/src/components/Layout.tsx`
- Create: `onboarding/src/components/StepIndicator.tsx`

**Context:**
- Design system from Section 7 of the design doc
- Colors: `--bg-primary: #0a0a0f`, `--accent: #00e5ff`, `--success: #00ff88`, `--error: #ff4466`
- Fonts: Orbitron for headings, IBM Plex Sans for body
- Layout: full-screen dark bg, SYNTH logo top-left (text only), step dots top-right, content centered
- Step indicator: 3 dots, active one glows cyan
- Smooth fade/slide transitions (300ms)

**Step 1: Write full `global.css`**

```css
:root {
  --bg-primary: #0a0a0f;
  --bg-surface: #12121a;
  --bg-surface-hover: #1a1a25;
  --accent: #00e5ff;
  --accent-dim: rgba(0, 229, 255, 0.15);
  --text-primary: #f0f0f5;
  --text-secondary: #8888a0;
  --success: #00ff88;
  --error: #ff4466;
  --border: rgba(255, 255, 255, 0.06);
}

* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

body {
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: 'IBM Plex Sans', sans-serif;
  min-height: 100vh;
  overflow-x: hidden;
}

h1, h2, h3 {
  font-family: 'Orbitron', sans-serif;
  font-weight: 700;
}

button {
  cursor: pointer;
  font-family: 'IBM Plex Sans', sans-serif;
}

/* Screen transitions */
.screen-enter {
  opacity: 0;
  transform: translateY(20px);
}

.screen-active {
  opacity: 1;
  transform: translateY(0);
  transition: opacity 300ms ease, transform 300ms ease;
}

/* Glow effect for QR code */
.qr-glow {
  box-shadow: 0 0 30px var(--accent-dim);
  border-radius: 16px;
  padding: 24px;
  background: var(--bg-surface);
}

/* Scrollbar styling */
::-webkit-scrollbar {
  width: 6px;
}

::-webkit-scrollbar-track {
  background: var(--bg-primary);
}

::-webkit-scrollbar-thumb {
  background: var(--border);
  border-radius: 3px;
}
```

**Step 2: Create `Layout.tsx`**

```tsx
import { ReactNode } from 'react';
import StepIndicator from './StepIndicator';

interface LayoutProps {
  step: number;
  children: ReactNode;
}

export default function Layout({ step, children }: LayoutProps) {
  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      flexDirection: 'column',
    }}>
      {/* Header */}
      <header style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '24px 32px',
      }}>
        <div style={{
          fontFamily: 'Orbitron',
          fontSize: '1.1rem',
          color: 'var(--accent)',
          letterSpacing: '0.15em',
        }}>
          NANOCLAW
        </div>
        <StepIndicator current={step} total={3} />
      </header>

      {/* Content */}
      <main style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0 24px 48px',
      }}>
        <div style={{ width: '100%', maxWidth: 520, textAlign: 'center' }}>
          {children}
        </div>
      </main>
    </div>
  );
}
```

**Step 3: Create `StepIndicator.tsx`**

```tsx
interface StepIndicatorProps {
  current: number;
  total: number;
}

export default function StepIndicator({ current, total }: StepIndicatorProps) {
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      {Array.from({ length: total }, (_, i) => {
        const isActive = i + 1 === current;
        const isComplete = i + 1 < current;
        return (
          <div
            key={i}
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: isActive
                ? 'var(--accent)'
                : isComplete
                  ? 'var(--success)'
                  : 'var(--border)',
              boxShadow: isActive ? '0 0 8px var(--accent)' : 'none',
              transition: 'all 300ms ease',
            }}
          />
        );
      })}
    </div>
  );
}
```

**Step 4: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

Expected: Builds successfully.

**Step 5: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/styles/global.css onboarding/src/components/
git commit -m "feat: add dark theme CSS and shared layout components"
```

---

## Task 9: useOnboarding Hook

**Files:**
- Create: `onboarding/src/hooks/useOnboarding.ts`

**Context:**
- Central state management for the onboarding flow
- Tracks: current step (1/2/3/'complete'), googleConnected, whatsappConnected, groups list, error
- On mount: calls `/api/auth/status` to check existing connections and resume interrupted onboarding
- Provides `advanceStep()` to move forward and `setError()` for errors
- Simple React state — no external state library

**Step 1: Create `useOnboarding.ts`**

```typescript
import { useState, useEffect, useCallback } from 'react';

export interface Group {
  jid: string;
  name: string;
  participantCount: number;
}

export interface OnboardingState {
  step: 1 | 2 | 3 | 'complete';
  googleConnected: boolean;
  whatsappConnected: boolean;
  groups: Group[];
  error: string | null;
  loading: boolean;
}

export function useOnboarding() {
  const [state, setState] = useState<OnboardingState>({
    step: 1,
    googleConnected: false,
    whatsappConnected: false,
    groups: [],
    error: null,
    loading: true,
  });

  // Check auth status on mount to resume interrupted onboarding
  useEffect(() => {
    fetch('/api/auth/status')
      .then((res) => res.json())
      .then((data) => {
        let step: OnboardingState['step'] = 1;
        if (data.google && data.whatsapp) step = 3;
        else if (data.google) step = 2;

        setState((s) => ({
          ...s,
          step,
          googleConnected: !!data.google,
          whatsappConnected: !!data.whatsapp,
          loading: false,
        }));
      })
      .catch(() => {
        setState((s) => ({ ...s, loading: false }));
      });
  }, []);

  const setGoogleConnected = useCallback(() => {
    setState((s) => ({ ...s, googleConnected: true, step: 2, error: null }));
  }, []);

  const setWhatsAppConnected = useCallback(() => {
    setState((s) => ({ ...s, whatsappConnected: true, step: 3, error: null }));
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

  return {
    ...state,
    setGoogleConnected,
    setWhatsAppConnected,
    setGroups,
    setComplete,
    setError,
  };
}
```

**Step 2: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

Expected: Builds successfully.

**Step 3: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/hooks/
git commit -m "feat: add useOnboarding hook for onboarding state management"
```

---

## Task 10: Google Sign-In Screen

**Files:**
- Create: `onboarding/src/screens/GoogleSignIn.tsx`
- Create: `onboarding/src/components/ErrorBanner.tsx`

**Context:**
- Large headline: "Meet your agent"
- Subtext explaining what happens
- "Sign in with Google" button that redirects to OAuth URL from `/api/auth/google/url`
- Below button: small text listing scopes (Gmail, Drive, Calendar) with lock icons
- On click → redirects to Google OAuth
- The OAuth callback comes back to `localhost:5173/callback?code=X` — handled in the App router
- If Google is already connected (resumed onboarding), show "Google connected" with green check

**Step 1: Create `ErrorBanner.tsx`**

```tsx
interface ErrorBannerProps {
  message: string;
  onDismiss?: () => void;
}

export default function ErrorBanner({ message, onDismiss }: ErrorBannerProps) {
  return (
    <div style={{
      background: 'rgba(255, 68, 102, 0.1)',
      border: '1px solid var(--error)',
      borderRadius: 8,
      padding: '12px 16px',
      marginBottom: 16,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    }}>
      <span style={{ color: 'var(--error)', fontSize: '0.9rem' }}>{message}</span>
      {onDismiss && (
        <button
          onClick={onDismiss}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--error)',
            fontSize: '1.2rem',
            lineHeight: 1,
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
```

**Step 2: Create `GoogleSignIn.tsx`**

```tsx
import { useState } from 'react';
import Layout from '../components/Layout';
import ErrorBanner from '../components/ErrorBanner';

interface GoogleSignInProps {
  onConnected: () => void;
  alreadyConnected: boolean;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function GoogleSignIn({ onConnected, alreadyConnected, error, onError }: GoogleSignInProps) {
  const [loading, setLoading] = useState(false);

  if (alreadyConnected) {
    return (
      <Layout step={1}>
        <div style={{
          color: 'var(--success)',
          fontSize: '2rem',
          marginBottom: 16,
        }}>✓</div>
        <h2 style={{ fontSize: '1.3rem', marginBottom: 8 }}>Google Connected</h2>
        <p style={{ color: 'var(--text-secondary)', marginBottom: 24 }}>
          Your Google account is already linked.
        </p>
        <button
          onClick={onConnected}
          style={{
            background: 'var(--accent)',
            color: '#000',
            border: 'none',
            borderRadius: 8,
            padding: '12px 32px',
            fontSize: '1rem',
            fontWeight: 600,
          }}
        >
          Continue
        </button>
      </Layout>
    );
  }

  const handleSignIn = async () => {
    setLoading(true);
    onError(null);
    try {
      const res = await fetch('/api/auth/google/url');
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        onError(data.error || 'Failed to get sign-in URL');
        setLoading(false);
      }
    } catch {
      onError('Failed to connect to NanoClaw API');
      setLoading(false);
    }
  };

  return (
    <Layout step={1}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: '2rem', marginBottom: 12 }}>Meet your agent</h1>
        <p style={{
          color: 'var(--text-secondary)',
          fontSize: '1.05rem',
          marginBottom: 32,
          lineHeight: 1.5,
        }}>
          Connect your Google account to give your agent access to Gmail, Drive, and Calendar.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        <button
          onClick={handleSignIn}
          disabled={loading}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            width: '100%',
            maxWidth: 300,
            margin: '0 auto 24px',
            padding: '14px 24px',
            background: '#fff',
            color: '#333',
            border: 'none',
            borderRadius: 8,
            fontSize: '1rem',
            fontWeight: 500,
            opacity: loading ? 0.6 : 1,
          }}
        >
          <svg width="20" height="20" viewBox="0 0 48 48">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
          </svg>
          {loading ? 'Connecting...' : 'Sign in with Google'}
        </button>

        <div style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          alignItems: 'center',
          color: 'var(--text-secondary)',
          fontSize: '0.85rem',
        }}>
          <span>🔒 Gmail · Drive · Calendar · Sheets</span>
        </div>
      </div>
    </Layout>
  );
}
```

**Step 3: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

**Step 4: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/screens/GoogleSignIn.tsx onboarding/src/components/ErrorBanner.tsx
git commit -m "feat: add Google Sign-In screen and error banner component"
```

---

## Task 11: Connect WhatsApp Screen (WebSocket QR)

**Files:**
- Create: `onboarding/src/screens/ConnectWhatsApp.tsx`
- Create: `onboarding/src/components/QRCode.tsx`

**Context:**
- Headline: "Connect WhatsApp"
- Subtext with instructions
- QR code rendered large and centered, with cyan glow border
- QR updates live via WebSocket — connect to `ws://localhost:5173/api/whatsapp/qr` (proxied by Vite)
- Below QR: "Waiting for scan..." animated indicator
- On `{ type: 'connected' }` → calls `onConnected` callback
- Uses `qrcode.react` package to render QR from the raw string

**Step 1: Create `QRCode.tsx`**

```tsx
import { QRCodeSVG } from 'qrcode.react';

interface QRCodeDisplayProps {
  data: string;
}

export default function QRCodeDisplay({ data }: QRCodeDisplayProps) {
  return (
    <div className="qr-glow" style={{
      display: 'inline-block',
      margin: '0 auto',
    }}>
      <QRCodeSVG
        value={data}
        size={260}
        bgColor="#12121a"
        fgColor="#f0f0f5"
        level="M"
      />
    </div>
  );
}
```

**Step 2: Create `ConnectWhatsApp.tsx`**

```tsx
import { useEffect, useRef, useState } from 'react';
import Layout from '../components/Layout';
import QRCodeDisplay from '../components/QRCode';
import ErrorBanner from '../components/ErrorBanner';

interface ConnectWhatsAppProps {
  onConnected: () => void;
  alreadyConnected: boolean;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function ConnectWhatsApp({ onConnected, alreadyConnected, error, onError }: ConnectWhatsAppProps) {
  const [qrData, setQrData] = useState<string | null>(null);
  const [status, setStatus] = useState<'connecting' | 'waiting' | 'connected'>('connecting');
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    if (alreadyConnected) {
      setStatus('connected');
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/api/whatsapp/qr`);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'qr') {
          setQrData(msg.data);
          setStatus('waiting');
          onError(null);
        } else if (msg.type === 'connected') {
          setStatus('connected');
          setTimeout(() => onConnected(), 800);
        } else if (msg.type === 'error') {
          onError(msg.message || 'WhatsApp connection failed');
        }
      } catch {
        // Ignore parse errors
      }
    };

    ws.onerror = () => {
      onError('WebSocket connection failed — is NanoClaw running?');
    };

    ws.onclose = () => {
      if (status !== 'connected') {
        // Try to reconnect after a delay
        setTimeout(() => {
          if (wsRef.current === ws) {
            onError('Connection lost. Refresh the page to try again.');
          }
        }, 2000);
      }
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [alreadyConnected]); // eslint-disable-line react-hooks/exhaustive-deps

  if (status === 'connected') {
    return (
      <Layout step={2}>
        <div style={{
          color: 'var(--success)',
          fontSize: '3rem',
          marginBottom: 16,
        }}>✓</div>
        <h2 style={{ fontSize: '1.3rem' }}>WhatsApp Connected</h2>
      </Layout>
    );
  }

  return (
    <Layout step={2}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: '1.8rem', marginBottom: 12 }}>Connect WhatsApp</h1>
        <p style={{
          color: 'var(--text-secondary)',
          marginBottom: 32,
          lineHeight: 1.5,
        }}>
          Open WhatsApp → Linked Devices → Scan this code
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {qrData ? (
          <div style={{ marginBottom: 24 }}>
            <QRCodeDisplay data={qrData} />
          </div>
        ) : (
          <div style={{
            width: 308,
            height: 308,
            margin: '0 auto 24px',
            background: 'var(--bg-surface)',
            borderRadius: 16,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
          }}>
            Generating QR code...
          </div>
        )}

        <p style={{
          color: 'var(--accent)',
          fontSize: '0.9rem',
          animation: 'pulse 2s ease-in-out infinite',
        }}>
          Waiting for scan...
        </p>

        <style>{`
          @keyframes pulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.5; }
          }
        `}</style>
      </div>
    </Layout>
  );
}
```

**Step 3: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

**Step 4: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/screens/ConnectWhatsApp.tsx onboarding/src/components/QRCode.tsx
git commit -m "feat: add Connect WhatsApp screen with live QR WebSocket streaming"
```

---

## Task 12: Pick Group & Complete Screens

**Files:**
- Create: `onboarding/src/screens/PickGroup.tsx`
- Create: `onboarding/src/screens/Complete.tsx`
- Create: `onboarding/src/components/GroupCard.tsx`

**Context:**
- PickGroup: headline "Where should I live?", scrollable list of group cards, search filter bar, "Create a new group" option at bottom
- GroupCard: group name + member count, selectable with hover effect, 1px border brightens to accent on hover
- On selection → calls `/api/setup/complete` with `{ groupJid, groupName }`
- Complete: "You're all set!" with green checkmark and radial glow animation, "Open WhatsApp" deep link button

**Step 1: Create `GroupCard.tsx`**

```tsx
interface GroupCardProps {
  name: string;
  participantCount: number;
  selected: boolean;
  onClick: () => void;
}

export default function GroupCard({ name, participantCount, selected, onClick }: GroupCardProps) {
  return (
    <button
      onClick={onClick}
      style={{
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '14px 16px',
        background: selected ? 'var(--accent-dim)' : 'var(--bg-surface)',
        border: `1px solid ${selected ? 'var(--accent)' : 'var(--border)'}`,
        borderRadius: 10,
        color: 'var(--text-primary)',
        fontSize: '0.95rem',
        transition: 'all 150ms ease',
      }}
      onMouseEnter={(e) => {
        if (!selected) {
          e.currentTarget.style.background = 'var(--bg-surface-hover)';
          e.currentTarget.style.borderColor = 'var(--accent)';
        }
      }}
      onMouseLeave={(e) => {
        if (!selected) {
          e.currentTarget.style.background = 'var(--bg-surface)';
          e.currentTarget.style.borderColor = 'var(--border)';
        }
      }}
    >
      <span style={{ fontWeight: 500 }}>{name}</span>
      {participantCount > 0 && (
        <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
          {participantCount} members
        </span>
      )}
    </button>
  );
}
```

**Step 2: Create `PickGroup.tsx`**

```tsx
import { useEffect, useState } from 'react';
import Layout from '../components/Layout';
import GroupCard from '../components/GroupCard';
import ErrorBanner from '../components/ErrorBanner';
import type { Group } from '../hooks/useOnboarding';

interface PickGroupProps {
  groups: Group[];
  onGroupsFetched: (groups: Group[]) => void;
  onComplete: () => void;
  error: string | null;
  onError: (error: string | null) => void;
}

export default function PickGroup({ groups, onGroupsFetched, onComplete, error, onError }: PickGroupProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(groups.length === 0);

  useEffect(() => {
    if (groups.length > 0) return;
    setLoading(true);
    fetch('/api/groups')
      .then((res) => res.json())
      .then((data) => {
        onGroupsFetched(data.groups || []);
        setLoading(false);
      })
      .catch((err) => {
        onError('Failed to fetch groups: ' + (err.message || 'unknown error'));
        setLoading(false);
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = groups.filter((g) =>
    g.name.toLowerCase().includes(search.toLowerCase()),
  );

  const handleSelect = async (group: Group) => {
    setSelected(group.jid);
    setSubmitting(true);
    onError(null);
    try {
      const res = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupJid: group.jid, groupName: group.name }),
      });
      const data = await res.json();
      if (data.success) {
        onComplete();
      } else {
        onError(data.error || 'Setup failed');
        setSubmitting(false);
        setSelected(null);
      }
    } catch {
      onError('Failed to complete setup');
      setSubmitting(false);
      setSelected(null);
    }
  };

  return (
    <Layout step={3}>
      <div className="screen-enter screen-active">
        <h1 style={{ fontSize: '1.8rem', marginBottom: 12 }}>Where should I live?</h1>
        <p style={{
          color: 'var(--text-secondary)',
          marginBottom: 24,
          lineHeight: 1.5,
        }}>
          Pick the WhatsApp group where your agent will respond.
        </p>

        {error && <ErrorBanner message={error} onDismiss={() => onError(null)} />}

        {loading ? (
          <p style={{ color: 'var(--text-secondary)' }}>Loading groups...</p>
        ) : (
          <>
            {groups.length > 5 && (
              <input
                type="text"
                placeholder="Search groups..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  color: 'var(--text-primary)',
                  fontSize: '0.95rem',
                  marginBottom: 16,
                  outline: 'none',
                }}
              />
            )}

            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              maxHeight: 400,
              overflowY: 'auto',
              marginBottom: 16,
            }}>
              {filtered.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', padding: 16 }}>
                  No groups found. Create one on WhatsApp first.
                </p>
              ) : (
                filtered.map((group) => (
                  <GroupCard
                    key={group.jid}
                    name={group.name}
                    participantCount={group.participantCount}
                    selected={selected === group.jid}
                    onClick={() => !submitting && handleSelect(group)}
                  />
                ))
              )}
            </div>

            {submitting && (
              <p style={{ color: 'var(--accent)', fontSize: '0.9rem' }}>
                Setting up your agent...
              </p>
            )}
          </>
        )}
      </div>
    </Layout>
  );
}
```

**Step 3: Create `Complete.tsx`**

```tsx
import Layout from '../components/Layout';

export default function Complete() {
  return (
    <Layout step={3}>
      <div className="screen-enter screen-active" style={{ paddingTop: 40 }}>
        <div style={{
          width: 80,
          height: 80,
          borderRadius: '50%',
          background: 'rgba(0, 255, 136, 0.1)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 24px',
          boxShadow: '0 0 40px rgba(0, 255, 136, 0.2)',
          animation: 'glow-pulse 2s ease-in-out infinite',
        }}>
          <span style={{ color: 'var(--success)', fontSize: '2.5rem' }}>✓</span>
        </div>

        <h1 style={{ fontSize: '2rem', marginBottom: 12 }}>You're all set!</h1>
        <p style={{
          color: 'var(--text-secondary)',
          fontSize: '1.05rem',
          marginBottom: 32,
          lineHeight: 1.5,
        }}>
          Your agent is ready and will introduce itself in the group.
          You can close this page.
        </p>

        <a
          href="https://wa.me"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: 'inline-block',
            padding: '14px 32px',
            background: 'var(--accent)',
            color: '#000',
            borderRadius: 8,
            fontSize: '1rem',
            fontWeight: 600,
            textDecoration: 'none',
          }}
        >
          Open WhatsApp
        </a>

        <style>{`
          @keyframes glow-pulse {
            0%, 100% { box-shadow: 0 0 40px rgba(0, 255, 136, 0.2); }
            50% { box-shadow: 0 0 60px rgba(0, 255, 136, 0.35); }
          }
        `}</style>
      </div>
    </Layout>
  );
}
```

**Step 4: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

**Step 5: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/screens/ onboarding/src/components/GroupCard.tsx
git commit -m "feat: add Pick Group and Complete screens with group selection"
```

---

## Task 13: Wire Up App Router & OAuth Callback

**Files:**
- Modify: `onboarding/src/App.tsx` (full routing with all screens)

**Context:**
- Main route `/` renders the onboarding flow based on `useOnboarding` state
- `/callback` route handles the Google OAuth redirect — extracts `code` param, calls `/api/auth/google/callback`, then navigates to `/`
- Use `useOnboarding` hook for state management
- Auto-advance between steps based on state changes

**Step 1: Rewrite `App.tsx`**

```tsx
import { BrowserRouter, Routes, Route, useNavigate, useSearchParams } from 'react-router-dom';
import { useEffect } from 'react';
import { useOnboarding } from './hooks/useOnboarding';
import GoogleSignIn from './screens/GoogleSignIn';
import ConnectWhatsApp from './screens/ConnectWhatsApp';
import PickGroup from './screens/PickGroup';
import Complete from './screens/Complete';

function OAuthCallback({ onSuccess, onError }: { onSuccess: () => void; onError: (msg: string) => void }) {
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
        if (data.success) {
          onSuccess();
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
    <div style={{
      color: 'var(--text-secondary)',
      textAlign: 'center',
      marginTop: '40vh',
    }}>
      Completing sign-in...
    </div>
  );
}

function OnboardingFlow() {
  const {
    step,
    googleConnected,
    whatsappConnected,
    groups,
    error,
    loading,
    setGoogleConnected,
    setWhatsAppConnected,
    setGroups,
    setComplete,
    setError,
  } = useOnboarding();

  if (loading) {
    return (
      <div style={{
        color: 'var(--text-secondary)',
        textAlign: 'center',
        marginTop: '40vh',
        fontFamily: 'Orbitron',
      }}>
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
        <ConnectWhatsApp
          onConnected={setWhatsAppConnected}
          alreadyConnected={whatsappConnected}
          error={error}
          onError={setError}
        />
      );
    case 3:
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
      return <Complete />;
  }
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

function AppRoutes() {
  const {
    setGoogleConnected,
    setError,
  } = useOnboarding();

  return (
    <Routes>
      <Route path="/callback" element={
        <OAuthCallback onSuccess={setGoogleConnected} onError={setError} />
      } />
      <Route path="/*" element={<OnboardingFlow />} />
    </Routes>
  );
}
```

Wait — there's a problem. The `useOnboarding` hook is called in both `AppRoutes` and `OnboardingFlow`, creating two separate state instances. Fix: lift the hook to `AppRoutes` and pass state down.

Corrected `App.tsx`:

```tsx
import { BrowserRouter, Routes, Route, useNavigate, useSearchParams } from 'react-router-dom';
import { useEffect } from 'react';
import { useOnboarding } from './hooks/useOnboarding';
import GoogleSignIn from './screens/GoogleSignIn';
import ConnectWhatsApp from './screens/ConnectWhatsApp';
import PickGroup from './screens/PickGroup';
import Complete from './screens/Complete';

function OAuthCallback({ onSuccess, onError }: { onSuccess: () => void; onError: (msg: string) => void }) {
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
        if (data.success) {
          onSuccess();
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
    <div style={{
      color: 'var(--text-secondary)',
      textAlign: 'center',
      marginTop: '40vh',
    }}>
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
      <Route path="/callback" element={
        <OAuthCallback onSuccess={state.setGoogleConnected} onError={state.setError} />
      } />
      <Route path="/*" element={<OnboardingFlow {...state} />} />
    </Routes>
  );
}

function OnboardingFlow(props: ReturnType<typeof useOnboarding>) {
  const {
    step,
    googleConnected,
    whatsappConnected,
    groups,
    error,
    loading,
    setGoogleConnected,
    setWhatsAppConnected,
    setGroups,
    setComplete,
    setError,
  } = props;

  if (loading) {
    return (
      <div style={{
        color: 'var(--text-secondary)',
        textAlign: 'center',
        marginTop: '40vh',
        fontFamily: 'Orbitron',
      }}>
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
        <ConnectWhatsApp
          onConnected={setWhatsAppConnected}
          alreadyConnected={whatsappConnected}
          error={error}
          onError={setError}
        />
      );
    case 3:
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
      return <Complete />;
  }
}
```

**Step 2: Build and verify**

```bash
cd /Users/sidgraph/NanoClaw/onboarding && npm run build
```

**Step 3: Commit**

```bash
cd /Users/sidgraph/NanoClaw
git add onboarding/src/App.tsx
git commit -m "feat: wire up app router with OAuth callback and onboarding flow"
```

---

## Task 14: Integration Test

**Files:**
- None created — this is a manual verification task

**Step 1: Build backend**

```bash
cd /Users/sidgraph/NanoClaw
npm run build
```

Expected: No TypeScript errors.

**Step 2: Build frontend**

```bash
cd /Users/sidgraph/NanoClaw/onboarding
npm run build
```

Expected: Vite builds successfully.

**Step 3: Start NanoClaw and frontend dev server**

In one terminal:
```bash
cd /Users/sidgraph/NanoClaw
node dist/index.js
```

In another terminal:
```bash
cd /Users/sidgraph/NanoClaw/onboarding
npm run dev
```

**Step 4: Test the onboarding flow**

1. Open `http://localhost:5173` in a browser
2. Verify the dark-themed Google Sign-In screen appears with:
   - "NANOCLAW" logo top-left
   - 3-dot step indicator top-right (first dot glowing)
   - "Meet your agent" headline
   - "Sign in with Google" button
3. Verify `/api/health` returns `{"status":"ok"}`
4. Verify `/api/auth/status` returns the current auth state

**Step 5: Fix any issues found**

If build errors or runtime issues are found, fix them and re-test.

**Step 6: Final commit**

```bash
cd /Users/sidgraph/NanoClaw
git add -A
git commit -m "feat: onboarding frontend — 3-screen flow with API backend

- Express API on port 3001 with Google OAuth, WhatsApp QR WebSocket, groups endpoints
- React + Vite frontend with dark futuristic theme
- 3-screen flow: Google Sign-In → WhatsApp QR scan → Pick Group
- Auto-resume interrupted onboarding via /api/auth/status
- WhatsApp channel gracefully handles missing auth for onboarding mode"
```
