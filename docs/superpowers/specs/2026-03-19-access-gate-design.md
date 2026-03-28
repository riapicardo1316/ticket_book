# Access Gate: Admin-Controlled User Suspension

**Date:** 2026-03-19
**Status:** Draft
**Scope:** Gateway service — manual admin control over which users can interact with Synth

## Problem

All authenticated users can currently interact with Synth without restriction. We need manual admin control to suspend users (e.g., free tier exhaustion) while keeping the door open for future payment-based controls. Suspended users must generate **zero model costs** — no containers, no agent SDK hits.

## Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Suspension model | Separate `suspended_at` column (not reusing `status`) | Suspension is orthogonal to onboarding lifecycle. A user can be `active` (onboarded) but suspended. |
| Gate location | Entry points (bot.ts, index.ts, task-scheduler.ts) | Each check sits next to its reply mechanism. No architectural changes to UserQueue. |
| Suspended user reply | Reply every time (no rate limiting) | Simplest. Users won't hammer the bot in practice. |
| Suspension message | Default + optional per-user override | 90% use default, admin can customize for edge cases without code deploy. |
| Admin-to-user comms | New "direct message" mode (no agent) | Zero model cost. Available for all users (active + suspended). |
| Quick/deep mode for suspended users | Blocked at API level | Prevents accidental model costs. Dashboard also hides these options. |
| Scheduled tasks for suspended users | Silently skipped | No reply to user, just logged. |
| Feature flag | None (always-on) | Simple binary control. `ENABLE_CREDIT_GATE` remains separate for future payment logic. |
| Active container on suspend | Let current turn finish, gate blocks next message | Killing mid-turn wastes the cost already incurred. Simplest and safest. |
| Old `paused` status | Retired for user messaging | Was only a placeholder. `suspended_at` replaces it properly. `paused` in `scheduled_tasks.status` is unrelated (task-level pause). |
| Direct message channel | Telegram only (V1) | Multi-channel direct messaging deferred until channel manager adoption increases. |
| X bot exemption | Exempt from suspension | `synthagi-x-bot` is a system user, not a human user. Must not appear in dashboard or be suspendable. |

---

## Section 1: Database Changes

### Schema Migration

Two new columns on the `users` table:

```sql
ALTER TABLE users ADD COLUMN suspended_at TEXT;      -- ISO timestamp, NULL = not suspended
ALTER TABLE users ADD COLUMN suspended_reason TEXT;   -- custom message, NULL = use default
```

Applied as a migration block in `db.ts` `initDatabase()`, using the existing try/catch pattern for idempotent `ALTER TABLE` statements.

### UserRow Interface Update

```typescript
export interface UserRow {
  // ... existing fields ...
  suspended_at: string | null;
  suspended_reason: string | null;
}
```

### New DB Helper Functions

```typescript
// Suspend a user with optional custom message
suspendUser(id: string, reason?: string): void
// Sets suspended_at = now, suspended_reason = reason || null, updated_at = now

// Clear suspension
activateUser(id: string): void
// Sets suspended_at = NULL, suspended_reason = NULL, updated_at = now

// Check suspension status (convenience)
isUserSuspended(id: string): boolean
// Returns suspended_at IS NOT NULL

// Get the message to show a suspended user
getSuspensionMessage(id: string): string
// Returns suspended_reason if set, otherwise DEFAULT_SUSPENSION_MESSAGE
```

### Default Suspension Message

```
You've exceeded your free usage. Please contact engg@basethesis.com to be moved to paid usage.
```

Defined as a constant in `access-gate.ts`.

---

## Section 2: Suspension Gate — Entry Points

### Shared Helper: `gateway/src/access-gate.ts` (new file)

```typescript
import { UserRow } from './db.js';

export const DEFAULT_SUSPENSION_MESSAGE =
  "You've exceeded your free usage. Please contact engg@basethesis.com to be moved to paid usage.";

export function checkAccessGate(user: UserRow): { allowed: boolean; message: string } {
  if (!user.suspended_at) return { allowed: true, message: '' };
  const msg = user.suspended_reason || DEFAULT_SUSPENSION_MESSAGE;
  console.log(
    `[access-gate] BLOCKED ${user.id.slice(0, 8)} (${user.email}) — suspended since ${user.suspended_at}`
  );
  return { allowed: false, message: msg };
}
```

### Active Container Behavior

Suspension takes effect on the **next inbound message**. If a user has a container already running when they get suspended:

- The current container turn is allowed to complete (the cost is already incurred).
- Output from the running container is still delivered to the user normally.
- IPC `send_message` calls from the container still go through.
- The gate blocks the **next** message from spawning new work.
- No container kill is needed — the idle timer will clean it up naturally.

Race condition note: The user lookup and gate check happen synchronously in the same event loop tick (better-sqlite3 is synchronous), so the race window between lookup and gate is negligible.

### Check Points (4 locations)

Each check is 3-4 lines, placed **before** any container spawn or model hit:

#### 1. `bot.ts` — Telegram message handlers

Replaces existing `user.status === 'paused'` checks in: `message:text`, `message:photo`, `message:document`, `message:video_note`. **Adds new check** to `message:voice` (if ENABLE_VOICE) which currently lacks any pause/suspension guard. The old `paused` status checks are retired — `suspended_at` replaces them.

```typescript
// Before (each handler):
if (user.status === 'paused') {
  await ctx.reply('Your assistant is currently paused.');
  return;
}

// After (each handler):
const gate = checkAccessGate(user);
if (!gate.allowed) {
  await ctx.reply(gate.message);
  return;
}
```

#### 2. `index.ts` — Channel manager inbound callback (~line 342)

Add after user lookup, before approval/auto-reply/rate-limit checks:

```typescript
const gate = checkAccessGate(user);
if (!gate.allowed) {
  await routeOutbound(msg.channelType, msg.channelUserId, gate.message);
  return;
}
```

#### 3. `index.ts` — Legacy `setOnMessageCallback` (~line 427)

Add after user lookup, before approval/auto-reply/rate-limit checks:

```typescript
const gate = checkAccessGate(user);
if (!gate.allowed) {
  sendTelegramMessage(telegramUserId, gate.message).catch((err) =>
    console.error('[access-gate] Reply failed:', err)
  );
  return;
}
```

#### 4. `task-scheduler.ts` — Before dispatching to TaskExecutor

The gate check goes in the scheduler loop, **before** `executor.dispatch(task)`. This avoids the claim-then-skip problem (TaskExecutor's `dispatch()` calls `claimTask()` which changes DB state, and a bare skip after claiming would leave the task stuck in 'claimed' status).

Silent skip (no reply to user):

```typescript
// In the scheduler loop, after getDueScheduledTasks():
const user = getUserById(task.user_id);
if (user?.suspended_at) {
  console.log(`[access-gate] SKIPPED task ${task.id} for suspended user ${task.user_id.slice(0, 8)}`);
  // Advance next_run so the task doesn't re-trigger every poll cycle
  // but don't claim or execute it
  continue;
}
executor.dispatch(task);
```

---

## Section 3: Admin API Endpoints

### `PATCH /api/admin/users/:id/status`

Toggle user suspension. Protected by `adminAuth` middleware.

**Request:**

```json
// Suspend:
{ "action": "suspend", "reason": "Optional custom message for the user" }

// Activate:
{ "action": "activate" }
```

**Response:**

```json
{
  "success": true,
  "userId": "abc-123",
  "suspended": true,
  "suspendedAt": "2026-03-19T14:30:00.000Z",
  "suspendedReason": "Custom reason or null"
}
```

**Validation:**
- 404 if user not found
- 400 if action is not `suspend` or `activate`
- Idempotent: suspending an already-suspended user returns 200 with current state (no-op). Same for activating an already-active user. This simplifies retry logic and avoids dashboard double-click errors.

**Logging:**

```
[access-gate] SUSPENDED user abc12345 (user@email.com) by admin@basethesis.com (reason: "free tier exceeded")
[access-gate] ACTIVATED user abc12345 (user@email.com) by admin@basethesis.com
```

### `POST /api/admin/direct-message`

Send a message directly to a user's Telegram — no agent, no container, no model cost. Works for all users (active and suspended).

**Request:**

```json
{
  "userId": "abc-123",
  "message": "Hey, just checking in on your progress...",
  "adminEmail": "admin@basethesis.com"
}
```

**Response:**

```json
{ "sent": true, "messageIds": [12345, 12346] }
```

**Validation:**
- 400 if missing userId, message, or adminEmail
- 404 if user not found
- 400 if user has no telegram_user_id

**Logging:**

```
[admin-direct] Sent to abc12345 (user@email.com) by admin@basethesis.com (no agent)
```

### Guard on Existing `/api/admin/instruct`

When admin tries to use `quick` or `deep` mode on a suspended user, return 400:

```json
{ "error": "User is suspended. Use direct message mode instead.", "code": "USER_SUSPENDED" }
```

---

## Section 4: Dashboard UI Changes

### User List — Status Badge + Toggle

In `gateway/dashboard-v2.html`, the user list table gets two additions per row:

**Status badge:**
- Green pill: "Active" — when `suspendedAt` is null
- Red pill: "Suspended" — when `suspendedAt` is set

**Toggle button:**
- For active users: "Suspend" button (red outline)
- For suspended users: "Activate" button (green outline)

**Suspend confirmation modal:**
- Title: "Suspend [user email]?"
- Optional textarea: "Custom message (leave blank for default)"
- Preview of default message shown below textarea
- Buttons: "Suspend" (red) / "Cancel"

**Activate confirmation:**
- Simple confirm dialog: "Reactivate [user email]?"
- Buttons: "Activate" (green) / "Cancel"

Badge and button update immediately after successful API response. No page reload.

### Composer — Direct Message Mode

The existing admin instruction composer mode selector (`quick` / `deep`) gets a third option:

**"Direct" mode:**
- When selected, label changes from "Instruction" to "Message"
- Hint text: "Message will be sent directly to the user (no AI processing)"
- Submit hits `POST /api/admin/direct-message` instead of `POST /api/admin/instruct`
- No approval step — sent immediately, success toast shown
- Available for ALL users (active and suspended)

**Suspended user behavior:**
- When a suspended user is selected, mode auto-defaults to "Direct"
- Quick and deep options are disabled/hidden
- Subtle note shown: "User is suspended — only direct messages available"

### `/api/admin/users` Response Update

Add suspension fields to the existing user list endpoint response:

```json
{
  "id": "...",
  "email": "...",
  "status": "active",
  "suspendedAt": "2026-03-19T..." | null,
  "suspendedReason": "..." | null,
  "messenger": "telegram",
  "hasTelegram": true,
  "createdAt": "..."
}
```

---

## Section 5: Debuggability & Observability

### Log Prefix Convention

| Prefix | Meaning |
|--------|---------|
| `[access-gate]` | All suspension-related activity (blocks, state changes) |
| `[admin-direct]` | Direct messages from admin to user (no agent) |

### Complete Log Event Reference

| Event | Log line format | Source file |
|-------|----------------|-------------|
| User suspended | `[access-gate] SUSPENDED user <8char> (<email>) by <admin_email> (reason: "<reason>")` | `admin.ts` |
| User activated | `[access-gate] ACTIVATED user <8char> (<email>) by <admin_email>` | `admin.ts` |
| Message blocked | `[access-gate] BLOCKED <8char> (<email>) — suspended since <timestamp>` | `access-gate.ts` |
| Scheduled task skipped | `[access-gate] SKIPPED task <taskId> for suspended user <8char>` | `task-scheduler.ts` |
| Direct message sent | `[admin-direct] Sent to <8char> (<email>) by <admin_email> (no agent)` | `admin.ts` |
| Admin instruction blocked | `[access-gate] BLOCKED admin instruction for suspended user <8char> — use direct mode` | `admin.ts` |

### Grep Patterns for Debugging

```bash
# All suspension-related activity
grep "access-gate" gateway.log

# Only blocked messages (user tried to talk while suspended)
grep "access-gate.*BLOCKED" gateway.log

# Suspension state changes only
grep -E "access-gate.*(SUSPENDED|ACTIVATED)" gateway.log

# All direct messages from admin
grep "admin-direct" gateway.log

# Activity for a specific user (by 8-char ID prefix)
grep "abc12345" gateway.log | grep -E "access-gate|admin-direct"

# Skipped scheduled tasks
grep "access-gate.*SKIPPED" gateway.log
```

### No Trace DB Changes

Blocked messages never reach the container pipeline, so no traces are created. This is correct — traces track agent executions, and suspended users generate zero executions. The `gateway.log` grep patterns above are the audit trail.

---

## Section 6: Files Changed

| File | Change | Lines ~est |
|------|--------|-----------|
| **New:** `gateway/src/access-gate.ts` | `checkAccessGate()` helper, `DEFAULT_SUSPENSION_MESSAGE` constant | ~25 |
| `gateway/src/db.ts` | Migration (`suspended_at`, `suspended_reason`), `suspendUser()`, `activateUser()`, `isUserSuspended()`, `getSuspensionMessage()`, `UserRow` update | ~40 |
| `gateway/src/bot.ts` | Replace 4-5 `user.status === 'paused'` checks with `checkAccessGate()` | ~20 (net neutral) |
| `gateway/src/index.ts` | Gate check in channel manager callback + legacy callback (2 spots) | ~12 |
| `gateway/src/task-scheduler.ts` | Gate check before dispatching to TaskExecutor | ~8 |
| `gateway/src/admin.ts` | `PATCH /api/admin/users/:id/status`, `POST /api/admin/direct-message`, guard on `/api/admin/instruct`, update `GET /api/admin/users` to include `suspendedAt` and `suspendedReason` in response, filter out X bot user | ~70 |
| `gateway/dashboard-v2.html` | Status badge, toggle button, confirm modal, direct message mode in composer | ~120 |
| `CONTEXT.md` | Add access-gate debugging section | ~30 |

**Total: ~325 lines across 8 files, 1 new file.**

---

## Future Considerations (out of scope)

- **Payment-based controls:** `ENABLE_CREDIT_GATE` and `credit-gate.ts` already scaffolded. Will replace manual suspension with automated credit checks.
- **Synth proactive outreach:** Instead of static suspension message, Synth reaches out to suspended users for use-case discovery and price negotiation.
- **User self-service:** Dashboard or bot command for users to check their status and request reactivation.
- **Suspension analytics:** Track how many messages are blocked per user, when users were last active before suspension.
