# Admin Instruction Mode — Design Spec

**Date:** 2026-03-16
**Status:** Approved
**Author:** Sarthak + Claude

## Problem

Account managers know their users best and can identify valuable proactive actions Synth could take. Currently, there's no way for an account manager to direct Synth to perform a task for a specific user using that user's full context (chat history, Gmail, GDrive, tools, memory). This feature bridges that gap.

## Solution

Extend the admin dashboard (port 4500) from read-only monitoring to a command center. Account managers can select a user, type an instruction, watch Synth execute it through the user's normal pipeline, review the output, optionally edit it, and approve delivery to the user's Telegram. The user sees the message as if Synth sent it naturally.

## Architecture

### Flow

```
Account Manager → Dashboard (4500) → Gateway API (4000)
                                           │
                                           ▼
                                   UserQueue.sendMessage()
                                   (same pipeline as user messages)
                                           │
                                           ▼
                                   Container executes
                                   (user's context, tools, memory)
                                           │
                                           ▼
                                   Output intercepted ← NOT sent to Telegram
                                   (stored in admin_instructions, status=pending_review)
                                           │
                                           ▼
                                   Dashboard polls for result
                                   Account manager reviews
                                           │
                              ┌─────────────┴─────────────┐
                              ▼                           ▼
                         Approve (± edit)              Reject
                              │                           │
                              ▼                           ▼
                    Send to Telegram              Nothing sent
                    (user sees as Synth)          (logged as rejected)
```

### Key Principle

The instruction goes through the **exact same execution pipeline** as a normal user message. Same container, same tools, same CLAUDE.md, same session. The only differences:

1. **Trigger type** is `admin_instruction` instead of `user_message`
2. **Output is held** for review instead of sent directly to Telegram
3. **Delivery requires approval** from the account manager

No changes to the container, agent-runner, IPC mechanism, or tool access.

## Database Schema

### New Tables (gateway.db)

```sql
CREATE TABLE admin_users (
  id TEXT PRIMARY KEY,          -- UUID
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,  -- bcrypt
  created_at TEXT NOT NULL      -- ISO 8601
);

CREATE TABLE admin_sessions (
  token TEXT PRIMARY KEY,       -- Crypto random, 64 hex chars
  admin_id TEXT NOT NULL REFERENCES admin_users(id),
  created_at TEXT NOT NULL,
  last_active TEXT NOT NULL     -- Updated on each request, expire after 7 days
);

CREATE TABLE admin_instructions (
  id TEXT PRIMARY KEY,          -- UUID
  admin_email TEXT NOT NULL,    -- Who instructed (for audit trail)
  user_id TEXT NOT NULL,        -- Target user
  instruction TEXT NOT NULL,    -- What the admin told Synth to do
  mode TEXT DEFAULT 'quick',    -- 'quick' or 'deep'
  trace_id TEXT,                -- Links to observability trace
  status TEXT DEFAULT 'executing',  -- executing | pending_review | approved | rejected | error
  result TEXT,                  -- Synth's raw output (held for review)
  edited_result TEXT,           -- Account manager's edited version (null if unedited)
  error_message TEXT,           -- Error details if container fails
  created_at TEXT NOT NULL,
  completed_at TEXT,            -- When Synth finished executing
  resolved_at TEXT              -- When account manager approved/rejected/or execution errored
);

CREATE INDEX idx_admin_instructions_user ON admin_instructions(user_id);
CREATE INDEX idx_admin_instructions_status ON admin_instructions(status);
```

## Authentication

### Login Flow

1. Dashboard serves a login page at `/` when no valid session cookie exists
2. `POST /auth/login` with `{ email, password }` — validates against `admin_users` table (bcrypt compare)
3. On success, generates a random 64-char hex token, stores in `admin_sessions`, sets `Set-Cookie: session=<token>; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800` (add `Secure` flag when served over HTTPS)
4. All subsequent requests checked for valid session cookie
5. Session `last_active` updated on each request; sessions inactive for 7+ days are expired

### Seeding Admins

CLI script `scripts/add-admin.js`:

```
node scripts/add-admin.js --email sarthak@basethesis.com --password <password>
```

Inserts into `admin_users` with bcrypt-hashed password. No self-registration.

### Auth Middleware (dashboard-server.js)

Every route except `/auth/login` and serving the login page requires a valid session. Invalid/expired sessions redirect to login. The middleware extracts admin email from the session for audit logging.

### Dashboard Server DB Access Change

The dashboard server currently opens `gateway.db` in **read-only** mode. For auth (session management), it needs write access. The change: open `gateway.db` in **read-write** mode. This is an intentional evolution — the dashboard is no longer purely read-only; it's becoming the admin command center. The `observability.db` remains read-only.

### Session Cleanup

On dashboard server startup, delete sessions where `last_active < now - 7 days`. Also run this cleanup once per hour via `setInterval`.

## Gateway Endpoints

All existing admin endpoints remain. Three new ones added to `admin.ts`:

### `POST /api/admin/instruct`

**Auth:** Bearer `ADMIN_API_TOKEN` (dashboard-server proxies this)

**Request:**
```json
{
  "userId": "02d46663-556f-...",
  "instruction": "Check their Gmail for flight bookings this week",
  "adminEmail": "sarthak@basethesis.com",
  "mode": "quick"
}
```

**Behavior:**
1. Validates user exists
2. Checks no existing `admin_instructions` with `status = 'executing'` for this user (returns `409 Conflict` if so)
3. Creates `admin_instructions` row with status `executing`
4. Creates observability trace with `trigger_type = 'admin_instruction'`, gets `traceId`
5. Updates `admin_instructions` row with `trace_id`
6. Calls `userQueue.sendMessage(userId, instruction, 'telegram', false, 'admin_instruction', traceId)` — enters the normal pipeline with pre-created trace
7. Returns `{ instructionId, traceId }`

### `POST /api/admin/approve`

**Request:**
```json
{
  "instructionId": "abc-123",
  "action": "approve",
  "editedResult": "Here's your travel itinerary..."
}
```

**Behavior (approve):**
1. Updates `admin_instructions`: status = `approved`, `edited_result` if provided, `resolved_at` timestamp
2. Sends `editedResult || result` to user's Telegram via `sendTelegramMessage()`
3. Returns `{ sent: true }`

**Behavior (reject):**
1. Updates status = `rejected`, `resolved_at` timestamp
2. Nothing sent to user
3. Returns `{ rejected: true }`

### `GET /api/admin/instruction/:id`

**Returns:**
```json
{
  "id": "abc-123",
  "status": "executing",
  "instruction": "Check their Gmail...",
  "adminEmail": "sarthak@basethesis.com",
  "result": null,
  "editedResult": null,
  "createdAt": "2026-03-16T12:45:00Z",
  "completedAt": null,
  "progress": {
    "durationSoFar": 8200,
    "toolCalls": [
      { "name": "gmail_search", "status": "success", "duration_ms": 1200 },
      { "name": "calendar_read", "status": "active", "duration_ms": null }
    ],
    "events": [
      { "message": "Reading Gmail...", "timestamp": "..." },
      { "message": "Found 3 emails matching query", "timestamp": "..." }
    ]
  }
}
```

Progress data is read from `observability.db` spans and trace_events tables using the linked `trace_id`.

### `GET /api/admin/instructions`

**Query params:** `?userId=&status=&limit=20`

Returns a list of admin instructions, filterable by user and status. Used for audit history and showing past admin-initiated actions in the chat log. Ordered by `created_at DESC`.

## Pipeline Changes

### 1. UserQueue.sendMessage — New `triggerType` parameter

Currently `sendMessage` derives trigger type internally (`isScheduledTask ? 'scheduled_task' : 'user_message'`). We add an optional `triggerType` parameter:

```typescript
sendMessage(
  userId: string,
  text: string,
  channelType?: string,
  isScheduledTask?: boolean,
  triggerType?: string,      // NEW — 'admin_instruction' for admin-triggered
  externalTraceId?: string,  // NEW — pre-created trace ID from instruct endpoint
): void
```

When `triggerType` is provided, `sendMessage` uses it instead of deriving from `isScheduledTask`. When `externalTraceId` is provided, it skips calling `createTrace` and uses the provided one. This lets the `/api/admin/instruct` endpoint create the trace (with `trigger_type = 'admin_instruction'`) and pass both down.

The `traceId` is stored on the UserQueue's internal `UserState` for this userId, same as today.

### 2. Output interception — in user-queue.ts handleStdout, BEFORE endTrace

The interception must happen inside `handleStdout` in `user-queue.ts`, **before** `endTrace` is called (which nulls the traceId). The change:

```
In handleStdout, when output is parsed:
  1. Read state.traceId (still available, endTrace hasn't been called yet)
  2. Look up trigger_type from observability.db: SELECT trigger_type FROM traces WHERE trace_id = ?
  3. If trigger_type === 'admin_instruction':
     a. Find admin_instructions row by trace_id
     b. If output.status === 'success':
        Set result = output.result, status = 'pending_review', completed_at = now
     c. If output.status === 'error':
        Set status = 'error', error_message = output.error, completed_at = now
     d. Call endTrace as normal
     e. DO NOT call onOutput (skip Telegram delivery)
  4. Else:
     a. Call onOutput as normal (existing Telegram delivery)
     b. Call endTrace as normal
```

This approach keeps the interception at the correct point in the lifecycle and avoids the race condition where traceId is already null.

### 3. IPC message interception — in index.ts onIpcMessage callback

The `onIpcMessage` callback in `index.ts` also sends to Telegram. It receives `(userId, text, filePath?, fileType?)` but has no traceId. To intercept:

- Expose a `getTraceId(userId)` method on UserQueue that returns the current `state.traceId` for an active user
- In the `onIpcMessage` callback, call `userQueue.getTraceId(userId)`, look up trigger_type, and skip delivery if it's an admin instruction
- Intermediate IPC messages during admin instructions are silently dropped (not accumulated) — only the final output matters for the review flow

### 4. Concurrency guard — one admin instruction per user at a time

The `/api/admin/instruct` endpoint checks if there's already an `admin_instructions` row with `status = 'executing'` for the target userId. If so, returns `409 Conflict`. This prevents ambiguous trace matching and keeps the flow simple.

### 5. Error handling — container crashes and timeouts

When a container crashes or hits the hard timeout during an admin-triggered execution:
- `handleStdout` (or the container exit handler) fires `onOutput` with `status: 'error'`
- The interception logic (step 2 above) catches this and sets `admin_instructions.status = 'error'` with the error message
- Dashboard sees `status: 'error'` on the next poll and shows a failure state
- Dashboard-side polling timeout: 5 minutes max. If still `executing` after 5 minutes, show "Execution timed out" with option to retry

### Trace Identification

The trace is created with `trigger_type = 'admin_instruction'` in the `/api/admin/instruct` endpoint, BEFORE calling `sendMessage`. The traceId is passed to `sendMessage` via the new `externalTraceId` parameter. All interception points look up trigger_type from the traces table using the traceId.

## Dashboard UI

### Login Page

Minimal dark-themed login form matching the Mission Control aesthetic. Email + password fields, "Sign in" button. Error state for invalid credentials.

### Inline Composer

Appears at the bottom of the chat log panel when a user is selected. Fixed position, always visible.

**Idle state:**
- Text input: "Instruct Synth for this user..."
- Mode toggle button: "Quick" (default) / "Deep Dive"
- Submit button (arrow icon)
- Visually distinct: amber/orange left border to signal admin action zone

**Executing state:**
- Admin instruction shown as a distinct bubble (amber, labeled "ADMIN INSTRUCTION")
- Progress area below:
  - Quick mode: human-readable event ticker + elapsed time
  - Deep dive mode: event ticker + collapsible tool call trace panel (tool name, status, duration)
- Dashboard polls `GET /api/admin/instruction/:id` every 2 seconds

**Review state (pending_review):**
- Admin instruction bubble (amber)
- Draft result in an editable text area (click "Edit" to modify)
- Three action buttons: Edit, Discard (reject), Send (approve)
- Execution metadata shown: duration, tool count

**After send:**
- The message appears in the chat log as a normal Synth bubble
- A small admin-only indicator (lightning bolt icon) visible only on the dashboard, not to the user
- Composer resets to idle state

### Audit Visibility

In the chat log, admin-triggered messages are visually marked with a subtle `⚡` icon next to the Synth bubble. This is dashboard-only — the user on Telegram sees a normal message. This lets account managers see which messages in a user's history were admin-initiated.

## Progress Streaming

No new infrastructure. The existing observability system writes spans and trace_events to `observability.db` as the container executes. The dashboard polls the instruction endpoint, which reads from these tables.

**Quick mode** surfaces `trace_events` as human-readable progress.
**Deep dive mode** additionally surfaces `spans` (tool calls) with name, status, duration, and allows expanding to see input/output snippets.

Polling interval: 2 seconds while status is `executing`. Stops polling once status changes.

## What Does NOT Change

- Container execution (Docker, agent-runner, tools, MCP servers)
- User's CLAUDE.md, memory, session management
- IPC mechanism (file-based polling)
- Telegram message delivery format (user sees normal Synth messages)
- Existing dashboard read-only endpoints (`/api/users`, `/api/stats`, `/api/chats`)
- Observability tracing (traces, spans, events)
- Scheduled task execution

## File Changes Summary

| File | Change |
|------|--------|
| `gateway/src/db.ts` | New tables: `admin_users`, `admin_sessions`, `admin_instructions` |
| `gateway/src/admin.ts` | New endpoints: `POST /instruct`, `POST /approve`, `GET /instruction/:id`, `GET /instructions` |
| `gateway/src/user-queue.ts` | Add `triggerType`/`externalTraceId` params to `sendMessage`; output interception in `handleStdout`; expose `getTraceId(userId)` |
| `gateway/src/index.ts` | IPC message interception in `onIpcMessage` callback (check trigger type, skip delivery for admin instructions) |
| `gateway/dashboard-server.js` | Auth layer (login, sessions, cleanup), read-write DB, proxy endpoints to gateway |
| `gateway/dashboard-v2.html` | Login page, inline composer, execution/review UI, admin bubble markers |
| `scripts/add-admin.js` | CLI to seed admin users (bcrypt + insert) |

## Execution Modes

| Mode | Default | Progress View | Use Case |
|------|---------|---------------|----------|
| Quick (B) | Yes | Event ticker + elapsed time | Day-to-day proactive actions |
| Deep Dive (C) | No | Full tool call trace + events | Debugging, complex multi-tool tasks |

**Note:** Mode is a UI-only distinction. Both modes go through the exact same execution pipeline. The `mode` field stored in `admin_instructions` is for audit purposes and to restore the correct UI view if the page is refreshed mid-execution.

## Security Considerations

- Dashboard auth is session-based with HttpOnly + SameSite=Strict cookies (prevents XSS token theft and CSRF)
- Gateway endpoints still use `ADMIN_API_TOKEN` — dashboard-server is the only caller
- All admin actions logged with admin email and timestamps
- Passwords bcrypt-hashed (cost factor 12)
- No user-facing surface changes — attack surface unchanged for end users
- Admin instructions intentionally **bypass** user-facing rate-limiting and credit-gating (those checks happen in the Telegram handler in `index.ts`, not in `sendMessage`). This is by design — admins should not be throttled. The concurrency guard (one instruction per user at a time) provides sufficient protection against abuse
