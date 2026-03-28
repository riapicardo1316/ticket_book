# Multi-Messenger Onboarding with Gateway Service — Design Document

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:writing-plans to create the implementation plan from this design.

**Goal:** Add Telegram as an alternative to WhatsApp during NanoClaw onboarding. Users pick one messenger. A central Gateway Service hosts a shared Telegram bot, routes messages to per-user NanoClaw containers, and manages the onboarding flow.

**Architecture:** Gateway Service (Node.js) sits between users and NanoClaw containers. It hosts the shared `@SynthBot`, manages container lifecycle via Docker SDK, and provides the onboarding API. Each user gets an isolated NanoClaw container. WhatsApp runs decentralized (Baileys per container), Telegram runs centralized (single bot in Gateway with message routing).

**Tech Stack:** Gateway: Node.js, grammy (Telegram), Express + ws, dockerode, better-sqlite3, googleapis. Frontend: React 19, Vite, TypeScript. Containers: existing NanoClaw image.

---

## 1. Architecture (Local-First)

```
+-----------------+     +----------------------+     +---------------------+
|  Onboarding Web |     |   Gateway Service    |     |  Docker Containers   |
|  localhost:5174 |---->|   localhost:4000     |---->|  (one per user)      |
|                 |     |                      |     |                      |
|  - Google OAuth |     |  - @SynthBot host |     |  nanoclaw-user-a     |
|  - Pick messenger|    |  - Message routing   |     |  nanoclaw-user-b     |
|  - Complete     |     |  - SQLite user DB    |     |  ...                 |
|                 |     |  - Container lifecycle|     |                      |
+-----------------+     +----------------------+     +---------------------+
```

**Gateway Service** — always-on Node.js process:
- Hosts the single `@SynthBot` Telegram bot (grammy)
- REST API for the onboarding frontend
- SQLite database mapping users to containers
- Docker SDK (dockerode) to spin up/stop NanoClaw containers
- Health-checks containers periodically

**NanoClaw Containers** — one per user:
- Existing NanoClaw code, largely unchanged
- WhatsApp users: container runs Baileys directly
- Telegram users: container receives messages from Gateway via internal HTTP API
- Each container has isolated `store/` and `data/` volumes

**Onboarding Web** — central signup page:
- Talks to Gateway API (not directly to NanoClaw containers)
- Serves the 4-step onboarding flow

---

## 2. Onboarding Flow (Revised)

Four steps. User picks their messenger. Flow adapts accordingly.

### Step 1 — Google Sign-In

Unchanged from current design. "Sign in with Google" grants Gmail, Drive, Calendar, Sheets scopes. Tokens stored by Gateway in the user record (not in container `.env`).

### Step 2 — Pick Your Messenger

Two large cards side by side:

- **WhatsApp** — icon + "Scan a QR code to connect"
- **Telegram** — icon + "One click — open in Telegram"

User picks one. Choice saved to Gateway's user record.

### Step 3 — Connect

**If WhatsApp:**
1. Gateway spins up a NanoClaw container for this user (needed for Baileys)
2. QR code streamed via WebSocket: Frontend <-> Gateway <-> Container
3. User scans QR with phone
4. On success: "Pick your group" sub-step
5. User selects group from list (fetched via container)

**If Telegram:**
1. Frontend shows "Open NanoClaw on Telegram" button
2. Button URL: `t.me/SynthBot?start={link_token}`
3. User clicks -> Telegram opens -> sends `/start {link_token}` to bot
4. Gateway matches `link_token` to onboarding session
5. Gateway stores `telegram_user_id` in user record
6. Frontend auto-advances via WebSocket notification
7. No group selection — direct chat with bot is the channel

### Step 4 — Complete

- "You're all set!" screen
- For Telegram: Gateway spins up container now (not needed until this point)
- Cold-start greeting sent via chosen messenger
- "Open WhatsApp" or "Open Telegram" button

### Container Provisioning Timing

- **WhatsApp users:** Container starts at step 3 (before QR scan — Baileys needs to run)
- **Telegram users:** Container starts at step 4 (after linking — not needed earlier)

---

## 3. Gateway Service Design

### Database Schema (SQLite)

```sql
CREATE TABLE users (
  id TEXT PRIMARY KEY,              -- UUID
  email TEXT UNIQUE NOT NULL,       -- from Google OAuth
  google_tokens TEXT NOT NULL,      -- encrypted JSON (access + refresh)
  messenger TEXT NOT NULL,          -- 'whatsapp' | 'telegram'
  telegram_user_id TEXT,            -- set when Telegram user sends /start
  container_id TEXT,                -- Docker container name
  container_port INTEGER,           -- internal HTTP port
  status TEXT NOT NULL DEFAULT 'onboarding',  -- 'onboarding' | 'active' | 'paused'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE link_tokens (
  token TEXT PRIMARY KEY,           -- UUID, one-time use
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,         -- 10 minute expiry
  used INTEGER NOT NULL DEFAULT 0
);
```

### API Endpoints (port 4000)

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/api/auth/google/url` | Returns Google OAuth URL |
| `GET` | `/api/auth/google/callback` | Exchanges code, stores tokens per-user |
| `GET` | `/api/auth/status` | Returns connection state for current session |
| `POST` | `/api/onboarding/messenger` | Saves messenger choice (`whatsapp` or `telegram`) |
| `GET` | `/api/onboarding/telegram/link` | Returns `t.me/SynthBot?start={token}` URL |
| `WS` | `/api/onboarding/telegram/status` | Notifies frontend when Telegram user links |
| `WS` | `/api/onboarding/whatsapp/qr` | Proxies QR codes from user's container |
| `GET` | `/api/onboarding/groups` | Proxies group list from user's container |
| `POST` | `/api/onboarding/complete` | Finalizes setup, triggers cold-start |
| `POST` | `/api/reset` | Tears down container, clears user data |

### Telegram Bot Logic

Bot runs inside Gateway (grammy). Routing logic:

```
Message from Telegram user
    |
    v
Look up user by telegram_user_id in DB
    |
    +--> Found + active? --> Forward to container via HTTP POST
    |
    +--> Not found? --> Check link_tokens for /start payload
    |       |
    |       +--> Valid token? --> Link user, reply "Connected!"
    |       |
    |       +--> No token? --> Reply "Visit nanoclaw.com to get started"
    |
    +--> Found + paused? --> Reply "Your assistant is paused"
```

### Container Lifecycle

- Uses `dockerode` to manage Docker containers
- Each container: `nanoclaw-{user_id_short}` naming
- Port allocation: Gateway assigns ports starting from 3001
- Persistent volumes per user: `nanoclaw-{user_id}-store` and `nanoclaw-{user_id}-data`
- Gateway injects Google tokens into container via environment variables or mounted `.env`
- Health check: `GET /api/health` every 30 seconds, restart on 3 consecutive failures

---

## 4. Message Flow

### Telegram Path

**Inbound (User -> Agent):**

```
User sends message on Telegram
    -> Telegram API -> @SynthBot (Gateway)
    -> Gateway looks up user by telegram_user_id
    -> Gateway POST http://localhost:{port}/api/inbound
       { from: "tg:12345", text: "...", timestamp: "..." }
    -> NanoClaw container processes message (stores, triggers agent)
```

**Outbound (Agent -> User):**

```
Agent generates response
    -> NanoClaw container POST http://localhost:4000/api/outbound
       { userId: "uuid", text: "..." }
    -> Gateway looks up telegram_user_id
    -> Gateway sends via @SynthBot -> Telegram API -> User
```

### WhatsApp Path

**Unchanged.** Baileys runs inside each container. Messages flow directly between WhatsApp servers and the container. Gateway is not involved in WhatsApp message flow after onboarding.

### Asymmetry Summary

| Aspect | WhatsApp | Telegram |
|--------|----------|----------|
| Connection | Per-container (Baileys) | Centralized (Gateway bot) |
| Inbound messages | Baileys socket -> container | Telegram API -> Gateway -> container |
| Outbound messages | Container -> Baileys -> WhatsApp | Container -> Gateway -> Telegram API |
| Auth state | `store/auth/` in container volume | Bot token in Gateway config |
| Gateway involvement | QR proxy during onboarding only | All messages, always |

---

## 5. Telegram Session Linking

The `?start=` deep link mechanism connects a Telegram user to their onboarding session.

**Flow:**

1. User completes Google Sign-In -> Gateway creates user record + `link_token` (UUID, 10 min expiry)
2. User picks Telegram -> Frontend requests `/api/onboarding/telegram/link`
3. Gateway returns URL: `t.me/SynthBot?start={link_token}`
4. Frontend shows the URL as a button: "Open NanoClaw on Telegram"
5. User clicks -> Telegram opens -> bot receives `/start {link_token}`
6. Gateway validates token (not expired, not used) -> links `telegram_user_id` to user record
7. Gateway marks token as used
8. Gateway notifies frontend via WebSocket: `{ type: "linked", telegram_user_id: "..." }`
9. Frontend auto-advances to Complete step

**Bot reply on successful link:**

> "Connected! Setting up your assistant — you'll hear from me in a moment."

**Security:**
- `link_token` is a UUID v4 — unguessable
- Expires after 10 minutes
- Single-use — can't be reused after linking
- Only valid for users in `status: "onboarding"`

---

## 6. NanoClaw Container Changes

### New: GatewayChannel

A new Channel implementation for Telegram users:

```typescript
class GatewayChannel implements Channel {
  name = "telegram";

  ownsJid(jid: string): boolean {
    return jid.startsWith("tg:");
  }

  async sendMessage(jid: string, text: string): Promise<void> {
    // POST to Gateway /api/outbound
  }

  async connect(): Promise<void> {
    // Register callback URL with Gateway
    // Start listening on /api/inbound
  }

  isConnected(): boolean {
    return true; // Stateless — Gateway manages the Telegram connection
  }

  async disconnect(): Promise<void> {
    // Deregister from Gateway
  }
}
```

### New: Internal API Endpoints (per container)

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/api/inbound` | Receive forwarded message from Gateway |
| `GET` | `/api/health` | Gateway health checks |

These are added to the existing Express server in `src/api.ts`.

### Startup Logic Change

On container startup, check messenger type from config:

- `messenger: "whatsapp"` -> start WhatsAppChannel (Baileys, as today)
- `messenger: "telegram"` -> start GatewayChannel (HTTP callbacks to Gateway)

Gmail channel runs in both cases. Agent, discovery engine, IPC, scheduler, container runner — all unchanged.

### Container Config

Gateway passes messenger type and callback URL to container via environment:

```
MESSENGER=telegram           # or "whatsapp"
GATEWAY_URL=http://host.docker.internal:4000
USER_ID=uuid-of-user
```

---

## 7. Onboarding Frontend Changes

### New Screen: PickMessenger.tsx (Step 2)

Two large selectable cards:
- WhatsApp icon + "Scan a QR code to connect"
- Telegram icon + "One click — open in Telegram"

On selection -> calls `POST /api/onboarding/messenger` -> advances to step 3.

### New Screen: ConnectTelegram.tsx (Step 3, Telegram path)

1. Shows "Open NanoClaw on Telegram" button (deep link from Gateway)
2. Below: "Waiting for connection..." with pulse animation
3. WebSocket to `/api/onboarding/telegram/status` listens for link event
4. On link -> green checkmark flash -> auto-advance to Complete

### Updated: ConnectWhatsApp.tsx (Step 3, WhatsApp path)

Same QR flow but API calls go to Gateway (port 4000) which proxies to the user's container.

### Updated: useOnboarding.ts

New state fields:

```typescript
{
  step: 1 | 2 | 3 | '3b' | 'complete',    // 3b = pick group (WhatsApp only)
  messenger: 'whatsapp' | 'telegram' | null,
  googleConnected: boolean,
  messengerConnected: boolean,
  groups: Group[],
  error: string | null,
  loading: boolean,
}
```

### Updated: App.tsx routing

Step logic branches on `messenger`:
- Step 3 renders ConnectWhatsApp or ConnectTelegram based on choice
- Step 3b (PickGroup) only shows for WhatsApp users

### API base URL change

All API calls point to Gateway (`localhost:4000`) instead of NanoClaw directly (`localhost:3001`).

---

## 8. File Structure

### New: `gateway/`

```
gateway/
+-- package.json
+-- tsconfig.json
+-- src/
|   +-- index.ts              # Entry: starts bot, API, container manager
|   +-- bot.ts                # Telegram bot (grammy) — routing, /start linking
|   +-- api.ts                # Express API for onboarding frontend
|   +-- db.ts                 # SQLite — users, link tokens
|   +-- containers.ts         # dockerode — spin up/stop/health check
|   +-- router.ts             # telegram_user_id -> container mapping, forwarding
|   +-- config.ts             # Ports, bot token, container image name
+-- data/
    +-- gateway.db            # SQLite database
```

### Modified: `onboarding/src/`

```
onboarding/src/
+-- screens/
|   +-- GoogleSignIn.tsx       # unchanged
|   +-- PickMessenger.tsx      # NEW — WhatsApp or Telegram choice
|   +-- ConnectWhatsApp.tsx    # updated — talks to Gateway
|   +-- ConnectTelegram.tsx    # NEW — deep link + status polling
|   +-- PickGroup.tsx          # updated — talks to Gateway
|   +-- Complete.tsx           # updated — dynamic messenger button
+-- hooks/
|   +-- useOnboarding.ts       # updated — messenger state, branching logic
+-- components/
    +-- MessengerCard.tsx      # NEW — reusable card for step 2
```

### Modified: `src/` (NanoClaw core)

```
src/
+-- channels/
|   +-- gateway-channel.ts    # NEW — GatewayChannel for Telegram message forwarding
|   +-- whatsapp.ts           # unchanged
|   +-- gmail.ts              # unchanged
+-- api.ts                    # updated — add /api/inbound endpoint
+-- index.ts                  # updated — choose channel based on MESSENGER env var
```

---

## 9. Dependencies

### gateway/package.json

- `grammy` — Telegram Bot API
- `express` — HTTP API
- `ws` — WebSocket for onboarding status
- `dockerode` — Docker container management
- `better-sqlite3` — SQLite
- `googleapis` — Google OAuth
- `uuid` — link token generation
- `cors` — CORS for frontend

### NanoClaw additions

- No new dependencies. GatewayChannel uses built-in `http`/`fetch`.

### onboarding/ changes

- No new dependencies. Just new screens and updated API base URL.

---

## 10. Migration & Compatibility

**Existing single-user NanoClaw (no Gateway):**
- Continues to work as-is
- WhatsApp-only, direct connection, no Gateway needed
- Onboarding frontend talks to NanoClaw API on port 3001

**New multi-user setup (with Gateway):**
- Gateway manages everything
- Onboarding frontend talks to Gateway on port 4000
- Containers are isolated per user
- Supports both WhatsApp and Telegram

**Environment variable switches the mode:**
- `GATEWAY_MODE=true` — container expects messages from Gateway
- `GATEWAY_MODE=false` (default) — container connects directly (current behavior)

---

## 11. Security

| Concern | Mitigation |
|---------|------------|
| Google OAuth tokens | Encrypted at rest in Gateway DB. Injected into containers via env vars, not stored on disk. |
| Telegram bot token | Single token in Gateway config. Not exposed to containers or frontend. |
| Link tokens | UUID v4, 10 min expiry, single-use. |
| Container isolation | Separate Docker containers per user. No shared volumes. |
| Inter-service communication | All on localhost for local dev. Cloud deployment adds TLS + auth headers. |
| Onboarding sessions | Session ID in cookie/header ties browser to user record. |

---

## 12. Open Questions

1. **Bot registration**: Register `@SynthBot` (display name: "Synth") with @BotFather. Store the token in Gateway config.
2. **Container image**: Do we build a new image or use the existing NanoClaw image with env-var config?
3. **Port exhaustion**: With many users on one machine, port allocation could get tight. Consider Unix sockets or Docker networking.
4. **WhatsApp at scale**: Each WhatsApp user needs a separate phone number for Baileys. This limits WhatsApp multi-tenancy.
5. **Cloud migration**: When moving to cloud containers, Gateway needs to switch from `dockerode` to cloud provider SDK (ECS, Cloud Run API).
6. **Monitoring**: Should Gateway expose metrics (active users, message throughput, container health)?
