# Admin Instruction Mode Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let account managers instruct Synth to execute tasks for users from the dashboard, review outputs, and approve delivery to Telegram.

**Architecture:** Extends the dashboard (port 4500) with auth + write endpoints that proxy to the gateway (port 4000). Gateway gets new admin instruction endpoints. The pipeline intercepts output for admin-triggered traces and holds them for review instead of sending to Telegram. Dashboard HTML gets a login page, inline composer, and execution/review UI.

**Tech Stack:** Node.js, better-sqlite3, bcrypt, vanilla JS (dashboard), Express (gateway)

**Spec:** `docs/superpowers/specs/2026-03-16-admin-instruction-mode-design.md`

---

## Chunk 1: Database Schema + Admin Seeding CLI

### Task 1: Add admin tables to gateway DB

**Files:**
- Modify: `gateway/src/db.ts:94` (after existing migrations)

- [ ] **Step 1: Add admin tables migration in `initDatabase()`**

Add after the existing timezone migration (line 133) in `db.ts`:

```typescript
  // Migration: Admin instruction mode (2026-03-16)
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL REFERENCES admin_users(id),
      created_at TEXT NOT NULL,
      last_active TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_instructions (
      id TEXT PRIMARY KEY,
      admin_email TEXT NOT NULL,
      user_id TEXT NOT NULL,
      instruction TEXT NOT NULL,
      mode TEXT DEFAULT 'quick',
      trace_id TEXT,
      status TEXT DEFAULT 'executing',
      result TEXT,
      edited_result TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT,
      resolved_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_admin_instructions_user ON admin_instructions(user_id);
    CREATE INDEX IF NOT EXISTS idx_admin_instructions_status ON admin_instructions(status);
  `);
```

- [ ] **Step 2: Add admin DB helper functions below `getAllUsers()` at end of `db.ts`**

```typescript
// ─── Admin Users & Sessions ───

export interface AdminUser {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
}

export interface AdminSession {
  token: string;
  admin_id: string;
  created_at: string;
  last_active: string;
}

export interface AdminInstruction {
  id: string;
  admin_email: string;
  user_id: string;
  instruction: string;
  mode: string;
  trace_id: string | null;
  status: string;
  result: string | null;
  edited_result: string | null;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
  resolved_at: string | null;
}

export function getAdminUserByEmail(email: string): AdminUser | undefined {
  return db.prepare('SELECT * FROM admin_users WHERE email = ?').get(email) as AdminUser | undefined;
}

export function createAdminUser(id: string, email: string, passwordHash: string): void {
  db.prepare(
    'INSERT INTO admin_users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run(id, email, passwordHash, new Date().toISOString());
}

export function createAdminSession(token: string, adminId: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO admin_sessions (token, admin_id, created_at, last_active) VALUES (?, ?, ?, ?)'
  ).run(token, adminId, now, now);
}

export function getAdminSession(token: string): (AdminSession & { admin_email: string }) | undefined {
  return db.prepare(
    `SELECT s.*, u.email as admin_email FROM admin_sessions s
     JOIN admin_users u ON s.admin_id = u.id
     WHERE s.token = ?`
  ).get(token) as (AdminSession & { admin_email: string }) | undefined;
}

export function touchAdminSession(token: string): void {
  db.prepare('UPDATE admin_sessions SET last_active = ? WHERE token = ?')
    .run(new Date().toISOString(), token);
}

export function deleteExpiredAdminSessions(): number {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const result = db.prepare('DELETE FROM admin_sessions WHERE last_active < ?').run(cutoff);
  return result.changes;
}

export function createAdminInstruction(instr: Omit<AdminInstruction, 'result' | 'edited_result' | 'error_message' | 'completed_at' | 'resolved_at'>): void {
  db.prepare(
    `INSERT INTO admin_instructions (id, admin_email, user_id, instruction, mode, trace_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(instr.id, instr.admin_email, instr.user_id, instr.instruction, instr.mode, instr.trace_id, instr.status, instr.created_at);
}

export function getAdminInstruction(id: string): AdminInstruction | undefined {
  return db.prepare('SELECT * FROM admin_instructions WHERE id = ?').get(id) as AdminInstruction | undefined;
}

export function getAdminInstructionByTraceId(traceId: string): AdminInstruction | undefined {
  return db.prepare('SELECT * FROM admin_instructions WHERE trace_id = ?').get(traceId) as AdminInstruction | undefined;
}

export function hasExecutingAdminInstruction(userId: string): boolean {
  const row = db.prepare(
    "SELECT 1 FROM admin_instructions WHERE user_id = ? AND status = 'executing' LIMIT 1"
  ).get(userId);
  return !!row;
}

export function updateAdminInstruction(id: string, updates: Partial<Pick<AdminInstruction, 'status' | 'result' | 'edited_result' | 'error_message' | 'completed_at' | 'resolved_at' | 'trace_id'>>): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(updates)) {
    sets.push(`${key} = ?`);
    values.push(value);
  }
  if (sets.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE admin_instructions SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function listAdminInstructions(filters: { userId?: string; status?: string; limit?: number }): AdminInstruction[] {
  let sql = 'SELECT * FROM admin_instructions WHERE 1=1';
  const params: unknown[] = [];
  if (filters.userId) { sql += ' AND user_id = ?'; params.push(filters.userId); }
  if (filters.status) { sql += ' AND status = ?'; params.push(filters.status); }
  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(filters.limit || 20);
  return db.prepare(sql).all(...params) as AdminInstruction[];
}
```

- [ ] **Step 3: Build to verify compilation**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add gateway/src/db.ts
git commit -m "feat(db): add admin_users, admin_sessions, admin_instructions tables and helpers"
```

### Task 2: Create admin seeding CLI script

**Files:**
- Create: `gateway/scripts/add-admin.js`

- [ ] **Step 1: Create the CLI script**

```javascript
#!/usr/bin/env node
/**
 * Seed an admin user for the dashboard.
 * Usage: node scripts/add-admin.js --email admin@example.com --password secret123
 */
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import crypto from 'crypto';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const Database = require('better-sqlite3');

// Parse args
const args = process.argv.slice(2);
const emailIdx = args.indexOf('--email');
const passIdx = args.indexOf('--password');

if (emailIdx === -1 || passIdx === -1 || !args[emailIdx + 1] || !args[passIdx + 1]) {
  console.error('Usage: node scripts/add-admin.js --email <email> --password <password>');
  process.exit(1);
}

const email = args[emailIdx + 1];
const password = args[passIdx + 1];

// bcrypt via native crypto (no dependency needed — use scrypt as bcrypt alternative)
// We'll use bcryptjs which is pure JS. Check if available, else fall back to scrypt.
let hash;
try {
  const bcrypt = require('bcryptjs');
  hash = bcrypt.hashSync(password, 12);
} catch {
  // Fallback: use Node's built-in scrypt
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  hash = `scrypt:${salt}:${derived}`;
}

const dbPath = path.join(__dirname, '..', 'data', 'gateway.db');
const db = new Database(dbPath);

// Ensure table exists
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`);

const id = crypto.randomUUID();
try {
  db.prepare(
    'INSERT INTO admin_users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run(id, email, hash, new Date().toISOString());
  console.log(`Admin user created: ${email}`);
} catch (err) {
  if (err.message?.includes('UNIQUE constraint')) {
    console.log(`Admin user ${email} already exists — updating password`);
    db.prepare('UPDATE admin_users SET password_hash = ? WHERE email = ?').run(hash, email);
    console.log('Password updated.');
  } else {
    throw err;
  }
}

db.close();
```

- [ ] **Step 2: Install bcryptjs dependency**

Run: `cd gateway && npm install bcryptjs`

- [ ] **Step 3: Test the script locally**

Run: `cd gateway && node scripts/add-admin.js --email test@example.com --password testpass`
Expected: `Admin user created: test@example.com`

- [ ] **Step 4: Commit**

```bash
git add gateway/scripts/add-admin.js gateway/package.json gateway/package-lock.json
git commit -m "feat: add admin user seeding CLI script"
```

---

## Chunk 2: Pipeline Changes (UserQueue + Output Interception)

### Task 3: Extend `sendMessage` with triggerType and externalTraceId params

**Files:**
- Modify: `gateway/src/user-queue.ts:145-175`

- [ ] **Step 1: Update `sendMessage` signature and trace creation logic**

Replace the `sendMessage` method (lines 145-175) with:

```typescript
  sendMessage(
    userId: string,
    text: string,
    channelType?: string,
    isScheduledTask?: boolean,
    triggerType?: string,
    externalTraceId?: string,
  ): void {
    const state = this.getUser(userId);
    if (channelType) state.channelType = channelType;

    // Create or use externally-provided trace
    if (externalTraceId) {
      state.traceId = externalTraceId;
    } else {
      const derivedTrigger = triggerType || (isScheduledTask ? 'scheduled_task' : 'user_message');
      const traceId = createTrace(userId, derivedTrigger, text);
      if (traceId) state.traceId = traceId;
    }

    if (state.active) {
      // Container is running — forward via IPC
      const containerSpanId = startSpan(state.traceId, null, 'gateway', 'container_forward');
      if (containerSpanId) state.containerSpanId = containerSpanId;

      const ipcText = isScheduledTask
        ? `[SCHEDULED TASK — EXECUTE NOW]\nYou are running as a scheduled background task. The scheduling is already handled — do NOT suggest scheduling tools, Make.com, cron, or any external automation. Your ONLY job is to execute the task below using your available tools, then report the result.\n\nIf you have nothing meaningful to report, wrap your entire response in <internal>...</internal> tags so it is NOT sent to the user. Only send a visible message if there is actionable information worth reporting.\n\nTASK TO EXECUTE:\n${text}`
        : text;
      this.writeIpcMessage(userId, ipcText);
      state.idleWaiting = false;
      this.resetIdleTimer(userId);
      return;
    }

    // No active container — spawn one
    this.spawnForUser(userId, text, isScheduledTask);
  }
```

- [ ] **Step 2: Add `getTraceId` public method**

Add after the `getChannelType` method (after line 182):

```typescript
  /**
   * Get the current trace ID for a user's active session.
   * Used by admin instruction interception to check trigger type.
   */
  getTraceId(userId: string): string | null {
    return this.getUser(userId).traceId;
  }
```

- [ ] **Step 3: Build to verify compilation**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add gateway/src/user-queue.ts
git commit -m "feat(user-queue): add triggerType, externalTraceId params to sendMessage + getTraceId"
```

### Task 4: Add output interception in handleStdout

**Files:**
- Modify: `gateway/src/user-queue.ts:280-345` (handleStdout method)
- Modify: `gateway/src/user-queue.ts:1` (imports)

- [ ] **Step 1: Add imports at top of user-queue.ts**

Add to the import block from `./db.js` (line 25 area):

```typescript
import {
  getAdminInstructionByTraceId,
  updateAdminInstruction,
} from './db.js';
import { getTraceDb } from './trace.js';
```

- [ ] **Step 2: Add admin instruction check helper method**

Add a private method to the `UserQueue` class (before `handleStdout`):

```typescript
  /**
   * Check if a trace is an admin instruction. Returns the instruction row if so.
   */
  private checkAdminInstruction(traceId: string | null): { isAdmin: boolean; instructionId?: string } {
    if (!traceId) return { isAdmin: false };
    const traceDb = getTraceDb();
    if (!traceDb) return { isAdmin: false };
    try {
      const trace = traceDb.prepare('SELECT trigger_type FROM traces WHERE trace_id = ?').get(traceId) as { trigger_type: string } | undefined;
      if (trace?.trigger_type === 'admin_instruction') {
        const instr = getAdminInstructionByTraceId(traceId);
        return { isAdmin: true, instructionId: instr?.id };
      }
    } catch { /* ignore */ }
    return { isAdmin: false };
  }
```

- [ ] **Step 3: Modify handleStdout to intercept admin instruction output**

In `handleStdout`, replace the block starting at line 310 (`if (output.result) {`) through line 337 (end of else block) with:

```typescript
        if (output.result) {
          // Check if this is an admin-triggered trace — hold output for review
          const adminCheck = this.checkAdminInstruction(state.traceId);
          if (adminCheck.isAdmin && adminCheck.instructionId) {
            console.log(`[admin-instruct] Holding output for review: ${adminCheck.instructionId}`);
            updateAdminInstruction(adminCheck.instructionId, {
              status: 'pending_review',
              result: output.result,
              completed_at: new Date().toISOString(),
            });
            // End trace but do NOT call onOutput (skip Telegram delivery)
            this.drainTraceIpcFiles(userId);
            endSpan(state.containerSpanId, 'success');
            endTrace(state.traceId, 'success', {
              finalOutput: output.result?.slice(0, 5000),
            });
            state.traceId = null;
            state.containerSpanId = null;
          } else {
            // Normal flow — send to user
            addTraceEvent(state.traceId, state.containerSpanId, 'output_delivered',
              'info', output.result?.slice(0, 500));
            this.onOutput(userId, output).catch((err) =>
              console.error('onOutput error:', err),
            );
            this.drainTraceIpcFiles(userId);
            endSpan(state.containerSpanId, 'success');
            endTrace(state.traceId, 'success', {
              finalOutput: output.result?.slice(0, 5000),
            });
            state.traceId = null;
            state.containerSpanId = null;
          }
        } else {
          // Null result = agent finished a query, now idle-waiting for IPC
          this.drainTraceIpcFiles(userId);
          endSpan(state.containerSpanId, 'success');
          endTrace(state.traceId, 'success');
          state.traceId = null;
          state.containerSpanId = null;
          state.idleWaiting = true;
          this.startIdleTimer(userId);
        }
```

- [ ] **Step 4: Handle error case in container close handler**

In the `close` handler (line 245-277), add admin instruction error handling **BEFORE** the `endTrace` call at line 251-252 (before `state.traceId` is nulled). Insert right after `if (state.traceId) {` (line 248):

```typescript
        // If admin instruction and container failed, mark as error
        if (code !== 0) {
          const adminCheck = this.checkAdminInstruction(state.traceId);
          if (adminCheck.isAdmin && adminCheck.instructionId) {
            updateAdminInstruction(adminCheck.instructionId, {
              status: 'error',
              error_message: `Container exited with code ${code}`,
              completed_at: new Date().toISOString(),
              resolved_at: new Date().toISOString(),
            });
          }
        }
```

Then the existing `endSpan` and `endTrace` calls follow as before.

- [ ] **Step 5: Build to verify compilation**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 6: Commit**

```bash
git add gateway/src/user-queue.ts
git commit -m "feat(user-queue): intercept admin instruction output, hold for review"
```

### Task 5: Add IPC message interception in index.ts

**Files:**
- Modify: `gateway/src/index.ts:222-263` (onIpcMessage callback)

- [ ] **Step 1: Add import for getTraceDb at top of index.ts**

Add to existing imports:

```typescript
import { getTraceDb } from './trace.js';
import { getAdminInstructionByTraceId } from './db.js';
```

- [ ] **Step 2: Add admin check at start of onIpcMessage callback**

In the `setIpcMessageCallback` at line 223, add an admin check right after the X bot check (line 226). Insert after `if (handleXBotIpcMessage(userId, text)) return;`:

```typescript
      // Admin instruction — silently drop IPC messages (only final output matters)
      const adminTraceId = userQueue.getTraceId(userId);
      if (adminTraceId) {
        const traceDb = getTraceDb();
        if (traceDb) {
          try {
            const trace = traceDb.prepare('SELECT trigger_type FROM traces WHERE trace_id = ?').get(adminTraceId) as { trigger_type: string } | undefined;
            if (trace?.trigger_type === 'admin_instruction') {
              console.log(`[admin-instruct] Dropping IPC message for admin trace ${adminTraceId.slice(0, 12)}`);
              return;
            }
          } catch { /* ignore */ }
        }
      }
```

- [ ] **Step 3: Build to verify compilation**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add gateway/src/index.ts
git commit -m "feat(index): intercept IPC messages for admin instruction traces"
```

---

## Chunk 3: Gateway Admin Endpoints

### Task 6: Add instruct, approve, and instruction query endpoints

**Files:**
- Modify: `gateway/src/admin.ts`

- [ ] **Step 1: Add imports at top of admin.ts**

Add to existing imports:

```typescript
import {
  getUserById,
  getAllUsers,
  createAdminInstruction,
  getAdminInstruction,
  getAdminInstructionByTraceId,
  hasExecutingAdminInstruction,
  updateAdminInstruction,
  listAdminInstructions,
} from './db.js';
import { createTrace, getTraceDb } from './trace.js';
import { sendTelegramMessage } from './bot.js';
import { stripInternalTags } from './index.js';
import crypto from 'crypto';
```

Remove the duplicate `getUserById` from the existing import line.

Note: `stripInternalTags` is defined in `index.ts`. If it's not exported, extract it to a utility module (e.g., `formatting.ts`) or inline the regex in the approve handler: `text.replace(/<internal>[\s\S]*?<\/internal>/gi, '').trim()`.

- [ ] **Step 2: Update `registerAdminRoutes` signature to accept userQueue**

Change the function signature to:

```typescript
export function registerAdminRoutes(
  app: Express,
  channelManager: ChannelManager | null,
  userQueue?: { sendMessage: (userId: string, text: string, channelType?: string, isScheduledTask?: boolean, triggerType?: string, externalTraceId?: string) => void },
): void {
```

**Also update the call site in `gateway/src/api.ts:357-358`.** `startApi` already receives `userQueue` as its first parameter. Change:

```typescript
registerAdminRoutes(app, activeChannelManager);
```
to:
```typescript
registerAdminRoutes(app, activeChannelManager, userQueue);
```

- [ ] **Step 3: Add POST /api/admin/instruct endpoint**

Add before the closing `}` of `registerAdminRoutes`:

```typescript
  // ─── Admin Instruction Endpoints ───

  app.post('/api/admin/instruct', adminAuth, (req, res) => {
    const { userId, instruction, adminEmail, mode } = req.body;
    if (!userId || !instruction || !adminEmail) {
      res.status(400).json({ error: 'Missing userId, instruction, or adminEmail' });
      return;
    }

    const user = getUserById(userId);
    if (!user) { res.status(404).json({ error: 'User not found' }); return; }

    if (hasExecutingAdminInstruction(userId)) {
      res.status(409).json({ error: 'An instruction is already executing for this user' });
      return;
    }

    const instructionId = crypto.randomUUID();
    const traceId = createTrace(userId, 'admin_instruction', instruction);
    if (!traceId) {
      res.status(500).json({ error: 'Failed to create trace (observability may be disabled)' });
      return;
    }

    createAdminInstruction({
      id: instructionId,
      admin_email: adminEmail,
      user_id: userId,
      instruction,
      mode: mode || 'quick',
      trace_id: traceId,
      status: 'executing',
      created_at: new Date().toISOString(),
    });

    if (userQueue) {
      userQueue.sendMessage(userId, instruction, 'telegram', false, 'admin_instruction', traceId);
    }

    res.json({ instructionId, traceId });
  });
```

- [ ] **Step 4: Add POST /api/admin/approve endpoint**

```typescript
  app.post('/api/admin/approve', adminAuth, async (req, res) => {
    const { instructionId, action, editedResult } = req.body;
    if (!instructionId || !action) {
      res.status(400).json({ error: 'Missing instructionId or action' });
      return;
    }

    const instr = getAdminInstruction(instructionId);
    if (!instr) { res.status(404).json({ error: 'Instruction not found' }); return; }
    if (instr.status !== 'pending_review') {
      res.status(400).json({ error: `Cannot ${action} instruction with status: ${instr.status}` });
      return;
    }

    const now = new Date().toISOString();

    if (action === 'approve') {
      const raw = editedResult || instr.result;
      if (!raw) {
        res.status(400).json({ error: 'No result to send' });
        return;
      }

      // Strip internal tags (same as normal output path in index.ts)
      const message = raw.replace(/<internal>[\s\S]*?<\/internal>/gi, '').trim();
      if (!message) {
        res.status(400).json({ error: 'Result contains only internal content' });
        return;
      }

      updateAdminInstruction(instructionId, {
        status: 'approved',
        edited_result: editedResult || null,
        resolved_at: now,
      });

      // Send to user's Telegram
      const user = getUserById(instr.user_id);
      if (user?.telegram_user_id) {
        try {
          await sendTelegramMessage(user.telegram_user_id, message);
          res.json({ sent: true });
        } catch (err) {
          res.status(500).json({ error: 'Failed to send Telegram message' });
        }
      } else {
        res.status(400).json({ error: 'User has no Telegram ID' });
      }
    } else if (action === 'reject') {
      updateAdminInstruction(instructionId, {
        status: 'rejected',
        resolved_at: now,
      });
      res.json({ rejected: true });
    } else {
      res.status(400).json({ error: 'Invalid action. Use "approve" or "reject"' });
    }
  });
```

- [ ] **Step 5: Add GET /api/admin/instruction/:id endpoint with progress**

```typescript
  app.get('/api/admin/instruction/:id', adminAuth, (req, res) => {
    const instr = getAdminInstruction(req.params.id);
    if (!instr) { res.status(404).json({ error: 'Instruction not found' }); return; }

    // Build progress from observability data
    let progress = null;
    if (instr.status === 'executing' && instr.trace_id) {
      const traceDb = getTraceDb();
      if (traceDb) {
        const trace = traceDb.prepare('SELECT * FROM traces WHERE trace_id = ?').get(instr.trace_id) as Record<string, unknown> | undefined;
        const spans = traceDb.prepare(
          "SELECT name, status, duration_ms FROM spans WHERE trace_id = ? AND span_type = 'tool_call' ORDER BY started_at"
        ).all(instr.trace_id) as Array<{ name: string; status: string; duration_ms: number | null }>;
        const events = traceDb.prepare(
          "SELECT message, timestamp FROM trace_events WHERE trace_id = ? AND level != 'debug' ORDER BY timestamp DESC LIMIT 10"
        ).all(instr.trace_id) as Array<{ message: string; timestamp: string }>;

        const startedAt = trace?.started_at as string | undefined;
        progress = {
          durationSoFar: startedAt ? Date.now() - new Date(startedAt).getTime() : 0,
          toolCalls: spans,
          events: events.reverse(),
        };
      }
    }

    res.json({
      id: instr.id,
      status: instr.status,
      instruction: instr.instruction,
      adminEmail: instr.admin_email,
      userId: instr.user_id,
      mode: instr.mode,
      result: instr.result,
      editedResult: instr.edited_result,
      errorMessage: instr.error_message,
      createdAt: instr.created_at,
      completedAt: instr.completed_at,
      resolvedAt: instr.resolved_at,
      progress,
    });
  });
```

- [ ] **Step 6: Add GET /api/admin/instructions list endpoint**

```typescript
  app.get('/api/admin/instructions', adminAuth, (req, res) => {
    const userId = req.query.userId as string | undefined;
    const status = req.query.status as string | undefined;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const instructions = listAdminInstructions({ userId, status, limit });
    res.json({ instructions });
  });
```

- [ ] **Step 7: Verify the call site in api.ts passes userQueue (already updated in Step 2)**

Confirm `gateway/src/api.ts:357-358` now reads:
```typescript
registerAdminRoutes(app, activeChannelManager, userQueue);
```

- [ ] **Step 8: Verify sendTelegramMessage is exported from telegram module**

Check that `sendTelegramMessage` is importable. If the import path is different (e.g., it's in `index.ts` or a different module), adjust the import in step 1.

- [ ] **Step 9: Build to verify compilation**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 10: Commit**

```bash
git add gateway/src/admin.ts gateway/src/api.ts
git commit -m "feat(admin): add instruct, approve, instruction query endpoints"
```

---

## Chunk 4: Dashboard Server Auth + Proxy

### Task 7: Add auth layer and proxy endpoints to dashboard-server.js

**Files:**
- Modify: `gateway/dashboard-server.js`

- [ ] **Step 1: Change gateway.db to read-write mode**

In `dashboard-server.js`, find (around line 26-27):
```javascript
gatewayDb = new Database(path.join(DATA_DIR, 'gateway.db'), { readonly: true, fileMustExist: true });
```
Change to:
```javascript
gatewayDb = new Database(path.join(DATA_DIR, 'gateway.db'), { fileMustExist: true });
```

- [ ] **Step 2: Add bcryptjs require and crypto import, session cleanup**

After the existing `const Database = require('better-sqlite3');` line, add:

```javascript
import crypto from 'crypto';
const bcrypt = require('bcryptjs');
```

After the DB connections are established, add session cleanup:

```javascript
// Clean up expired admin sessions on startup and hourly
function cleanExpiredSessions() {
  try {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    gatewayDb.prepare('DELETE FROM admin_sessions WHERE last_active < ?').run(cutoff);
  } catch { /* table may not exist yet */ }
}
cleanExpiredSessions();
setInterval(cleanExpiredSessions, 60 * 60 * 1000);
```

- [ ] **Step 3: Add auth helper functions**

Before the HTTP server creation, add:

```javascript
const GATEWAY_URL = `http://localhost:${process.env.GATEWAY_PORT || 4000}`;
const ADMIN_API_TOKEN = process.env.ADMIN_API_TOKEN || '';

function getSessionFromCookie(req) {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/session=([^;]+)/);
  return match ? match[1] : null;
}

function validateSession(token) {
  if (!token) return null;
  try {
    const session = gatewayDb.prepare(
      `SELECT s.*, u.email as admin_email FROM admin_sessions s
       JOIN admin_users u ON s.admin_id = u.id WHERE s.token = ?`
    ).get(token);
    if (!session) return null;
    // Check expiry (7 days)
    const lastActive = new Date(session.last_active).getTime();
    if (Date.now() - lastActive > 7 * 24 * 60 * 60 * 1000) return null;
    // Touch session
    gatewayDb.prepare('UPDATE admin_sessions SET last_active = ? WHERE token = ?')
      .run(new Date().toISOString(), token);
    return session;
  } catch { return null; }
}

function requireAuth(req, res) {
  const token = getSessionFromCookie(req);
  const session = validateSession(token);
  if (!session) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return null;
  }
  return session;
}

async function proxyToGateway(method, path, body) {
  const opts = {
    method,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${ADMIN_API_TOKEN}`,
    },
  };
  if (body) opts.body = JSON.stringify(body);
  const resp = await fetch(`${GATEWAY_URL}${path}`, opts);
  return { status: resp.status, data: await resp.json() };
}
```

- [ ] **Step 4: Add auth routes to the HTTP server handler**

In the `http.createServer` callback, add BEFORE the API routes:

```javascript
  // ─── Auth Routes ───
  if (pathname === '/auth/login' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { email, password } = JSON.parse(body);
        if (!email || !password) {
          json(res, { error: 'Missing email or password' }, 400);
          return;
        }
        const user = gatewayDb.prepare('SELECT * FROM admin_users WHERE email = ?').get(email);
        if (!user) {
          json(res, { error: 'Invalid credentials' }, 401);
          return;
        }
        // Support both bcrypt and scrypt hashes
        let valid = false;
        if (user.password_hash.startsWith('scrypt:')) {
          const [, salt, hash] = user.password_hash.split(':');
          const derived = crypto.scryptSync(password, salt, 64).toString('hex');
          valid = derived === hash;
        } else {
          valid = bcrypt.compareSync(password, user.password_hash);
        }
        if (!valid) {
          json(res, { error: 'Invalid credentials' }, 401);
          return;
        }
        const token = crypto.randomBytes(32).toString('hex');
        const now = new Date().toISOString();
        gatewayDb.prepare(
          'INSERT INTO admin_sessions (token, admin_id, created_at, last_active) VALUES (?, ?, ?, ?)'
        ).run(token, user.id, now, now);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`,
        });
        res.end(JSON.stringify({ ok: true, email: user.email }));
      } catch (e) {
        json(res, { error: e.message }, 500);
      }
    });
    return;
  }

  if (pathname === '/auth/session' && req.method === 'GET') {
    const token = getSessionFromCookie(req);
    const session = validateSession(token);
    if (session) {
      json(res, { authenticated: true, email: session.admin_email });
    } else {
      json(res, { authenticated: false }, 401);
    }
    return;
  }

  if (pathname === '/auth/logout' && req.method === 'POST') {
    const token = getSessionFromCookie(req);
    if (token) {
      try { gatewayDb.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token); } catch {}
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
    });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
```

- [ ] **Step 5: Add proxy routes for admin instruction endpoints**

Add after auth routes, before existing API routes:

```javascript
  // ─── Admin Instruction Proxy Routes (auth required) ───
  if (pathname === '/api/instruct' && req.method === 'POST') {
    const session = requireAuth(req, res);
    if (!session) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        payload.adminEmail = session.admin_email;
        const result = await proxyToGateway('POST', '/api/admin/instruct', payload);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    });
    return;
  }

  if (pathname === '/api/approve' && req.method === 'POST') {
    const session = requireAuth(req, res);
    if (!session) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const result = await proxyToGateway('POST', '/api/admin/approve', payload);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    });
    return;
  }

  const instrMatch = pathname.match(/^\/api\/instruction\/(.+)$/);
  if (instrMatch && req.method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    try {
      const result = await proxyToGateway('GET', `/api/admin/instruction/${encodeURIComponent(instrMatch[1])}`);
      json(res, result.data, result.status);
    } catch (e) { json(res, { error: e.message }, 500); }
    return;
  }

  if (pathname === '/api/instructions' && req.method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    try {
      const qs = req.url.split('?')[1] || '';
      const result = await proxyToGateway('GET', `/api/admin/instructions?${qs}`);
      json(res, result.data, result.status);
    } catch (e) { json(res, { error: e.message }, 500); }
    return;
  }
```

- [ ] **Step 6: Commit**

```bash
git add gateway/dashboard-server.js
git commit -m "feat(dashboard): add auth layer, session management, gateway proxy endpoints"
```

---

## Chunk 5: Dashboard UI — Login + Composer + Review

### Task 8: Add login page and auth state to dashboard HTML

**Files:**
- Modify: `gateway/dashboard-v2.html`

- [ ] **Step 1: Add login page, composer, and review styles**

The dashboard-v2.html already defines all needed CSS variables (`--amber`, `--amber-dim`, `--green`, `--green-dim`, `--red`, `--red-dim`, `--purple`, `--purple-dim`, `--blue`, etc.) in the `:root` block. Add the following to the `<style>` section, before the closing `</style>`:

```css
  /* ── Login Page ── */
  #login-page {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100vh;
    background: var(--bg-void);
  }
  .login-card {
    width: 360px;
    background: var(--bg-base);
    border: 1px solid var(--border-default);
    border-radius: var(--r-xl);
    padding: 40px 32px;
    box-shadow: var(--shadow-lg);
  }
  .login-card h1 {
    font-family: var(--font-display);
    font-size: 28px;
    color: var(--text-primary);
    margin-bottom: 4px;
  }
  .login-card .subtitle {
    font-size: 13px;
    color: var(--text-muted);
    margin-bottom: 28px;
  }
  .login-field {
    margin-bottom: 16px;
  }
  .login-field label {
    display: block;
    font-family: var(--font-mono);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-muted);
    margin-bottom: 6px;
  }
  .login-field input {
    width: 100%;
    background: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--r-md);
    padding: 10px 14px;
    color: var(--text-primary);
    font-family: var(--font-body);
    font-size: 14px;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  .login-field input:focus { border-color: var(--blue); box-shadow: var(--shadow-glow-blue); }
  .login-btn {
    width: 100%;
    padding: 11px;
    background: var(--blue);
    color: #fff;
    border: none;
    border-radius: var(--r-md);
    font-family: var(--font-body);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    margin-top: 8px;
    transition: opacity 0.15s;
  }
  .login-btn:hover { opacity: 0.9; }
  .login-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .login-error {
    color: var(--red);
    font-size: 12px;
    margin-top: 10px;
    display: none;
  }

  /* ── Composer ── */
  #composer {
    background: var(--bg-base);
    border-top: 1px solid var(--border-default);
    padding: 12px 20px;
    flex-shrink: 0;
    display: none;
  }
  .composer-idle {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .composer-idle input {
    flex: 1;
    background: var(--bg-surface);
    border: 1px solid var(--amber-dim);
    border-left: 3px solid var(--amber);
    border-radius: var(--r-md);
    padding: 10px 14px;
    color: var(--text-primary);
    font-family: var(--font-body);
    font-size: 13px;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  .composer-idle input:focus { border-color: var(--amber); box-shadow: 0 0 12px rgba(239,184,61,0.15); }
  .composer-idle input::placeholder { color: var(--text-muted); }
  .mode-toggle {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-tertiary);
    padding: 6px 10px;
    border: 1px solid var(--border-default);
    border-radius: var(--r-sm);
    background: var(--bg-elevated);
    cursor: pointer;
    text-transform: uppercase;
    letter-spacing: 0.3px;
    white-space: nowrap;
    transition: all 0.15s;
  }
  .mode-toggle:hover { background: var(--bg-overlay); color: var(--text-secondary); }
  .mode-toggle.deep { color: var(--purple); border-color: var(--purple-dim); }
  .submit-btn {
    width: 36px; height: 36px;
    border-radius: var(--r-md);
    background: var(--amber);
    color: var(--bg-void);
    border: none;
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: opacity 0.15s;
    flex-shrink: 0;
  }
  .submit-btn:hover { opacity: 0.85; }
  .submit-btn:disabled { opacity: 0.4; cursor: not-allowed; }

  /* Executing state */
  .composer-executing {
    display: none;
  }
  .exec-instruction {
    background: var(--amber-dim);
    border-left: 3px solid var(--amber);
    border-radius: var(--r-md);
    padding: 8px 12px;
    margin-bottom: 10px;
    font-size: 12px;
  }
  .exec-instruction .exec-label {
    font-family: var(--font-mono);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--amber);
    margin-bottom: 4px;
  }
  .exec-instruction .exec-text { color: var(--text-primary); }
  .exec-progress {
    background: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--r-md);
    padding: 10px 14px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-tertiary);
  }
  .exec-spinner {
    display: inline-block;
    animation: spin 1s linear infinite;
    margin-right: 6px;
  }
  @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  .exec-events { margin-top: 6px; max-height: 80px; overflow-y: auto; }
  .exec-event { padding: 2px 0; color: var(--text-secondary); font-size: 11px; }
  .exec-elapsed { color: var(--text-muted); margin-top: 4px; font-size: 10px; }

  /* Review state */
  .composer-review { display: none; }
  .review-draft {
    background: var(--bg-surface);
    border: 1px solid var(--green-dim);
    border-left: 3px solid var(--green);
    border-radius: var(--r-md);
    padding: 10px 14px;
    margin-bottom: 10px;
  }
  .review-draft .draft-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-tertiary);
  }
  .review-draft .draft-header .draft-label {
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--green);
    font-weight: 600;
  }
  .review-draft textarea {
    width: 100%;
    min-height: 80px;
    max-height: 300px;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: var(--r-sm);
    padding: 8px 10px;
    color: var(--text-primary);
    font-family: var(--font-body);
    font-size: 13px;
    line-height: 1.5;
    resize: vertical;
    outline: none;
  }
  .review-draft textarea:focus { border-color: var(--blue); }
  .review-draft textarea:read-only { background: var(--bg-surface); cursor: default; }
  .review-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .review-btn {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 500;
    padding: 7px 16px;
    border-radius: var(--r-md);
    border: none;
    cursor: pointer;
    transition: opacity 0.15s;
    letter-spacing: 0.3px;
  }
  .review-btn:hover { opacity: 0.85; }
  .btn-edit { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border-default); }
  .btn-discard { background: var(--red-dim); color: var(--red); }
  .btn-send { background: var(--green); color: var(--bg-void); font-weight: 600; }

  /* Error state */
  .composer-error { display: none; }
  .error-box {
    background: var(--red-dim);
    border-left: 3px solid var(--red);
    border-radius: var(--r-md);
    padding: 10px 14px;
    margin-bottom: 10px;
  }
  .error-box .error-label {
    font-family: var(--font-mono);
    font-size: 9px;
    text-transform: uppercase;
    color: var(--red);
    margin-bottom: 4px;
  }
  .error-box .error-msg { color: var(--text-primary); font-size: 12px; font-family: var(--font-mono); }
  .btn-retry { background: var(--bg-elevated); color: var(--text-secondary); border: 1px solid var(--border-default); }

  /* Admin bubble marker */
  .admin-marker {
    color: var(--amber);
    font-size: 10px;
    margin-left: 4px;
    opacity: 0.7;
  }
```

- [ ] **Step 2: Add login page HTML and composer to body**

Replace the `<body>` contents. The login page is a sibling of the `#app` div, shown/hidden based on auth state. The composer goes inside the `#panel` div and is rendered dynamically. This is a large change — the full HTML should be written to the file as a replacement of `dashboard-v2.html`.

Due to the size of this UI change (login page + composer + review states + polling logic), this is best implemented as a full rewrite of `dashboard-v2.html` using the `frontend-design` skill for the composer and review UI to maintain design quality.

- [ ] **Step 3: Add JavaScript for auth flow, composer, execution polling, and review**

The JavaScript section needs:
- `checkAuth()` — call `/auth/session` on load, show login or dashboard
- `login()` — POST to `/auth/login`, set state, reload
- `submitInstruction()` — POST to `/api/instruct`, start polling
- `pollInstruction(id)` — GET `/api/instruction/:id` every 2s, update progress UI
- `approveInstruction(id, editedResult)` — POST to `/api/approve` with action=approve
- `rejectInstruction(id)` — POST to `/api/approve` with action=reject
- Composer state machine: idle → executing → review/error → idle

- [ ] **Step 4: Test login flow manually**

1. Seed an admin: `node scripts/add-admin.js --email test@example.com --password test123`
2. Open dashboard in browser
3. Verify login page appears
4. Enter credentials → verify dashboard loads
5. Refresh page → verify session persists

- [ ] **Step 5: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(dashboard): add login page, inline composer, execution/review UI"
```

---

## Chunk 6: Integration Testing + Deploy

### Task 9: End-to-end integration test

**Files:**
- No new files — manual testing on EC2

- [ ] **Step 1: Build gateway**

Run: `cd gateway && npx tsc`
Expected: No errors

- [ ] **Step 2: Seed admin user on EC2**

Via SSM:
```bash
cd /home/ec2-user/nanoclaw/gateway && node scripts/add-admin.js --email sarthak@basethesis.com --password <chosen-password>
```

- [ ] **Step 3: Deploy to EC2**

```bash
git push origin main
# SSM: git pull, restart both services
```

- [ ] **Step 4: Test the full flow**

1. Open dashboard → login page appears
2. Login with seeded credentials
3. Select a user with Telegram linked
4. Type instruction in composer: "What's the weather today?"
5. Observe progress ticker while executing
6. Review the draft output
7. Click "Send" → verify message appears on user's Telegram
8. Verify the chat log shows the message with ⚡ admin marker

- [ ] **Step 5: Test error cases**

1. Try sending instruction for same user twice (409 expected)
2. Try approving already-approved instruction (400 expected)
3. Try login with wrong password (401 expected)
4. Verify session expires after logout

- [ ] **Step 6: Final commit with any fixes**

```bash
git add -A
git commit -m "fix: integration test fixes for admin instruction mode"
```

### Task 10: Create PR, merge, deploy

- [ ] **Step 1: Create PR**

```bash
gh pr create --title "Admin instruction mode" --body "..."
```

- [ ] **Step 2: Merge and deploy**

```bash
gh pr merge <number> --merge
# Deploy via SSM
```
