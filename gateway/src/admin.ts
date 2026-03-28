/**
 * Admin Control UI API
 *
 * Protected endpoints for system monitoring and management.
 * All routes require ADMIN_API_TOKEN in Authorization header.
 */

import type { Express, Request, Response, NextFunction } from 'express';
import { ADMIN_API_TOKEN, X_BOT_USER_ID } from './config.js';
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
import { findRunningContainers } from './containers.js';
import { getLoadedPlugins } from './plugins/loader.js';
import { getHealthStatus } from './health.js';
import { getTraceDb, getTraceTimeline, toIST, createTrace } from './trace.js';
import { ENABLE_TRACE_OBSERVABILITY } from './config.js';
import type { ChannelManager } from './channels/index.js';
import { sendTelegramMessage, sendTelegramMessageWithIds, deleteTelegramMessage } from './bot.js';
import crypto from 'crypto';
import { spawnSync } from 'child_process';

function adminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!ADMIN_API_TOKEN || token !== ADMIN_API_TOKEN) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

/**
 * Register admin API routes.
 */
export function registerAdminRoutes(
  app: Express,
  channelManager: ChannelManager | null,
  userQueue?: { sendMessage: (userId: string, text: string, channelType?: string, isScheduledTask?: boolean, triggerType?: string, externalTraceId?: string) => void },
): void {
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

  app.get('/api/admin/containers', adminAuth, (_req, res) => {
    const containers = findRunningContainers();
    res.json({ containers });
  });

  app.get('/api/admin/channels', adminAuth, (_req, res) => {
    if (!channelManager) {
      res.json({ channels: [], enabled: false });
      return;
    }
    res.json({ channels: channelManager.getStatus(), enabled: true });
  });

  app.get('/api/admin/plugins', adminAuth, (_req, res) => {
    res.json({ plugins: getLoadedPlugins() });
  });

  app.get('/api/admin/health', adminAuth, (_req, res) => {
    res.json({ channels: getHealthStatus() });
  });

  app.get('/api/admin/dashboard', adminAuth, (_req, res) => {
    const users = getAllUsers();
    const containers = findRunningContainers();
    const channels = channelManager?.getStatus() || [];
    const plugins = getLoadedPlugins();
    const health = getHealthStatus();

    res.json({
      users: {
        total: users.length,
        active: users.filter((u) => u.status === 'active').length,
      },
      containers: { running: containers.length },
      channels: {
        total: channels.length,
        connected: channels.filter((c) => c.connected).length,
      },
      plugins: { loaded: plugins.length },
      health,
    });
  });

  app.patch('/api/admin/users/:id/status', adminAuth, (req, res) => {
    const { action, reason } = req.body;
    const adminEmail = req.body.adminEmail || 'unknown';

    if (!action || !['suspend', 'activate'].includes(action)) {
      res.status(400).json({ error: 'Invalid action. Use "suspend" or "activate"' });
      return;
    }

    const user = getUserById(String(req.params.id));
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

  // ─── Trace Observability API ───

  app.get('/api/admin/obs/traces', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db || !ENABLE_TRACE_OBSERVABILITY) {
      res.json({ traces: [], enabled: false });
      return;
    }
    const userId = req.query.userId as string | undefined;
    const status = req.query.status as string | undefined;
    const since = req.query.since as string | undefined;
    const until = req.query.until as string | undefined;
    const limit = parseInt(String(req.query.limit || '50'), 10);

    let sql = 'SELECT * FROM traces WHERE 1=1';
    const params: unknown[] = [];
    if (userId) { sql += ' AND user_id = ?'; params.push(userId); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    if (since) { sql += ' AND started_at >= ?'; params.push(since); }
    if (until) { sql += ' AND started_at <= ?'; params.push(until); }
    sql += ' ORDER BY started_at DESC LIMIT ?';
    params.push(limit);

    const traces = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    // Add IST and user email
    const enriched = traces.map((t) => {
      const user = getUserById(t.user_id as string);
      return {
        ...t,
        user_email: user?.email || null,
        started_ist: t.started_at ? toIST(t.started_at as string) : null,
        ended_ist: t.ended_at ? toIST(t.ended_at as string) : null,
      };
    });
    res.json({ traces: enriched });
  });

  app.get('/api/admin/obs/traces/:traceId', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.status(503).json({ error: 'Trace DB not initialized' }); return; }
    const trace = db.prepare('SELECT * FROM traces WHERE trace_id = ?').get(req.params.traceId) as Record<string, unknown> | undefined;
    if (!trace) { res.status(404).json({ error: 'Trace not found' }); return; }
    const user = getUserById(trace.user_id as string);
    res.json({
      ...trace,
      user_email: user?.email || null,
      started_ist: trace.started_at ? toIST(trace.started_at as string) : null,
      ended_ist: trace.ended_at ? toIST(trace.ended_at as string) : null,
    });
  });

  app.get('/api/admin/obs/traces/:traceId/timeline', adminAuth, (req, res) => {
    const result = getTraceTimeline(String(req.params.traceId));
    if (!result) { res.status(404).json({ error: 'Trace not found' }); return; }
    const user = getUserById(result.trace.user_id as string);
    result.trace.user_email = user?.email || null;
    res.json(result);
  });

  app.get('/api/admin/obs/spans', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ spans: [] }); return; }
    const type = req.query.type as string | undefined;
    const name = req.query.name as string | undefined;
    const status = req.query.status as string | undefined;
    const since = req.query.since as string | undefined;
    const limit = parseInt(String(req.query.limit || '50'), 10);

    let sql = 'SELECT * FROM spans WHERE 1=1';
    const params: unknown[] = [];
    if (type) { sql += ' AND span_type = ?'; params.push(type); }
    if (name) { sql += ' AND name = ?'; params.push(name); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    if (since) { sql += ' AND started_at >= ?'; params.push(since); }
    sql += ' ORDER BY started_at DESC LIMIT ?';
    params.push(limit);

    res.json({ spans: db.prepare(sql).all(...params) });
  });

  app.get('/api/admin/obs/users/:userId/recent', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ traces: [] }); return; }
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const traces = db.prepare(
      'SELECT * FROM traces WHERE user_id = ? ORDER BY started_at DESC LIMIT ?',
    ).all(req.params.userId, limit);
    res.json({ traces });
  });

  app.get('/api/admin/obs/tools/stats', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ tools: [] }); return; }
    const since = req.query.since as string | undefined;
    let sql = `SELECT name, COUNT(*) as count,
      SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) as errors,
      AVG(duration_ms) as avg_duration_ms,
      MAX(duration_ms) as max_duration_ms
      FROM spans WHERE span_type = 'tool_call'`;
    const params: unknown[] = [];
    if (since) { sql += ' AND started_at >= ?'; params.push(since); }
    sql += ' GROUP BY name ORDER BY count DESC';
    res.json({ tools: db.prepare(sql).all(...params) });
  });

  app.get('/api/admin/obs/tools/:toolName/errors', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ errors: [] }); return; }
    const since = req.query.since as string | undefined;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    let sql = `SELECT * FROM spans WHERE span_type = 'tool_call' AND name = ? AND status = 'error'`;
    const params: unknown[] = [req.params.toolName];
    if (since) { sql += ' AND started_at >= ?'; params.push(since); }
    sql += ' ORDER BY started_at DESC LIMIT ?';
    params.push(limit);
    res.json({ errors: db.prepare(sql).all(...params) });
  });

  app.get('/api/admin/obs/health', adminAuth, (_req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ enabled: false }); return; }
    const oneHourAgo = new Date(Date.now() - 3600000).toISOString();
    const recentTraces = db.prepare(
      'SELECT COUNT(*) as count FROM traces WHERE started_at >= ?',
    ).get(oneHourAgo) as { count: number };
    const activeTraces = db.prepare(
      "SELECT COUNT(*) as count FROM traces WHERE status = 'active'",
    ).get() as { count: number };
    const errorTraces = db.prepare(
      `SELECT COUNT(*) as count FROM traces WHERE status IN ('error', 'timeout') AND started_at >= ?`,
    ).get(oneHourAgo) as { count: number };
    res.json({
      enabled: true,
      traces_last_hour: recentTraces.count,
      active_traces: activeTraces.count,
      errors_last_hour: errorTraces.count,
    });
  });

  app.get('/api/admin/obs/search', adminAuth, (req, res) => {
    const db = getTraceDb();
    if (!db) { res.json({ results: [] }); return; }
    const q = req.query.q as string;
    if (!q) { res.status(400).json({ error: 'Missing q parameter' }); return; }
    const since = req.query.since as string | undefined;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const pattern = `%${q}%`;

    // Search across traces, spans, and events
    let traceSql = `SELECT 'trace' as source, trace_id, user_id, trigger_text as text, started_at as ts
      FROM traces WHERE (trigger_text LIKE ? OR error LIKE ? OR final_output LIKE ?)`;
    const traceParams: unknown[] = [pattern, pattern, pattern];
    if (since) { traceSql += ' AND started_at >= ?'; traceParams.push(since); }
    traceSql += ' ORDER BY started_at DESC LIMIT ?';
    traceParams.push(limit);

    let spanSql = `SELECT 'span' as source, trace_id, span_id, name as text, started_at as ts
      FROM spans WHERE (input LIKE ? OR output LIKE ? OR error LIKE ?)`;
    const spanParams: unknown[] = [pattern, pattern, pattern];
    if (since) { spanSql += ' AND started_at >= ?'; spanParams.push(since); }
    spanSql += ' ORDER BY started_at DESC LIMIT ?';
    spanParams.push(limit);

    let eventSql = `SELECT 'event' as source, trace_id, span_id, message as text, timestamp as ts
      FROM trace_events WHERE (message LIKE ? OR data LIKE ?)`;
    const eventParams: unknown[] = [pattern, pattern];
    if (since) { eventSql += ' AND timestamp >= ?'; eventParams.push(since); }
    eventSql += ' ORDER BY timestamp DESC LIMIT ?';
    eventParams.push(limit);

    const traces = db.prepare(traceSql).all(...traceParams);
    const spans = db.prepare(spanSql).all(...spanParams);
    const events = db.prepare(eventSql).all(...eventParams);

    res.json({ results: [...traces, ...spans, ...events] });
  });

  // ─── Admin Instruction Endpoints ───

  app.post('/api/admin/instruct', adminAuth, (req, res) => {
    const { userId, instruction, adminEmail, mode } = req.body;
    if (!userId || !instruction || !adminEmail) {
      res.status(400).json({ error: 'Missing userId, instruction, or adminEmail' });
      return;
    }

    const user = getUserById(userId);
    if (!user) { res.status(404).json({ error: 'User not found' }); return; }

    if (user.suspended_at) {
      console.log(`[access-gate] BLOCKED admin instruction for suspended user ${user.id.slice(0, 8)} — use direct mode`);
      res.status(400).json({ error: 'User is suspended. Use direct message mode instead.', code: 'USER_SUSPENDED' });
      return;
    }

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
      console.log(`[admin-instruct] Dispatching to userQueue for ${userId.slice(0, 8)}, trace=${traceId}`);
      userQueue.sendMessage(userId, instruction, 'telegram', false, 'admin_instruction', traceId);
    } else {
      console.error(`[admin-instruct] userQueue is undefined! Cannot dispatch instruction.`);
    }

    res.json({ instructionId, traceId });
  });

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

      // Strip internal tags (same as normal output path)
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

      // Send to user's Telegram and store message IDs for deletion
      const user = getUserById(instr.user_id);
      if (user?.telegram_user_id) {
        try {
          const messageIds = await sendTelegramMessageWithIds(user.telegram_user_id, message);
          updateAdminInstruction(instructionId, {
            telegram_message_ids: JSON.stringify(messageIds),
          });
          res.json({ sent: true, messageIds });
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

  app.get('/api/admin/instruction/:id', adminAuth, (req, res) => {
    const instr = getAdminInstruction(String(req.params.id));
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

  app.get('/api/admin/instructions', adminAuth, (req, res) => {
    const userId = req.query.userId as string | undefined;
    const status = req.query.status as string | undefined;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const instructions = listAdminInstructions({ userId, status, limit });
    res.json({ instructions });
  });

  app.post('/api/admin/cancel-instruction', adminAuth, (req, res) => {
    const { instructionId } = req.body;
    if (!instructionId) {
      res.status(400).json({ error: 'Missing instructionId' });
      return;
    }

    const instr = getAdminInstruction(instructionId);
    if (!instr) { res.status(404).json({ error: 'Instruction not found' }); return; }
    if (instr.status !== 'executing') {
      res.status(400).json({ error: `Cannot cancel instruction with status: ${instr.status}` });
      return;
    }

    // Kill any running containers for this user
    const userIdPrefix = instr.user_id.slice(0, 8);
    const containers = findRunningContainers().filter(c => c.containerName.includes(userIdPrefix));
    for (const c of containers) {
      try {
        spawnSync('docker', ['kill', c.containerName], { stdio: 'ignore' });
        console.log(`[admin-cancel] Killed container ${c.containerName}`);
      } catch { /* ignore */ }
    }

    const now = new Date().toISOString();
    updateAdminInstruction(instructionId, {
      status: 'error',
      error_message: 'Cancelled by admin',
      completed_at: now,
      resolved_at: now,
    });

    res.json({ cancelled: true, containersKilled: containers.length });
  });

  app.post('/api/admin/delete-message', adminAuth, async (req, res) => {
    const { instructionId } = req.body;
    if (!instructionId) {
      res.status(400).json({ error: 'Missing instructionId' });
      return;
    }

    const instr = getAdminInstruction(instructionId);
    if (!instr) { res.status(404).json({ error: 'Instruction not found' }); return; }
    if (instr.status !== 'approved') {
      res.status(400).json({ error: 'Can only delete approved (sent) messages' });
      return;
    }
    if (!instr.telegram_message_ids) {
      res.status(400).json({ error: 'No Telegram message IDs stored for this instruction' });
      return;
    }

    const user = getUserById(instr.user_id);
    if (!user?.telegram_user_id) {
      res.status(400).json({ error: 'User has no Telegram ID' });
      return;
    }

    const messageIds: number[] = JSON.parse(instr.telegram_message_ids);
    let deleted = 0;
    for (const msgId of messageIds) {
      const ok = await deleteTelegramMessage(user.telegram_user_id, msgId);
      if (ok) deleted++;
    }

    updateAdminInstruction(instructionId, {
      status: 'deleted' as any,
      resolved_at: new Date().toISOString(),
    });

    res.json({ deleted, total: messageIds.length });
  });
}
