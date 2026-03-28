# Access Gate Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add admin-controlled user suspension that blocks all agent interactions at zero model cost, with a dashboard toggle and direct message mode.

**Architecture:** Gate checks at 4 entry points (bot.ts, index.ts x2, task-scheduler.ts) using a shared `checkAccessGate()` helper. Two new admin API endpoints. Dashboard UI gets status badges, toggle buttons, and a "direct" composer mode.

**Tech Stack:** TypeScript, better-sqlite3, Express, Grammy (Telegram), vanilla JS dashboard

**Spec:** `docs/superpowers/specs/2026-03-19-access-gate-design.md`

---

## File Structure

| File | Responsibility |
|------|---------------|
| **New:** `gateway/src/access-gate.ts` | `checkAccessGate()` helper, `DEFAULT_SUSPENSION_MESSAGE` constant |
| `gateway/src/db.ts` | Schema migration, `suspendUser()`, `activateUser()`, `UserRow` update |
| `gateway/src/bot.ts` | Replace `paused` checks with `checkAccessGate()`, add voice handler check |
| `gateway/src/index.ts` | Gate checks in channel manager callback + legacy Telegram callback |
| `gateway/src/task-scheduler.ts` | Gate check before `executor.dispatch()` |
| `gateway/src/admin.ts` | `PATCH /api/admin/users/:id/status`, `POST /api/admin/direct-message`, guard on instruct, update users list response |
| `gateway/dashboard-server.js` | Update `getUsers()` SQL to include suspension columns, filter X bot, add proxy routes for suspend/activate and direct-message |
| `gateway/dashboard-v2.html` | Status badge, toggle button, confirm modal, direct message mode |

---

## Chunk 1: Database + Access Gate Helper

### Task 1: Schema migration and DB helpers

**Files:**
- Modify: `gateway/src/db.ts:180-193` (UserRow interface)
- Modify: `gateway/src/db.ts:96-133` (migration block)

- [ ] **Step 1: Add migration columns to `initDatabase()`**

In `gateway/src/db.ts`, add after the existing timezone migration block (around line 133):

```typescript
// Migration: User suspension (2026-03-19)
try {
  db.exec(`ALTER TABLE users ADD COLUMN suspended_at TEXT`);
} catch { /* column exists */ }
try {
  db.exec(`ALTER TABLE users ADD COLUMN suspended_reason TEXT`);
} catch { /* column exists */ }
```

- [ ] **Step 2: Update `UserRow` interface**

In `gateway/src/db.ts`, add to the `UserRow` interface (after `timezone: string`):

```typescript
suspended_at: string | null;
suspended_reason: string | null;
```

- [ ] **Step 3: Add `suspendUser()` helper**

In `gateway/src/db.ts`, add after the `updateUserTimezone` function:

```typescript
export function suspendUser(id: string, reason?: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET suspended_at = ?, suspended_reason = ?, updated_at = ? WHERE id = ?'
  ).run(now, reason || null, now, id);
}
```

- [ ] **Step 4: Add `activateUser()` helper**

```typescript
export function activateUser(id: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET suspended_at = NULL, suspended_reason = NULL, updated_at = ? WHERE id = ?'
  ).run(now, id);
}
```

- [ ] **Step 5: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 6: Commit**

```bash
git add gateway/src/db.ts
git commit -m "feat(access-gate): add suspended_at/suspended_reason migration and DB helpers"
```

### Task 2: Create access-gate.ts helper

**Files:**
- Create: `gateway/src/access-gate.ts`

- [ ] **Step 1: Create the file**

Create `gateway/src/access-gate.ts`:

```typescript
import type { UserRow } from './db.js';

export const DEFAULT_SUSPENSION_MESSAGE =
  "You've exceeded your free usage. Please contact engg@basethesis.com to be moved to paid usage.";

/**
 * Check whether a user is allowed to interact with Synth.
 * Returns { allowed: false, message } if the user is suspended.
 *
 * Used at every message entry point (bot.ts, index.ts, task-scheduler.ts)
 * to block interactions before any container spawn or model hit.
 *
 * Grep: [access-gate] for all suspension-related log lines.
 */
export function checkAccessGate(user: UserRow): { allowed: boolean; message: string } {
  if (!user.suspended_at) return { allowed: true, message: '' };
  const msg = user.suspended_reason || DEFAULT_SUSPENSION_MESSAGE;
  console.log(
    `[access-gate] BLOCKED ${user.id.slice(0, 8)} (${user.email}) — suspended since ${user.suspended_at}`
  );
  return { allowed: false, message: msg };
}
```

- [ ] **Step 2: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 3: Commit**

```bash
git add gateway/src/access-gate.ts
git commit -m "feat(access-gate): create checkAccessGate helper"
```

---

## Chunk 2: Wire Gate Checks at Entry Points

### Task 3: Replace paused checks in bot.ts

**Files:**
- Modify: `gateway/src/bot.ts:1-7` (imports)
- Modify: `gateway/src/bot.ts:206-209` (message:text handler)
- Modify: `gateway/src/bot.ts:293-296` (message:photo handler)
- Modify: `gateway/src/bot.ts:380-383` (message:document handler)
- Modify: `gateway/src/bot.ts:495-498` (message:video_note handler)
- Modify: `gateway/src/bot.ts:221-283` (message:voice handler — add new check)

- [ ] **Step 1: Add import**

At the top of `gateway/src/bot.ts`, add:

```typescript
import { checkAccessGate } from './access-gate.js';
```

- [ ] **Step 2: Replace `message:text` paused check (line ~206)**

Replace:
```typescript
if (user.status === 'paused') {
  await ctx.reply('Your assistant is currently paused.');
  return;
}
```

With:
```typescript
const gate = checkAccessGate(user);
if (!gate.allowed) {
  await ctx.reply(gate.message);
  return;
}
```

- [ ] **Step 3: Replace `message:photo` paused check (line ~293)**

Same replacement pattern — find `user.status === 'paused'` and replace with `checkAccessGate`.

- [ ] **Step 4: Replace `message:document` paused check (line ~380)**

Same replacement pattern.

- [ ] **Step 5: Replace `message:video_note` paused check (line ~495)**

Same replacement pattern.

- [ ] **Step 6: Add NEW check to `message:voice` handler (line ~226)**

The voice handler currently has no pause check. Add after `if (!user) return;` (around line 226):

```typescript
const gate = checkAccessGate(user);
if (!gate.allowed) {
  await ctx.reply(gate.message);
  return;
}
```

- [ ] **Step 7: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 8: Commit**

```bash
git add gateway/src/bot.ts
git commit -m "feat(access-gate): replace paused checks with checkAccessGate in bot.ts"
```

### Task 4: Add gate checks in index.ts

**Files:**
- Modify: `gateway/src/index.ts` (import + 2 check points)

- [ ] **Step 1: Add import**

At the top of `gateway/src/index.ts`, add:

```typescript
import { checkAccessGate } from './access-gate.js';
```

- [ ] **Step 2: Add gate in channel manager inbound callback**

In `gateway/src/index.ts`, inside the `channelManager.setInboundCallback` (around line 342), add after the user lookup (after the `if (!user)` check, before the approval response check):

```typescript
// Access gate — block suspended users before any processing
const gate = checkAccessGate(user);
if (!gate.allowed) {
  await routeOutbound(msg.channelType, msg.channelUserId, gate.message);
  return;
}
```

- [ ] **Step 3: Add gate in legacy `setOnMessageCallback`**

In `gateway/src/index.ts`, inside the `setOnMessageCallback` (around line 427), add after `if (!user) return;` and before the approval response check:

```typescript
// Access gate — block suspended users before any processing
const gate = checkAccessGate(user);
if (!gate.allowed) {
  sendTelegramMessage(telegramUserId, gate.message).catch((err) =>
    console.error('[access-gate] Reply failed:', err)
  );
  return;
}
```

- [ ] **Step 4: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 5: Commit**

```bash
git add gateway/src/index.ts
git commit -m "feat(access-gate): add gate checks in channel manager and legacy callbacks"
```

### Task 5: Add gate check in task-scheduler.ts

**Files:**
- Modify: `gateway/src/task-scheduler.ts:302-328` (scheduler loop)

- [ ] **Step 1: Add import**

At the top of `gateway/src/task-scheduler.ts`, the `getUserById` import already exists (line 14). No new import needed — just use `getUserById` which is already imported.

- [ ] **Step 2: Add gate check in scheduler loop**

In `gateway/src/task-scheduler.ts`, inside the `loop` function, in the `for (const task of dueTasks)` loop (around line 315), add before `executor.dispatch(current)`:

```typescript
// Access gate — skip tasks for suspended users (zero model cost)
const taskUser = getUserById(current.user_id);
if (taskUser?.suspended_at) {
  console.log(`[access-gate] SKIPPED task ${current.id.slice(0, 8)} for suspended user ${current.user_id.slice(0, 8)}`);
  continue;
}
```

The full loop should now look like:

```typescript
for (const task of dueTasks) {
  const current = getScheduledTaskById(task.id);
  if (!current || current.status !== 'active') continue;

  // Access gate — skip tasks for suspended users (zero model cost)
  const taskUser = getUserById(current.user_id);
  if (taskUser?.suspended_at) {
    console.log(`[access-gate] SKIPPED task ${current.id.slice(0, 8)} for suspended user ${current.user_id.slice(0, 8)}`);
    continue;
  }

  executor.dispatch(current);
}
```

- [ ] **Step 3: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add gateway/src/task-scheduler.ts
git commit -m "feat(access-gate): skip scheduled tasks for suspended users"
```

---

## Chunk 3: Admin API Endpoints

### Task 6: Add PATCH /api/admin/users/:id/status endpoint

**Files:**
- Modify: `gateway/src/admin.ts` (imports + new endpoint)

- [ ] **Step 1: Add imports**

In `gateway/src/admin.ts`, update the db import to include `suspendUser` and `activateUser`:

```typescript
import {
  getAllUsers,
  getUserById,
  suspendUser,
  activateUser,
  createAdminInstruction,
  getAdminInstruction,
  hasExecutingAdminInstruction,
  updateAdminInstruction,
  listAdminInstructions,
} from './db.js';
```

- [ ] **Step 2: Add the PATCH endpoint**

In `gateway/src/admin.ts`, inside `registerAdminRoutes()`, add after the `app.get('/api/admin/dashboard', ...)` block (around line 101):

```typescript
app.patch('/api/admin/users/:id/status', adminAuth, (req, res) => {
  const { action, reason } = req.body;
  const adminEmail = req.body.adminEmail || 'unknown';

  if (!action || !['suspend', 'activate'].includes(action)) {
    res.status(400).json({ error: 'Invalid action. Use "suspend" or "activate"' });
    return;
  }

  const user = getUserById(req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  if (action === 'suspend') {
    if (!user.suspended_at) {
      suspendUser(user.id, reason);
      console.log(`[access-gate] SUSPENDED user ${user.id.slice(0, 8)} (${user.email}) by ${adminEmail}${reason ? ` (reason: "${reason}")` : ''}`);
    }
    const updated = getUserById(user.id);
    res.json({
      success: true,
      userId: user.id,
      suspended: true,
      suspendedAt: updated?.suspended_at,
      suspendedReason: updated?.suspended_reason,
    });
  } else {
    if (user.suspended_at) {
      activateUser(user.id);
      console.log(`[access-gate] ACTIVATED user ${user.id.slice(0, 8)} (${user.email}) by ${adminEmail}`);
    }
    res.json({
      success: true,
      userId: user.id,
      suspended: false,
      suspendedAt: null,
      suspendedReason: null,
    });
  }
});
```

- [ ] **Step 3: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 4: Commit**

```bash
git add gateway/src/admin.ts
git commit -m "feat(access-gate): add PATCH /api/admin/users/:id/status endpoint"
```

### Task 7: Add POST /api/admin/direct-message endpoint

**Files:**
- Modify: `gateway/src/admin.ts`

- [ ] **Step 1: Add the direct-message endpoint**

In `gateway/src/admin.ts`, add after the PATCH endpoint from Task 6:

```typescript
app.post('/api/admin/direct-message', adminAuth, async (req, res) => {
  const { userId, message, adminEmail } = req.body;
  if (!userId || !message || !adminEmail) {
    res.status(400).json({ error: 'Missing userId, message, or adminEmail' });
    return;
  }

  const user = getUserById(userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  if (!user.telegram_user_id) {
    res.status(400).json({ error: 'User has no Telegram ID' });
    return;
  }

  try {
    const messageIds = await sendTelegramMessageWithIds(user.telegram_user_id, message);
    console.log(`[admin-direct] Sent to ${user.id.slice(0, 8)} (${user.email}) by ${adminEmail} (no agent)`);
    res.json({ sent: true, messageIds });
  } catch (err) {
    console.error(`[admin-direct] Failed to send to ${user.id.slice(0, 8)}:`, err);
    res.status(500).json({ error: 'Failed to send Telegram message' });
  }
});
```

- [ ] **Step 2: Add suspension guard to existing `/api/admin/instruct`**

In `gateway/src/admin.ts`, inside the `POST /api/admin/instruct` handler, add after the user lookup (after `if (!user)` check, around line 290):

```typescript
if (user.suspended_at) {
  console.log(`[access-gate] BLOCKED admin instruction for suspended user ${user.id.slice(0, 8)} — use direct mode`);
  res.status(400).json({ error: 'User is suspended. Use direct message mode instead.', code: 'USER_SUSPENDED' });
  return;
}
```

- [ ] **Step 3: Update `/api/admin/users` response to include suspension fields and filter X bot**

In `gateway/src/admin.ts`, update the `GET /api/admin/users` handler (around line 46). Import `X_BOT_USER_ID` at the top:

```typescript
import { X_BOT_USER_ID } from './config.js';
```

Then update the handler:

```typescript
app.get('/api/admin/users', adminAuth, (_req, res) => {
  const users = getAllUsers().filter(u => u.id !== X_BOT_USER_ID);
  res.json({
    users: users.map((u) => ({
      id: u.id,
      email: u.email,
      status: u.status,
      messenger: u.messenger,
      hasTelegram: !!u.telegram_user_id,
      createdAt: u.created_at,
      suspendedAt: u.suspended_at,
      suspendedReason: u.suspended_reason,
    })),
  });
});
```

- [ ] **Step 4: Verify build compiles**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 5: Commit**

```bash
git add gateway/src/admin.ts
git commit -m "feat(access-gate): add direct-message endpoint, instruct guard, users response update"
```

---

## Chunk 4: Dashboard Server Proxy Routes

**CRITICAL:** The dashboard is served by `gateway/dashboard-server.js` (port 4500), a separate process from the gateway (port 4000). The dashboard does NOT talk to `admin.ts` routes directly — it goes through proxy routes in `dashboard-server.js`. Without this chunk, the dashboard suspend/activate toggle and direct message mode will 404.

### Task 8: Update dashboard-server.js

**Files:**
- Modify: `gateway/dashboard-server.js:73-147` (getUsers function)
- Modify: `gateway/dashboard-server.js:469-555` (proxy routes section)

- [ ] **Step 1: Update `getUsers()` SQL to include suspension columns and filter X bot**

In `gateway/dashboard-server.js`, update the SQL query in `getUsers()` (around line 74):

Replace:
```javascript
const users = gatewayDb.prepare(`
  SELECT id, email, telegram_user_id, status, created_at, updated_at
  FROM users ORDER BY created_at DESC
`).all();
```

With:
```javascript
const users = gatewayDb.prepare(`
  SELECT id, email, telegram_user_id, status, created_at, updated_at, suspended_at, suspended_reason
  FROM users WHERE id != 'synthagi-x-bot' ORDER BY created_at DESC
`).all();
```

- [ ] **Step 2: Add `suspendedAt` and `suspendedReason` to response mapping**

In the same `getUsers()` function, in the `result` mapping (around line 130), the `...u` spread already includes all SQL columns. But the dashboard expects camelCase keys. Add explicit mapping in the return object:

```javascript
return {
  ...u,
  suspendedAt: u.suspended_at,
  suspendedReason: u.suspended_reason,
  last_active: statsMap[u.id]?.last_active || null,
  // ... rest of existing fields ...
};
```

- [ ] **Step 3: Add proxy route for PATCH /api/users/:id/status**

In `gateway/dashboard-server.js`, add after the existing `delete-message` proxy route (around line 555), before the `/api/users` GET handler:

```javascript
const userStatusMatch = pathname.match(/^\/api\/users\/(.+)\/status$/);
if (userStatusMatch && req.method === 'PATCH') {
  const session = requireAuth(req, res);
  if (!session) return;
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', async () => {
    try {
      const payload = JSON.parse(body);
      payload.adminEmail = session.admin_email;
      const result = await proxyToGateway('PATCH', `/api/admin/users/${encodeURIComponent(userStatusMatch[1])}/status`, payload);
      json(res, result.data, result.status);
    } catch (e) { json(res, { error: e.message }, 500); }
  });
  return;
}
```

- [ ] **Step 4: Add proxy route for POST /api/direct-message**

Add after the PATCH proxy route:

```javascript
if (pathname === '/api/direct-message' && req.method === 'POST') {
  const session = requireAuth(req, res);
  if (!session) return;
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', async () => {
    try {
      const payload = JSON.parse(body);
      payload.adminEmail = session.admin_email;
      const result = await proxyToGateway('POST', '/api/admin/direct-message', payload);
      json(res, result.data, result.status);
    } catch (e) { json(res, { error: e.message }, 500); }
  });
  return;
}
```

Note: Both proxy routes inject `session.admin_email` from the dashboard session, so the dashboard JS doesn't need to hardcode `adminEmail: 'dashboard'`. However, since the dashboard JS already sends it and the gateway expects it, both sources will work — the proxy overwrites with the real admin email.

- [ ] **Step 5: Add PATCH to CORS preflight handling**

Check if `dashboard-server.js` handles OPTIONS preflight for CORS. If the CORS handler only allows GET/POST, add PATCH to the allowed methods. Search for `Access-Control-Allow-Methods` in the file and ensure PATCH is included.

- [ ] **Step 6: Commit**

```bash
git add gateway/dashboard-server.js
git commit -m "feat(access-gate): add suspension data to dashboard-server and proxy routes"
```

---

## Chunk 5: Dashboard UI

### Task 9: Add suspension badge and toggle to user list

**Files:**
- Modify: `gateway/dashboard-v2.html`

- [ ] **Step 1: Add CSS for suspension badge and toggle button**

In `gateway/dashboard-v2.html`, add in the `<style>` section, after the existing pill styles (search for `.pill-cost`):

```css
.pill-suspended {
  background: var(--red-dim);
  color: var(--red);
  font-weight: 600;
}
.suspend-toggle-btn {
  padding: 2px 8px;
  border-radius: var(--r-sm);
  border: 1px solid;
  font-size: 11px;
  font-family: var(--font-body);
  cursor: pointer;
  transition: all 0.15s;
  background: transparent;
}
.suspend-toggle-btn.btn-suspend {
  border-color: var(--red);
  color: var(--red);
}
.suspend-toggle-btn.btn-suspend:hover {
  background: var(--red-dim);
}
.suspend-toggle-btn.btn-activate {
  border-color: var(--green);
  color: var(--green);
}
.suspend-toggle-btn.btn-activate:hover {
  background: var(--green-dim);
}
```

- [ ] **Step 2: Add suspension badge to `renderUserList()`**

In `gateway/dashboard-v2.html`, in the `renderUserList()` function, inside the `filtered.map(u => { ... })` block, add after the onboarding pill check (after the `if (status === 'onboarding')` block, around line 1760):

```javascript
if (u.suspendedAt) {
  badgesHtml += '<span class="pill pill-suspended">suspended</span>';
}
```

- [ ] **Step 3: Add toggle button to user card**

In the same `renderUserList()`, add a toggle button inside the user card HTML. After the `user-badges` div (around line 1776), add:

```javascript
const toggleBtn = u.suspendedAt
  ? `<button class="suspend-toggle-btn btn-activate" data-action="activate" data-uid="${esc(u.id)}" data-email="${esc(u.email || u.id)}" title="Reactivate user">Activate</button>`
  : `<button class="suspend-toggle-btn btn-suspend" data-action="suspend" data-uid="${esc(u.id)}" data-email="${esc(u.email || u.id)}" title="Suspend user">Suspend</button>`;
```

Add `${toggleBtn}` inside the user card markup, after `${badgesHtml}</div>`.

- [ ] **Step 4: Add click handlers for toggle buttons**

After the existing `container.querySelectorAll('.user-card').forEach(...)` block (around line 1787), add:

```javascript
container.querySelectorAll('.suspend-toggle-btn').forEach(btn => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation(); // Don't select the user card
    const action = btn.dataset.action;
    const uid = btn.dataset.uid;
    const email = btn.dataset.email;
    if (action === 'suspend') {
      showSuspendModal(uid, email);
    } else {
      if (confirm(`Reactivate ${email}?`)) {
        toggleUserSuspension(uid, 'activate');
      }
    }
  });
});
```

- [ ] **Step 5: Add `showSuspendModal()` and `toggleUserSuspension()` functions**

Add these functions in the `<script>` section, before `renderUserList()`:

```javascript
function showSuspendModal(userId, email) {
  const existing = document.getElementById('suspend-modal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'suspend-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:9999;';
  modal.innerHTML = `
    <div style="background:var(--bg-elevated);border:1px solid var(--border-default);border-radius:var(--r-lg);padding:24px;width:420px;max-width:90vw;">
      <h3 style="margin-bottom:12px;font-size:15px;">Suspend ${esc(email)}?</h3>
      <textarea id="suspend-reason" rows="3" placeholder="Custom message (leave blank for default)" style="width:100%;background:var(--bg-surface);border:1px solid var(--border-default);border-radius:var(--r-md);padding:8px;color:var(--text-primary);font-family:var(--font-body);font-size:13px;resize:vertical;margin-bottom:8px;"></textarea>
      <div style="font-size:11px;color:var(--text-tertiary);margin-bottom:16px;">Default: "You've exceeded your free usage. Please contact engg@basethesis.com to be moved to paid usage."</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button id="suspend-cancel" style="padding:6px 16px;border-radius:var(--r-md);border:1px solid var(--border-default);background:transparent;color:var(--text-secondary);cursor:pointer;font-family:var(--font-body);">Cancel</button>
        <button id="suspend-confirm" style="padding:6px 16px;border-radius:var(--r-md);border:none;background:var(--red);color:white;cursor:pointer;font-family:var(--font-body);font-weight:600;">Suspend</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  modal.querySelector('#suspend-cancel').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
  modal.querySelector('#suspend-confirm').addEventListener('click', () => {
    const reason = modal.querySelector('#suspend-reason').value.trim();
    modal.remove();
    toggleUserSuspension(userId, 'suspend', reason || undefined);
  });
}

async function toggleUserSuspension(userId, action, reason) {
  try {
    const r = await fetch(`/api/users/${encodeURIComponent(userId)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, reason, adminEmail: 'dashboard' })
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Failed');

    // Update local user data
    const user = users.find(u => u.id === userId);
    if (user) {
      user.suspendedAt = data.suspendedAt;
      user.suspendedReason = data.suspendedReason;
    }
    renderUserList();
    renderComposer(); // Update composer if this user is selected
  } catch (err) {
    alert('Failed to update user: ' + err.message);
  }
}
```

- [ ] **Step 6: Verify the modal CSS renders correctly**

Open the dashboard in browser. Click "Suspend" on a user. Verify:
- Modal appears with textarea and default message preview
- Cancel closes modal
- Clicking outside modal closes it

- [ ] **Step 7: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(access-gate): add suspension badge and toggle to dashboard user list"
```

### Task 10: Add direct message mode to composer

**Files:**
- Modify: `gateway/dashboard-v2.html`

- [ ] **Step 1: Add "Direct" option to composer mode select**

In `gateway/dashboard-v2.html`, in the `renderComposer()` function, find the `<select>` for composer mode (around line 2336). Add a third option:

```javascript
`<option value="direct"${composerMode === 'direct' ? ' selected' : ''}>Direct</option>`
```

The full select becomes:
```javascript
<select class="composer-mode-select" id="composer-mode">
  <option value="quick"${composerMode === 'quick' ? ' selected' : ''}>Quick</option>
  <option value="deep_dive"${composerMode === 'deep_dive' ? ' selected' : ''}>Deep Dive</option>
  <option value="direct"${composerMode === 'direct' ? ' selected' : ''}>Direct</option>
</select>
```

- [ ] **Step 2: Update placeholder text based on mode**

In the `renderComposer()` function, update the textarea placeholder to be mode-aware:

```javascript
const placeholder = composerMode === 'direct'
  ? 'Message will be sent directly to user (no AI)\u2026'
  : 'Instruct Synth for this user\u2026';
```

Use this in the textarea: `placeholder="${placeholder}"`

- [ ] **Step 3: Handle suspended user auto-default to direct mode**

In the `renderComposer()` function, at the top of the `composerState === 'idle'` block, add:

```javascript
// Auto-default to direct mode for suspended users, reset for active users
const selectedUser = users.find(u => u.id === selectedUserId);
const isSuspended = selectedUser?.suspendedAt;
if (isSuspended && composerMode !== 'direct') {
  composerMode = 'direct';
} else if (!isSuspended && composerMode === 'direct') {
  composerMode = 'quick'; // Reset when switching to active user
}
```

Also, disable quick/deep options when user is suspended. After the select element is rendered, add:

```javascript
if (isSuspended) {
  const modeSelect = el.querySelector('#composer-mode');
  if (modeSelect) {
    Array.from(modeSelect.options).forEach(opt => {
      if (opt.value !== 'direct') opt.disabled = true;
    });
  }
}
```

Add a note below the textarea when user is suspended:

```javascript
if (isSuspended) {
  const note = document.createElement('div');
  note.style.cssText = 'font-size:11px;color:var(--amber);padding:4px 8px;';
  note.textContent = 'User is suspended — only direct messages available';
  el.querySelector('.composer-idle').appendChild(note);
}
```

- [ ] **Step 4: Update `submitInstruction()` to handle direct mode**

In the `submitInstruction()` function (around line 2528), add a branch for direct mode at the top, before the existing fetch:

```javascript
async function submitInstruction(text, mode) {
  if (mode === 'direct') {
    // Direct message — no agent, no container
    try {
      const r = await fetch('/api/direct-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: selectedUserId, message: text, adminEmail: 'dashboard' })
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Failed to send');
      composerState = 'sent';
      currentInstructionText = text;
      renderComposer();
      // Reload chat to show the sent message
      if (selectedUserId) loadChats(selectedUserId);
    } catch (err) {
      composerState = 'error';
      currentInstructionText = text;
      renderComposer();
    }
    return;
  }

  // ... existing instruction flow continues unchanged ...
```

- [ ] **Step 5: Verify the composer works for all three modes**

Open the dashboard. Select an active user:
- Verify Quick, Deep Dive, and Direct options all appear
- Select Direct mode — placeholder should change
- Submit a direct message — verify it sends without approval step

Select a suspended user:
- Verify mode auto-defaults to Direct
- Verify Quick and Deep Dive are disabled
- Verify suspension note appears
- Submit direct message — verify it sends

- [ ] **Step 6: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(access-gate): add direct message mode to dashboard composer"
```

---

## Chunk 6: Integration Test and Deploy

### Task 11: End-to-end verification

- [ ] **Step 1: Full build check**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

- [ ] **Step 2: Verify all imports resolve**

Run: `cd /Users/sarthakness/proactive-agents/gateway && npx tsc --noEmit 2>&1 | head -20`
Expected: Clean (no import errors for access-gate.ts)

- [ ] **Step 3: Review git log for all commits**

Run: `git log --oneline -10`
Expected: 8 commits for access-gate feature:
1. DB migration + helpers
2. access-gate.ts helper
3. bot.ts gate checks
4. index.ts gate checks
5. task-scheduler.ts gate check
6. admin.ts endpoints
7. dashboard-server.js proxy routes
8. dashboard UI (2 commits: badge/toggle + composer)

- [ ] **Step 4: Deploy to production**

```bash
aws ssm send-command \
  --instance-ids i-060de0f51e4e2f937 \
  --region us-east-1 \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["export HOME=/home/ec2-user && git config --global --add safe.directory /home/ec2-user/nanoclaw && cd /home/ec2-user/nanoclaw && bash gateway/scripts/deploy.sh"]' \
  --timeout-seconds 300 \
  --query 'Command.CommandId' --output text
```

- [ ] **Step 5: Verify service is running**

```bash
aws ssm send-command \
  --instance-ids i-060de0f51e4e2f937 \
  --region us-east-1 \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["systemctl is-active nanoclaw-gateway"]' \
  --query 'Command.CommandId' --output text
```

- [ ] **Step 6: Test suspension via dashboard**

1. Open dashboard at the production URL
2. Select a test user
3. Click "Suspend" — enter a custom reason or leave blank
4. Verify badge turns red "suspended"
5. Try sending a message from that user's Telegram — should get the suspension message
6. Click "Activate" — verify badge returns to normal
7. Try sending a message again — should work normally

- [ ] **Step 7: Test direct message mode**

1. Select any user in dashboard
2. Switch composer to "Direct" mode
3. Type a test message and send
4. Verify the message appears in user's Telegram
5. Verify no container was spawned (check logs: `grep "admin-direct" gateway.log`)

- [ ] **Step 8: Verify logs**

```bash
# Check for access-gate log lines
grep "access-gate" /home/ec2-user/nanoclaw/logs/gateway.log | tail -5

# Check for admin-direct log lines
grep "admin-direct" /home/ec2-user/nanoclaw/logs/gateway.log | tail -5
```
