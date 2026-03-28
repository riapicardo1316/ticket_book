#!/usr/bin/env node
/**
 * Synth Chat Dashboard — Standalone read-only dashboard server
 * Port 4500 — completely isolated from gateway (port 4000)
 * Opens gateway.db and observability.db in read-only mode
 */

import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';
import http from 'http';
import fs from 'fs';
import crypto from 'crypto';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, 'data');
const PORT = process.env.DASHBOARD_PORT || 4500;

// ─── Read-only DB connections ───────────────────────────────────────────────
let gatewayDb, observabilityDb;

try {
  gatewayDb = new Database(path.join(DATA_DIR, 'gateway.db'), { fileMustExist: true });
  gatewayDb.pragma('journal_mode = WAL');
  console.log('[dashboard] Connected to gateway.db (read-write)');
} catch (e) {
  console.error('[dashboard] Failed to open gateway.db:', e.message);
  process.exit(1);
}

try {
  observabilityDb = new Database(path.join(DATA_DIR, 'observability.db'), { readonly: true, fileMustExist: true });
  observabilityDb.pragma('journal_mode = WAL');
  console.log('[dashboard] Connected to observability.db (read-only)');
} catch (e) {
  console.error('[dashboard] Failed to open observability.db:', e.message);
  process.exit(1);
}

const bcrypt = require('bcryptjs');

// Clean up expired admin sessions on startup and hourly
function cleanExpiredSessions() {
  try {
    const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    gatewayDb.prepare('DELETE FROM admin_sessions WHERE last_active < ?').run(cutoff);
  } catch { /* table may not exist yet */ }
}
cleanExpiredSessions();
setInterval(cleanExpiredSessions, 60 * 60 * 1000);

// ─── Helper: today midnight IST as ISO string ───────────────────────────────
function todayMidnightIST() {
  const now = new Date();
  // IST = UTC + 5:30
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(now.getTime() + istOffset);
  const y = istNow.getUTCFullYear();
  const m = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const d = String(istNow.getUTCDate()).padStart(2, '0');
  // midnight IST in UTC
  const midnightIST = new Date(`${y}-${m}-${d}T00:00:00+05:30`);
  return midnightIST.toISOString();
}

// ─── API handlers ───────────────────────────────────────────────────────────

function getUsers() {
  const users = gatewayDb.prepare(`
    SELECT id, email, telegram_user_id, status, created_at, updated_at, suspended_at, suspended_reason
    FROM users WHERE id != 'synthagi-x-bot' ORDER BY created_at DESC
  `).all();

  // Get trace stats per user from observability db (includes error count)
  const traceStats = observabilityDb.prepare(`
    SELECT user_id,
      MAX(started_at) as last_active,
      COUNT(*) as message_count,
      SUM(CASE WHEN status IN ('error', 'timeout') THEN 1 ELSE 0 END) as error_count
    FROM traces
    GROUP BY user_id
  `).all();

  const statsMap = {};
  for (const s of traceStats) {
    statsMap[s.user_id] = s;
  }

  // Estimated token usage per user (visible text × word-based formula)
  const tokenEstimates = observabilityDb.prepare(`
    SELECT user_id,
      SUM(CASE WHEN trigger_text IS NOT NULL AND LENGTH(trigger_text) > 0 THEN
        (LENGTH(trigger_text) - LENGTH(REPLACE(trigger_text, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_in,
      SUM(CASE WHEN final_output IS NOT NULL AND LENGTH(final_output) > 0 THEN
        (LENGTH(final_output) - LENGTH(REPLACE(final_output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_out
    FROM traces GROUP BY user_id
  `).all();

  const toolTokens = observabilityDb.prepare(`
    SELECT t.user_id,
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_out_tokens,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_in_tokens
    FROM spans s JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call'
    GROUP BY t.user_id
  `).all();

  const tokenMap = {};
  for (const t of tokenEstimates) {
    tokenMap[t.user_id] = { visible_in: t.visible_in || 0, visible_out: t.visible_out || 0 };
  }
  for (const t of toolTokens) {
    if (!tokenMap[t.user_id]) tokenMap[t.user_id] = { visible_in: 0, visible_out: 0 };
    tokenMap[t.user_id].visible_in += (t.tool_out_tokens || 0);
    tokenMap[t.user_id].visible_out += (t.tool_in_tokens || 0);
  }
  const CONTEXT_MULTIPLIER = 5;

  const result = users.map(u => {
    const tok = tokenMap[u.id] || { visible_in: 0, visible_out: 0 };
    const est_tokens_in = Math.round(tok.visible_in * CONTEXT_MULTIPLIER);
    const est_tokens_out = Math.round(tok.visible_out);
    const est_cost = (est_tokens_in * 3 + est_tokens_out * 15) / 1000000;
    return {
      ...u,
      suspendedAt: u.suspended_at,
      suspendedReason: u.suspended_reason,
      last_active: statsMap[u.id]?.last_active || null,
      message_count: statsMap[u.id]?.message_count || 0,
      error_count: statsMap[u.id]?.error_count || 0,
      est_tokens_in,
      est_tokens_out,
      est_cost,
    };
  });

  return result;
}

function getStats() {
  const midnight = todayMidnightIST();

  const totalUsers = gatewayDb.prepare('SELECT COUNT(*) as c FROM users').get().c;
  const activeToday = observabilityDb.prepare(
    'SELECT COUNT(DISTINCT user_id) as c FROM traces WHERE started_at >= ?'
  ).get(midnight).c;
  const messagesToday = observabilityDb.prepare(
    'SELECT COUNT(*) as c FROM traces WHERE started_at >= ?'
  ).get(midnight).c;
  const todayTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN trigger_text IS NOT NULL AND LENGTH(trigger_text) > 0 THEN
        (LENGTH(trigger_text) - LENGTH(REPLACE(trigger_text, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_in,
      SUM(CASE WHEN final_output IS NOT NULL AND LENGTH(final_output) > 0 THEN
        (LENGTH(final_output) - LENGTH(REPLACE(final_output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_out
    FROM traces WHERE started_at >= ?
  `).get(midnight);

  const todayToolTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_out,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_in
    FROM spans s JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call' AND t.started_at >= ?
  `).get(midnight);

  const CONTEXT_MULTIPLIER = 5;
  const estInputToday = ((todayTokens.visible_in || 0) + (todayToolTokens.tool_out || 0)) * CONTEXT_MULTIPLIER;
  const estOutputToday = (todayTokens.visible_out || 0) + (todayToolTokens.tool_in || 0);
  const estCostToday = (estInputToday * 3 + estOutputToday * 15) / 1000000;

  return { totalUsers, activeToday, messagesToday, estCostToday };
}

function getUserProfile(userId) {
  const user = gatewayDb.prepare(
    'SELECT id, email, telegram_user_id, status, created_at, updated_at FROM users WHERE id = ?'
  ).get(userId);
  if (!user) return null;

  const channels = gatewayDb.prepare(
    'SELECT channel_type, channel_user_id, linked_at FROM user_channels WHERE user_id = ?'
  ).all(userId);

  const scheduledTasks = gatewayDb.prepare(
    "SELECT id, prompt, schedule_type, schedule_value, status, next_run, last_run FROM scheduled_tasks WHERE user_id = ? AND status = 'active'"
  ).all(userId);

  // Aggregate stats from traces
  const traceStats = observabilityDb.prepare(`
    SELECT
      COUNT(*) as message_count,
      AVG(CASE WHEN status = 'success' THEN duration_ms END) as avg_response_ms,
      SUM(CASE WHEN status IN ('error','timeout') THEN 1 ELSE 0 END) as error_count
    FROM traces WHERE user_id = ?
  `).get(userId);

  const visibleTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN trigger_text IS NOT NULL AND LENGTH(trigger_text) > 0 THEN
        (LENGTH(trigger_text) - LENGTH(REPLACE(trigger_text, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_in,
      SUM(CASE WHEN final_output IS NOT NULL AND LENGTH(final_output) > 0 THEN
        (LENGTH(final_output) - LENGTH(REPLACE(final_output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_out
    FROM traces WHERE user_id = ?
  `).get(userId);

  const userToolTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_out,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_in
    FROM spans s JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call' AND t.user_id = ?
  `).get(userId);

  const CONTEXT_MULTIPLIER = 5;
  const estTokensIn = Math.round(((visibleTokens.visible_in || 0) + (userToolTokens.tool_out || 0)) * CONTEXT_MULTIPLIER);
  const estTokensOut = Math.round((visibleTokens.visible_out || 0) + (userToolTokens.tool_in || 0));
  const estCost = (estTokensIn * 3 + estTokensOut * 15) / 1000000;

  return {
    ...user,
    channels,
    scheduledTasks,
    messageCount: traceStats.message_count,
    avgResponseMs: traceStats.avg_response_ms,
    errorCount: traceStats.error_count,
    errorRate: traceStats.message_count > 0
      ? ((traceStats.error_count / traceStats.message_count) * 100)
      : 0,
    estTokensIn,
    estTokensOut,
    estCost,
  };
}

// Enrich admin instruction traces with the actual sent message (edited or original)
function enrichAdminInstructions(rows) {
  for (const row of rows) {
    if (row.trigger_type === 'admin_instruction' && row.trace_id) {
      try {
        const instr = gatewayDb.prepare(
          'SELECT edited_result, result, status as admin_status FROM admin_instructions WHERE trace_id = ?'
        ).get(row.trace_id);
        if (instr && instr.admin_status === 'approved') {
          // Use the edited version if available, otherwise the held result
          row.final_output = instr.edited_result || instr.result || row.final_output;
        }
      } catch { /* ignore */ }
    }
  }
  return rows;
}

function getChats(userId, limit = 100, before = null, after = null) {
  if (after) {
    // Fetch new messages after a timestamp (for auto-refresh), returned ASC
    const rows = observabilityDb.prepare(`
      SELECT
        trace_id, trigger_type, trigger_text, final_output,
        started_at, ended_at, duration_ms, status, error,
        tokens_in_total, tokens_out_total,
        tool_call_count, tool_error_count
      FROM traces
      WHERE user_id = ? AND started_at > ?
      ORDER BY started_at ASC
      LIMIT ?
    `).all(userId, after, limit);
    return { chats: enrichAdminInstructions(rows), hasMore: false };
  }

  if (before) {
    // Fetch older messages before a timestamp, returned ASC
    const rows = observabilityDb.prepare(`
      SELECT * FROM (
        SELECT
          trace_id, trigger_type, trigger_text, final_output,
          started_at, ended_at, duration_ms, status, error,
          tokens_in_total, tokens_out_total,
          tool_call_count, tool_error_count
        FROM traces
        WHERE user_id = ? AND started_at < ?
        ORDER BY started_at DESC
        LIMIT ?
      ) sub ORDER BY started_at ASC
    `).all(userId, before, limit);
    const totalOlder = observabilityDb.prepare(
      'SELECT COUNT(*) as c FROM traces WHERE user_id = ? AND started_at < ?'
    ).get(userId, before).c;
    return { chats: enrichAdminInstructions(rows), hasMore: totalOlder > limit };
  }

  // Default: latest N messages, returned ASC (initial load)
  const rows = observabilityDb.prepare(`
    SELECT * FROM (
      SELECT
        trace_id, trigger_type, trigger_text, final_output,
        started_at, ended_at, duration_ms, status, error,
        tokens_in_total, tokens_out_total,
        tool_call_count, tool_error_count
      FROM traces
      WHERE user_id = ?
      ORDER BY started_at DESC
      LIMIT ?
    ) sub ORDER BY started_at ASC
  `).all(userId, limit);
  const totalCount = observabilityDb.prepare(
    'SELECT COUNT(*) as c FROM traces WHERE user_id = ?'
  ).get(userId).c;
  return { chats: enrichAdminInstructions(rows), hasMore: totalCount > limit };
}

// ─── Auth & Proxy Helpers ────────────────────────────────────────────────────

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
    const lastActive = new Date(session.last_active).getTime();
    if (Date.now() - lastActive > 7 * 24 * 60 * 60 * 1000) return null;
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

// ─── HTTP server (no express needed — zero deps beyond better-sqlite3) ──────

function parseUrl(url) {
  const [pathname, qs] = (url || '').split('?');
  const params = new URLSearchParams(qs || '');
  return { pathname, params };
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const { pathname, params } = parseUrl(req.url);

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
    (async () => {
      try {
        const result = await proxyToGateway('GET', `/api/admin/instruction/${encodeURIComponent(instrMatch[1])}`);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    })();
    return;
  }

  if (pathname === '/api/instructions' && req.method === 'GET') {
    const session = requireAuth(req, res);
    if (!session) return;
    (async () => {
      try {
        const qs = req.url.split('?')[1] || '';
        const result = await proxyToGateway('GET', `/api/admin/instructions?${qs}`);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    })();
    return;
  }

  if (pathname === '/api/cancel-instruction' && req.method === 'POST') {
    const session = requireAuth(req, res);
    if (!session) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const result = await proxyToGateway('POST', '/api/admin/cancel-instruction', payload);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    });
    return;
  }

  if (pathname === '/api/delete-message' && req.method === 'POST') {
    const session = requireAuth(req, res);
    if (!session) return;
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);
        const result = await proxyToGateway('POST', '/api/admin/delete-message', payload);
        json(res, result.data, result.status);
      } catch (e) { json(res, { error: e.message }, 500); }
    });
    return;
  }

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

  // API routes
  if (pathname === '/api/users' && req.method === 'GET') {
    try { json(res, getUsers()); }
    catch (e) { json(res, { error: e.message }, 500); }
    return;
  }

  if (pathname === '/api/stats' && req.method === 'GET') {
    try { json(res, getStats()); }
    catch (e) { json(res, { error: e.message }, 500); }
    return;
  }

  const userMatch = pathname.match(/^\/api\/user\/(.+)$/);
  if (userMatch && req.method === 'GET') {
    try {
      const profile = getUserProfile(decodeURIComponent(userMatch[1]));
      if (!profile) return json(res, { error: 'User not found' }, 404);
      json(res, profile);
    } catch (e) { json(res, { error: e.message }, 500); }
    return;
  }

  const chatMatch = pathname.match(/^\/api\/chats\/(.+)$/);
  if (chatMatch && req.method === 'GET') {
    try {
      const userId = decodeURIComponent(chatMatch[1]);
      const limit = parseInt(params.get('limit') || '100', 10);
      const before = params.get('before') || null;
      const after = params.get('after') || null;
      json(res, getChats(userId, limit, before, after));
    } catch (e) { json(res, { error: e.message }, 500); }
    return;
  }

  // Serve dashboard HTML (read from file for easy iteration, fallback to inline)
  if (pathname === '/' || pathname === '') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    try {
      const htmlPath = path.join(__dirname, 'dashboard-v2.html');
      res.end(fs.readFileSync(htmlPath, 'utf-8'));
    } catch {
      res.end(DASHBOARD_HTML);
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[dashboard] Synth Dashboard running on http://0.0.0.0:${PORT}`);
});

// Graceful shutdown
process.on('SIGTERM', () => { gatewayDb.close(); observabilityDb.close(); process.exit(0); });
process.on('SIGINT', () => { gatewayDb.close(); observabilityDb.close(); process.exit(0); });

// ─── Dashboard HTML ─────────────────────────────────────────────────────────

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Synth Dashboard</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  :root {
    /* Background: whisper-quiet elevation */
    --bg-base: #09090b;
    --bg-surface: #0f0f13;
    --bg-elevated: #16161c;
    --bg-overlay: #1c1c24;

    /* Text: 4-level hierarchy */
    --text-primary: #e8e8ef;
    --text-secondary: #8b8ba3;
    --text-tertiary: #56566a;
    --text-muted: #3a3a4a;

    /* Borders: rgba, invisible until needed */
    --border-subtle: rgba(255,255,255,0.05);
    --border-default: rgba(255,255,255,0.08);
    --border-strong: rgba(255,255,255,0.14);

    /* Semantic */
    --accent: #6b8cef;
    --accent-muted: rgba(107,140,239,0.10);
    --green: #34d399;
    --green-muted: rgba(52,211,153,0.08);
    --amber: #f5bf24;
    --amber-muted: rgba(245,191,36,0.08);
    --red: #f07070;
    --red-muted: rgba(240,112,112,0.08);

    --mono: 'JetBrains Mono', 'SF Mono', 'Consolas', monospace;
    --sans: 'Inter', system-ui, -apple-system, sans-serif;
  }

  html, body { height: 100%; overflow: hidden; }
  body {
    font-family: var(--sans);
    font-size: 13px;
    color: var(--text-primary);
    background: var(--bg-base);
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }

  /* ── Focus ───────────────────────────────────────── */
  :focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  /* ── Layout ─────────────────────────────────────── */
  #app { display: flex; flex-direction: column; height: 100vh; }

  /* ── Header (slim status bar) ────────────────────── */
  #header {
    height: 48px;
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-default);
    display: flex;
    align-items: center;
    padding: 0 16px;
    gap: 12px;
    flex-shrink: 0;
  }
  #header .logo {
    font-family: var(--mono);
    font-weight: 600;
    font-size: 12px;
    letter-spacing: 0.8px;
    color: var(--text-secondary);
    white-space: nowrap;
  }
  #header .live-dot {
    width: 8px; height: 8px;
    border-radius: 50%;
    background: var(--green);
    animation: pulse 2s ease-in-out infinite;
    flex-shrink: 0;
  }
  #header .live-dot.error { background: var(--red); animation: none; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
  #header .live-label {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-tertiary);
    margin-left: -4px;
  }
  .stat-cards {
    display: flex;
    align-items: center;
    gap: 0;
    margin-left: auto;
  }
  .stat-card {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 0 16px;
    border: none;
    background: none;
    border-radius: 0;
    min-width: 0;
    text-align: left;
    border-right: 1px solid var(--border-subtle);
  }
  .stat-card:last-child { border-right: none; }
  .stat-card .lbl {
    font-family: var(--mono);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--text-tertiary);
  }
  .stat-card .val {
    font-family: var(--mono);
    font-weight: 600;
    font-size: 13px;
    color: var(--text-primary);
  }

  /* ── Main ───────────────────────────────────────── */
  #main { display: flex; flex: 1; overflow: hidden; }

  /* ── Sidebar (unified surface) ───────────────────── */
  #sidebar {
    width: 300px;
    background: var(--bg-base);
    border-right: 1px solid var(--border-default);
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
  }
  #search-box {
    padding: 8px 12px;
  }
  #search-box input {
    width: 100%;
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    padding: 8px 12px;
    color: var(--text-primary);
    font-family: var(--sans);
    font-size: 12px;
    outline: none;
    transition: border-color 0.15s ease;
  }
  #search-box input:focus { border-color: var(--accent); }
  #search-box input::placeholder { color: var(--text-muted); }

  #user-list {
    flex: 1;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--bg-elevated) transparent;
  }

  .user-card {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border-subtle);
    cursor: pointer;
    display: flex;
    align-items: center;
    gap: 12px;
    transition: background 0.15s ease;
  }
  .user-card:hover { background: var(--bg-elevated); }
  .user-card.active {
    background: var(--accent-muted);
    border-left: 2px solid var(--accent);
    padding-left: 10px;
  }

  /* Initials circle */
  .user-card .initials {
    width: 32px; height: 32px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-primary);
    flex-shrink: 0;
    letter-spacing: 0.5px;
  }
  .initials-active { background: rgba(52,211,153,0.15); color: var(--green); }
  .initials-idle { background: var(--bg-elevated); color: var(--text-tertiary); }
  .initials-onboarding { background: var(--amber-muted); border: 1.5px solid var(--amber); color: var(--amber); }

  /* Keep .dot classes for compatibility */
  .user-card .dot { display: none; }
  .dot-active { background: var(--green); }
  .dot-idle { background: var(--text-tertiary); }
  .dot-onboarding { border: 1.5px solid var(--text-tertiary); background: transparent; }

  .user-card .info { flex: 1; min-width: 0; }
  .user-card .email {
    font-family: var(--sans);
    font-size: 13px;
    font-weight: 500;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .user-card .meta {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 2px;
    font-size: 11px;
    color: var(--text-tertiary);
  }
  .user-card .meta .last-active { font-family: var(--mono); font-size: 11px; }

  .badge {
    font-family: var(--mono);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 3px;
    font-weight: 500;
  }
  .badge-count { background: var(--bg-elevated); color: var(--text-secondary); }
  .badge-active { background: rgba(52,211,153,0.12); color: var(--green); }
  .badge-onboarding { background: var(--amber-muted); color: var(--amber); }

  /* ── Right Panel ────────────────────────────────── */
  #panel { flex: 1; display: flex; flex-direction: column; overflow: hidden; background: var(--bg-base); }
  #panel-empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    color: var(--text-tertiary);
    font-size: 14px;
    gap: 8px;
  }
  #panel-empty .empty-icon {
    font-size: 32px;
    opacity: 0.4;
    margin-bottom: 4px;
  }

  /* ── Profile Card (compact info strip) ──────────── */
  #profile-card {
    background: var(--bg-surface);
    border-bottom: 1px solid var(--border-default);
    padding: 12px 16px;
    flex-shrink: 0;
  }
  #profile-card.collapsed .profile-body { display: none; }
  .profile-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
    user-select: none;
  }
  .profile-header h3 {
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.8px;
    text-transform: uppercase;
    color: var(--text-secondary);
  }
  .profile-header .toggle {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-secondary);
    border: 1px solid var(--border-default);
    padding: 2px 8px;
    border-radius: 4px;
    background: var(--bg-elevated);
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }
  .profile-header:hover .toggle { background: var(--bg-overlay); border-color: var(--border-strong); }
  .profile-body { margin-top: 12px; }
  .profile-fields {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    font-size: 12px;
    margin-bottom: 12px;
  }
  .profile-fields .f { display: flex; gap: 4px; }
  .profile-fields .f .k { color: var(--text-tertiary); white-space: nowrap; }
  .profile-fields .f .v { font-family: var(--mono); color: var(--text-primary); font-size: 12px; }

  .profile-stats {
    display: flex;
    align-items: baseline;
    gap: 0;
    margin-bottom: 12px;
  }
  .profile-stat {
    display: flex;
    align-items: baseline;
    gap: 4px;
    padding: 0 12px;
    border: none;
    border-radius: 0;
    background: none;
    text-align: left;
    flex: none;
    border-right: 1px solid var(--border-subtle);
  }
  .profile-stat:first-child { padding-left: 0; }
  .profile-stat:last-child { border-right: none; }
  .profile-stat .val { font-family: var(--mono); font-weight: 600; font-size: 13px; color: var(--text-primary); }
  .profile-stat .lbl { font-family: var(--mono); font-size: 10px; text-transform: uppercase; letter-spacing: 0.3px; color: var(--text-tertiary); }

  .sched-tasks { font-size: 12px; }
  .sched-tasks .stitle {
    color: var(--text-tertiary);
    margin-bottom: 8px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    font-family: var(--mono);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .sched-tasks .stitle::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border-subtle);
  }
  .sched-tasks .task-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sched-task {
    background: var(--bg-elevated);
    border: 1px solid var(--border-subtle);
    border-left: 3px solid var(--amber);
    border-radius: 4px;
    padding: 0;
    overflow: hidden;
    transition: border-color 0.15s ease;
  }
  .sched-task:hover {
    border-color: var(--border-default);
    border-left-color: var(--amber);
  }
  .sched-task .task-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: rgba(245,191,36,0.04);
    border-bottom: 1px solid var(--border-subtle);
    cursor: pointer;
    user-select: none;
  }
  .sched-task .task-header:hover {
    background: rgba(245,191,36,0.07);
  }
  .sched-task .task-type {
    font-family: var(--mono);
    font-size: 9px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: var(--bg-base);
    background: var(--amber);
    padding: 1px 5px;
    border-radius: 2px;
    flex-shrink: 0;
  }
  .sched-task .task-schedule {
    font-family: var(--mono);
    font-size: 11px;
    color: var(--text-primary);
    flex-shrink: 0;
  }
  .sched-task .task-human {
    font-size: 11px;
    color: var(--text-tertiary);
    margin-left: auto;
    white-space: nowrap;
  }
  .sched-task .task-expand {
    font-size: 10px;
    color: var(--text-muted);
    transition: transform 0.2s ease;
    flex-shrink: 0;
  }
  .sched-task.expanded .task-expand {
    transform: rotate(180deg);
  }
  .sched-task .task-prompt {
    font-size: 12px;
    line-height: 1.5;
    color: var(--text-secondary);
    padding: 6px 10px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .sched-task.expanded .task-prompt {
    -webkit-line-clamp: unset;
    overflow: visible;
    padding-bottom: 8px;
  }
  .sched-tasks .none { color: var(--text-muted); font-style: italic; font-size: 11px; }

  /* ── Chat Log ───────────────────────────────────── */
  #chat-log {
    flex: 1;
    overflow-y: auto;
    padding: 12px 16px;
    scrollbar-width: thin;
    scrollbar-color: var(--bg-elevated) transparent;
  }

  /* Date separators: thin line with floating date */
  .date-sep {
    position: relative;
    text-align: center;
    margin: 16px 0 12px;
    font-family: var(--mono);
    font-size: 10px;
    color: var(--text-muted);
    letter-spacing: 0.5px;
  }
  .date-sep::before {
    content: '';
    position: absolute;
    top: 50%;
    left: 0;
    right: 0;
    height: 1px;
    background: var(--border-default);
  }
  .date-sep span {
    position: relative;
    background: var(--bg-base);
    padding: 0 12px;
  }

  /* Bubbles: left-accent style */
  .bubble {
    border-radius: 4px;
    padding: 8px 12px;
    margin-bottom: 4px;
    max-width: 95%;
    position: relative;
    border: none;
    border-left: 3px solid transparent;
  }
  .bubble-user {
    background: var(--accent-muted);
    border-left-color: var(--accent);
  }
  .bubble-synth {
    background: var(--green-muted);
    border-left-color: var(--green);
  }
  .bubble-sched {
    background: var(--amber-muted);
    border-left-color: var(--amber);
  }
  .bubble-error {
    background: var(--red-muted);
    border-left-color: var(--red);
  }

  .bubble-head {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 4px;
    font-size: 11px;
  }
  .bubble-head .icon { font-size: 12px; }
  .bubble-head .label {
    font-family: var(--mono);
    font-weight: 600;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.8px;
    color: var(--text-secondary);
  }
  .bubble-head .ts {
    font-family: var(--mono);
    font-size: 10px;
    color: var(--text-muted);
  }
  .bubble-head .right-meta {
    margin-left: auto;
    font-family: var(--mono);
    font-size: 10px;
    color: var(--text-muted);
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .bubble-head .right-meta .err-count { color: var(--red); }
  .bubble-head .right-meta .status-ok { color: var(--green); }

  .bubble-body {
    font-size: 13px;
    line-height: 1.55;
    color: var(--text-primary);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .bubble-body.muted { color: var(--text-muted); font-style: italic; }
  .bubble-body.error-text { color: var(--red); font-family: var(--mono); font-size: 11px; }

  .error-detail {
    margin-top: 4px;
    font-family: var(--mono);
    font-size: 10px;
    color: var(--text-muted);
  }
  .error-detail span { display: block; }
  .trace-id { color: var(--text-muted); }

  .bubble-pair { margin-bottom: 12px; }

  /* Load earlier: minimal text link */
  #load-earlier {
    display: block;
    width: 100%;
    padding: 8px;
    background: none;
    border: none;
    border-radius: 0;
    color: var(--text-tertiary);
    font-family: var(--mono);
    font-size: 11px;
    cursor: pointer;
    text-align: center;
    margin-bottom: 8px;
    transition: color 0.15s ease;
  }
  #load-earlier:hover { color: var(--text-secondary); background: none; }

  /* scrollbar for webkit */
  ::-webkit-scrollbar { width: 5px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: var(--bg-overlay); border-radius: 4px; }
</style>
</head>
<body>
<div id="app">
  <!-- Header -->
  <div id="header">
    <span class="logo">SYNTH</span>
    <div class="live-dot" id="live-dot"></div>
    <span class="live-label" id="live-label">Live</span>
    <div class="stat-cards">
      <div class="stat-card"><span class="lbl">Users</span><span class="val" id="st-users">—</span></div>
      <div class="stat-card"><span class="lbl">Active</span><span class="val" id="st-active">—</span></div>
      <div class="stat-card"><span class="lbl">Messages</span><span class="val" id="st-messages">—</span></div>
      <div class="stat-card"><span class="lbl">Cost</span><span class="val" id="st-cost">—</span></div>
    </div>
  </div>

  <div id="main">
    <!-- Sidebar -->
    <div id="sidebar">
      <div id="search-box">
        <input type="text" id="search-input" placeholder="Search by email...">
      </div>
      <div id="user-list"></div>
    </div>

    <!-- Right Panel -->
    <div id="panel">
      <div id="panel-empty"><span class="empty-icon">◉</span>Select a user to view conversations</div>
    </div>
  </div>
</div>

<script>
(function() {
  // State
  let selectedUserId = null;
  let users = [];
  let oldestTimestamp = null;   // earliest message currently displayed
  let newestTimestamp = null;   // latest message currently displayed
  let hasMoreOlder = false;     // are there older messages to load?
  let profileCollapsed = false;
  let searchFilter = '';
  let pollOk = true;

  // ── Helpers ──────────────────────────────────────

  function toIST(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  }

  function toISTTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
  }

  function toISTDate(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric'
    });
  }

  function relativeTime(iso) {
    if (!iso) return 'never';
    const diff = Date.now() - new Date(iso).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return mins + ' min ago';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'h ago';
    const days = Math.floor(hrs / 24);
    if (days < 30) return days + 'd ago';
    return toISTDate(iso);
  }

  function fmtDuration(ms) {
    if (ms == null) return '—';
    return (ms / 1000).toFixed(1) + 's';
  }

  function fmtTokens(n) {
    if (n == null || n === 0) return '0';
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return String(n);
  }

  function fmtCost(n) { return '$' + (n || 0).toFixed(2); }

  function humanSchedule(type, value) {
    if (type === 'interval') {
      const s = parseInt(value, 10);
      if (isNaN(s)) return value;
      if (s < 60) return 'every ' + s + 's';
      if (s < 3600) return 'every ' + Math.round(s / 60) + 'm';
      if (s < 86400) return 'every ' + Math.round(s / 3600) + 'h';
      return 'every ' + Math.round(s / 86400) + 'd';
    }
    if (type === 'cron') {
      const p = (value || '').split(/\s+/);
      if (p.length < 5) return value;
      const [min, hr, dom, mon, dow] = p;
      if (dom !== '*' && mon !== '*') return 'specific date';
      const days = { '0':'Sun','1':'Mon','2':'Tue','3':'Wed','4':'Thu','5':'Fri','6':'Sat' };
      let when = '';
      if (dow !== '*') {
        const dayNames = dow.split(',').map(d => days[d] || d).join(', ');
        when = dayNames + ' ';
      } else if (dom !== '*') {
        when = 'day ' + dom + ' ';
      } else {
        when = 'daily ';
      }
      if (hr !== '*' && min !== '*') {
        when += hr.padStart(2, '0') + ':' + min.padStart(2, '0');
      } else if (hr !== '*') {
        when += 'hour ' + hr;
      } else {
        when += 'every min';
      }
      return when;
    }
    return value;
  }

  function esc(s) {
    if (!s) return '';
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  async function api(path) {
    const r = await fetch(path);
    if (!r.ok) throw new Error(r.statusText);
    return r.json();
  }

  // ── Render: Header Stats ─────────────────────────

  async function refreshStats() {
    try {
      const s = await api('/api/stats');
      document.getElementById('st-users').textContent = s.totalUsers;
      document.getElementById('st-active').textContent = s.activeToday;
      document.getElementById('st-messages').textContent = s.messagesToday;
      document.getElementById('st-cost').textContent = fmtCost(s.costToday);
      setPollOk(true);
    } catch (e) {
      setPollOk(false);
    }
  }

  function setPollOk(ok) {
    pollOk = ok;
    const dot = document.getElementById('live-dot');
    const lbl = document.getElementById('live-label');
    if (ok) {
      dot.classList.remove('error');
      lbl.textContent = 'Live';
    } else {
      dot.classList.add('error');
      lbl.textContent = 'Disconnected';
    }
  }

  // ── Render: User List ────────────────────────────

  async function refreshUsers() {
    try {
      users = await api('/api/users');
      renderUserList();
      setPollOk(true);
    } catch (e) {
      setPollOk(false);
    }
  }

  function getInitials(email) {
    if (!email) return '?';
    const name = email.split('@')[0];
    const parts = name.split(/[._-]/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }

  function renderUserList() {
    const container = document.getElementById('user-list');
    const scrollTop = container.scrollTop;
    const filter = searchFilter.toLowerCase();
    const filtered = filter
      ? users.filter(u => (u.email || '').toLowerCase().includes(filter))
      : users;

    container.innerHTML = filtered.map(u => {
      const isActive = u.last_active && (Date.now() - new Date(u.last_active).getTime() < 30 * 60000);
      const dotClass = u.status === 'onboarding' && u.message_count === 0
        ? 'dot-onboarding'
        : isActive ? 'dot-active' : 'dot-idle';
      const initialsClass = u.status === 'onboarding' && u.message_count === 0
        ? 'initials-onboarding'
        : isActive ? 'initials-active' : 'initials-idle';
      const selected = u.id === selectedUserId ? ' active' : '';
      const initials = getInitials(u.email || u.id);
      return \`<div class="user-card\${selected}" data-uid="\${esc(u.id)}" tabindex="0">
        <div class="initials \${initialsClass}">\${initials}</div>
        <div class="dot \${dotClass}"></div>
        <div class="info">
          <div class="email">\${esc(u.email || u.id)}</div>
          <div class="meta">
            <span class="last-active">\${relativeTime(u.last_active)}</span>
            <span class="badge badge-count">\${u.message_count}</span>
          </div>
        </div>
      </div>\`;
    }).join('');

    container.scrollTop = scrollTop;

    // Attach click + keyboard handlers
    container.querySelectorAll('.user-card').forEach(card => {
      card.addEventListener('click', () => selectUser(card.dataset.uid));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectUser(card.dataset.uid); }
      });
    });
  }

  // ── Select User ──────────────────────────────────

  async function selectUser(userId) {
    selectedUserId = userId;
    oldestTimestamp = null;
    newestTimestamp = null;
    hasMoreOlder = false;
    renderUserList();
    await Promise.all([loadProfile(userId), loadChats(userId)]);
  }

  // ── Profile Card ─────────────────────────────────

  async function loadProfile(userId) {
    const panel = document.getElementById('panel');
    try {
      const p = await api('/api/user/' + encodeURIComponent(userId));
      renderPanel(p);
    } catch (e) {
      panel.innerHTML = '<div id="panel-empty">Failed to load user profile</div>';
    }
  }

  function renderPanel(p) {
    const panel = document.getElementById('panel');
    const channels = (p.channels || []).map(c =>
      \`\${esc(c.channel_type)} (linked \${toISTDate(c.linked_at)})\`
    ).join(', ') || 'None';

    const tasks = (p.scheduledTasks || []);
    const tasksHtml = tasks.length === 0
      ? '<span class="none">No active scheduled tasks</span>'
      : '<div class="task-list">' + tasks.map(t => {
          const human = humanSchedule(t.schedule_type, t.schedule_value);
          return \`<div class="sched-task">
            <div class="task-header" onclick="this.parentElement.classList.toggle('expanded')">
              <span class="task-type">\${esc(t.schedule_type)}</span>
              <span class="task-schedule">\${esc(t.schedule_value)}</span>
              <span class="task-human">\${human}</span>
              <span class="task-expand">▾</span>
            </div>
            <div class="task-prompt">\${esc(t.prompt)}</div>
          </div>\`;
        }).join('') + '</div>';

    const collClass = profileCollapsed ? ' collapsed' : '';

    panel.innerHTML = \`
      <div id="profile-card" class="\${collClass}">
        <div class="profile-header" id="profile-toggle">
          <h3>\${esc(p.email)}</h3>
          <span class="toggle">\${profileCollapsed ? '▸ show' : '▾ hide'}</span>
        </div>
        <div class="profile-body">
          <div class="profile-stats">
            <div class="profile-stat"><span class="val">\${p.messageCount}</span><span class="lbl">msgs</span></div>
            <div class="profile-stat"><span class="val">\${fmtDuration(p.avgResponseMs)}</span><span class="lbl">avg</span></div>
            <div class="profile-stat"><span class="val">\${p.errorRate.toFixed(1)}%</span><span class="lbl">err</span></div>
            <div class="profile-stat"><span class="val">\${fmtTokens(p.totalTokensIn)}/\${fmtTokens(p.totalTokensOut)}</span><span class="lbl">tok</span></div>
            <div class="profile-stat"><span class="val">\${fmtCost(p.totalCost)}</span><span class="lbl">cost</span></div>
          </div>
          <div class="profile-fields">
            <div class="f"><span class="k">Status:</span><span class="v">\${esc(p.status)}</span></div>
            <div class="f"><span class="k">Telegram:</span><span class="v">\${esc(p.telegram_user_id || '—')}</span></div>
            <div class="f"><span class="k">Signed up:</span><span class="v">\${toISTDate(p.created_at)}</span></div>
            <div class="f"><span class="k">Channels:</span><span class="v">\${channels}</span></div>
          </div>
          <div class="sched-tasks">
            <div class="stitle">Scheduled Tasks (\${tasks.length})</div>
            \${tasksHtml}
          </div>
        </div>
      </div>
      <div id="chat-log"></div>
    \`;

    document.getElementById('profile-toggle').addEventListener('click', () => {
      profileCollapsed = !profileCollapsed;
      const card = document.getElementById('profile-card');
      card.classList.toggle('collapsed');
      card.querySelector('.toggle').textContent = profileCollapsed ? '▸ show' : '▾ hide';
    });
  }

  // ── Chat Log ─────────────────────────────────────

  async function loadChats(userId) {
    // Initial load: get latest 100 messages in ASC order
    if (userId !== selectedUserId) return;
    try {
      const data = await api(\`/api/chats/\${encodeURIComponent(userId)}?limit=100\`);
      hasMoreOlder = data.hasMore;
      const chats = data.chats || [];
      if (chats.length > 0) {
        oldestTimestamp = chats[0].started_at;
        newestTimestamp = chats[chats.length - 1].started_at;
      }
      renderChatsInitial(chats);
    } catch (e) {
      console.error('Failed to load chats:', e);
    }
  }

  function renderChatsInitial(chats) {
    const log = document.getElementById('chat-log');
    if (!log) return;

    let html = '';

    // "Load earlier" button at top
    if (hasMoreOlder) {
      html += '<button id="load-earlier">\u2191 Load earlier messages</button>';
    }

    let lastDate = null;
    for (const c of chats) {
      const dateStr = toISTDate(c.started_at);
      if (dateStr !== lastDate) {
        html += \`<div class="date-sep"><span>\${dateStr}</span></div>\`;
        lastDate = dateStr;
      }
      html += renderTraceBubbles(c);
    }

    log.innerHTML = html;

    // Scroll to bottom (newest messages)
    log.scrollTop = log.scrollHeight;

    attachLoadEarlierHandler(log);
  }

  function attachLoadEarlierHandler(log) {
    const btn = log.querySelector('#load-earlier');
    if (btn) {
      btn.addEventListener('click', () => loadEarlierMessages());
    }
  }

  async function loadEarlierMessages() {
    if (!selectedUserId || !oldestTimestamp) return;
    const btn = document.getElementById('load-earlier');
    if (btn) btn.textContent = 'Loading\u2026';
    try {
      const data = await api(\`/api/chats/\${encodeURIComponent(selectedUserId)}?limit=100&before=\${encodeURIComponent(oldestTimestamp)}\`);
      hasMoreOlder = data.hasMore;
      const chats = data.chats || [];
      if (chats.length > 0) {
        oldestTimestamp = chats[0].started_at;
        prependChats(chats);
      } else {
        hasMoreOlder = false;
        if (btn) btn.remove();
      }
    } catch (e) {
      console.error('Failed to load earlier chats:', e);
      if (btn) btn.textContent = '\u2191 Load earlier messages';
    }
  }

  function prependChats(chats) {
    const log = document.getElementById('chat-log');
    if (!log) return;

    const prevScrollHeight = log.scrollHeight;

    // Build HTML for older messages
    let html = '';
    let lastDate = null;
    for (const c of chats) {
      const dateStr = toISTDate(c.started_at);
      if (dateStr !== lastDate) {
        html += \`<div class="date-sep"><span>\${dateStr}</span></div>\`;
        lastDate = dateStr;
      }
      html += renderTraceBubbles(c);
    }

    // Remove old "Load earlier" button, we'll re-add if needed
    const oldBtn = log.querySelector('#load-earlier');
    if (oldBtn) oldBtn.remove();

    // Check if the first existing date separator matches the last date of prepended messages
    // If so, remove the duplicate
    const firstDateSep = log.querySelector('.date-sep');
    if (firstDateSep && lastDate && firstDateSep.textContent.includes(lastDate)) {
      firstDateSep.remove();
    }

    // Prepend: new button + older messages
    let prependHtml = '';
    if (hasMoreOlder) {
      prependHtml += '<button id="load-earlier">Load earlier messages</button>';
    }
    prependHtml += html;

    log.insertAdjacentHTML('afterbegin', prependHtml);

    // Preserve scroll position
    const newScrollHeight = log.scrollHeight;
    log.scrollTop += (newScrollHeight - prevScrollHeight);

    attachLoadEarlierHandler(log);
  }

  function renderTraceBubbles(c) {
    const time = toISTTime(c.started_at);
    const isError = c.status === 'error' || c.status === 'timeout';
    let html = '<div class="bubble-pair">';

    // ── Trigger bubble (user message or scheduled task)
    if (c.trigger_text) {
      const isSched = c.trigger_type === 'scheduled_task';
      const bubbleClass = isSched ? 'bubble-sched' : 'bubble-user';
      const icon = isSched ? '⏰' : '👤';
      const label = isSched ? 'SCHEDULED TASK' : 'USER';
      html += \`<div class="bubble \${bubbleClass}">
        <div class="bubble-head">
          <span class="icon">\${icon}</span>
          <span class="label">\${label}</span>
          <span class="ts">\${time} IST</span>
        </div>
        <div class="bubble-body">\${esc(c.trigger_text)}</div>
      </div>\`;
    }

    // ── Response bubble
    if (isError) {
      const respTime = toISTTime(c.ended_at || c.started_at);
      const toolStr = c.tool_call_count > 0
        ? \`\${c.tool_call_count} tools\${c.tool_error_count > 0 ? ' (' + c.tool_error_count + ' err)' : ''}\`
        : '';
      html += \`<div class="bubble bubble-error">
        <div class="bubble-head">
          <span class="icon">❌</span>
          <span class="label" style="color:var(--red)">ERROR / \${c.status.toUpperCase()}</span>
          <span class="ts">\${respTime} IST</span>
          <span class="right-meta">
            \${c.duration_ms != null ? '<span>' + fmtDuration(c.duration_ms) + '</span>' : ''}
            \${toolStr ? '<span class="err-count">' + toolStr + '</span>' : ''}
          </span>
        </div>
        <div class="bubble-body error-text">\${esc(c.error || 'Unknown error')}</div>
        <div class="error-detail">
          <span>Tokens: \${fmtTokens(c.tokens_in_total)} in / \${fmtTokens(c.tokens_out_total)} out</span>
          <span class="trace-id">Trace ID: \${esc(c.trace_id)}</span>
        </div>
      </div>\`;
    } else if (c.final_output) {
      const respTime = toISTTime(c.ended_at || c.started_at);
      const toolStr = c.tool_call_count > 0
        ? c.tool_call_count + ' tools'
        : '';
      const errStr = c.tool_error_count > 0
        ? ' <span class="err-count">(' + c.tool_error_count + ' err)</span>'
        : '';
      html += \`<div class="bubble bubble-synth">
        <div class="bubble-head">
          <span class="icon">🤖</span>
          <span class="label">SYNTH</span>
          <span class="ts">\${respTime} IST</span>
          <span class="right-meta">
            \${c.duration_ms != null ? '<span>' + fmtDuration(c.duration_ms) + '</span>' : ''}
            \${toolStr ? '<span>' + toolStr + errStr + '</span>' : ''}
            <span class="status-ok">✅</span>
          </span>
        </div>
        <div class="bubble-body">\${esc(c.final_output)}</div>
      </div>\`;
    } else if (c.status === 'success') {
      const respTime = toISTTime(c.ended_at || c.started_at);
      html += \`<div class="bubble bubble-synth">
        <div class="bubble-head">
          <span class="icon">🤖</span>
          <span class="label">SYNTH</span>
          <span class="ts">\${respTime} IST</span>
          <span class="right-meta">
            \${c.duration_ms != null ? '<span>' + fmtDuration(c.duration_ms) + '</span>' : ''}
            <span class="status-ok">✅</span>
          </span>
        </div>
        <div class="bubble-body muted">(internal — no visible response sent)</div>
      </div>\`;
    }

    html += '</div>';
    return html;
  }

  // ── Auto-refresh for chats ───────────────────────

  async function refreshChats() {
    if (!selectedUserId || !newestTimestamp) return;
    try {
      const data = await api(\`/api/chats/\${encodeURIComponent(selectedUserId)}?limit=100&after=\${encodeURIComponent(newestTimestamp)}\`);
      const chats = data.chats || [];
      if (chats.length === 0) return;

      const log = document.getElementById('chat-log');
      if (!log) return;

      // Check if user is near bottom (auto-scroll territory)
      const isNearBottom = (log.scrollHeight - log.scrollTop - log.clientHeight) < 100;

      // Append new messages at the bottom
      let html = '';
      // Get the last displayed date to check for date separator
      const lastDateSeps = log.querySelectorAll('.date-sep');
      let lastDate = null;
      if (lastDateSeps.length > 0) {
        const lastSepText = lastDateSeps[lastDateSeps.length - 1].textContent;
        lastDate = lastSepText.trim();
      }

      for (const c of chats) {
        const dateStr = toISTDate(c.started_at);
        if (dateStr !== lastDate) {
          html += \`<div class="date-sep"><span>\${dateStr}</span></div>\`;
          lastDate = dateStr;
        }
        html += renderTraceBubbles(c);
      }

      log.insertAdjacentHTML('beforeend', html);

      // Update newest timestamp
      newestTimestamp = chats[chats.length - 1].started_at;

      // Auto-scroll only if user was near bottom
      if (isNearBottom) {
        log.scrollTop = log.scrollHeight;
      }
    } catch (e) { /* ignore */ }
  }

  // ── Search ───────────────────────────────────────

  document.getElementById('search-input').addEventListener('input', (e) => {
    searchFilter = e.target.value;
    renderUserList();
  });

  // ── Init & Polling ───────────────────────────────

  refreshStats();
  refreshUsers();

  setInterval(refreshStats, 10000);
  setInterval(refreshUsers, 10000);
  setInterval(refreshChats, 5000);
})();
</script>
</body>
</html>`;
