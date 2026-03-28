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

    CREATE TABLE IF NOT EXISTS user_channels (
      user_id TEXT NOT NULL REFERENCES users(id),
      channel_type TEXT NOT NULL,
      channel_user_id TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (user_id, channel_type)
    );
    CREATE INDEX IF NOT EXISTS idx_uc_lookup ON user_channels(channel_type, channel_user_id);

    CREATE TABLE IF NOT EXISTS usage_tracking (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      session_id TEXT,
      timestamp TEXT NOT NULL,
      tokens_in INTEGER DEFAULT 0,
      tokens_out INTEGER DEFAULT 0,
      model TEXT,
      cost_usd REAL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS auto_reply_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      pattern TEXT NOT NULL,
      response TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule_type TEXT NOT NULL,
      schedule_value TEXT NOT NULL,
      context_mode TEXT DEFAULT 'isolated',
      next_run TEXT,
      last_run TEXT,
      last_result TEXT,
      status TEXT DEFAULT 'active',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sched_next_run ON scheduled_tasks(next_run);
    CREATE INDEX IF NOT EXISTS idx_sched_status ON scheduled_tasks(status);
    CREATE INDEX IF NOT EXISTS idx_sched_user ON scheduled_tasks(user_id);

    CREATE TABLE IF NOT EXISTS task_run_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL,
      run_at TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      status TEXT NOT NULL,
      result TEXT,
      error TEXT,
      FOREIGN KEY (task_id) REFERENCES scheduled_tasks(id)
    );
    CREATE INDEX IF NOT EXISTS idx_task_run_logs ON task_run_logs(task_id, run_at);
  `);

  // Migration: Task execution tracking (2026-03-15)
  try {
    db.exec(
      `ALTER TABLE scheduled_tasks ADD COLUMN execution_status TEXT DEFAULT 'idle'`,
    );
  } catch {
    /* column exists */
  }
  try {
    db.exec(
      `ALTER TABLE scheduled_tasks ADD COLUMN dispatched_at TEXT`,
    );
  } catch {
    /* column exists */
  }
  try {
    db.exec(
      `ALTER TABLE scheduled_tasks ADD COLUMN attempt_count INTEGER DEFAULT 0`,
    );
  } catch {
    /* column exists */
  }
  try {
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_task_execution ON scheduled_tasks(status, execution_status, next_run)`,
    );
  } catch {
    /* index exists */
  }

  // Migration: Per-user timezone for scheduled tasks
  try {
    db.exec(
      `ALTER TABLE users ADD COLUMN timezone TEXT DEFAULT 'UTC'`,
    );
  } catch {
    /* column exists */
  }

  // Migration: User suspension (2026-03-19)
  try {
    db.exec(`ALTER TABLE users ADD COLUMN suspended_at TEXT`);
  } catch { /* column exists */ }
  try {
    db.exec(`ALTER TABLE users ADD COLUMN suspended_reason TEXT`);
  } catch { /* column exists */ }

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
  // Migration: telegram_message_ids for delete support
  try {
    db.exec(
      `ALTER TABLE admin_instructions ADD COLUMN telegram_message_ids TEXT`,
    );
  } catch {
    /* column exists */
  }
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
  timezone: string;
  suspended_at: string | null;
  suspended_reason: string | null;
}

export function createUser(id: string, email: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, email, status, created_at, updated_at) VALUES (?, ?, 'onboarding', ?, ?)`,
  ).run(id, email, now, now);
}

export function getUserById(id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
    | UserRow
    | undefined;
}

export function updateUserTimezone(userId: string, timezone: string): void {
  db.prepare('UPDATE users SET timezone = ? WHERE id = ?').run(timezone, userId);
}

export function suspendUser(id: string, reason?: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET suspended_at = ?, suspended_reason = ?, updated_at = ? WHERE id = ?'
  ).run(now, reason || null, now, id);
}

export function activateUser(id: string): void {
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE users SET suspended_at = NULL, suspended_reason = NULL, updated_at = ? WHERE id = ?'
  ).run(now, id);
}

export function getUserByEmail(email: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) as
    | UserRow
    | undefined;
}

export function getUserByTelegramId(
  telegramUserId: string,
): UserRow | undefined {
  return db
    .prepare('SELECT * FROM users WHERE telegram_user_id = ?')
    .get(telegramUserId) as UserRow | undefined;
}

export function updateUser(
  id: string,
  fields: Partial<Omit<UserRow, 'id' | 'created_at'>>,
): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(fields)) {
    sets.push(`${key} = ?`);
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

export function createLinkToken(
  token: string,
  userId: string,
  expiresAt: string,
): void {
  db.prepare(
    'INSERT INTO link_tokens (token, user_id, expires_at) VALUES (?, ?, ?)',
  ).run(token, userId, expiresAt);
}

export function consumeLinkToken(token: string): UserRow | undefined {
  const row = db
    .prepare(
      `SELECT lt.user_id, lt.used, lt.expires_at FROM link_tokens lt WHERE lt.token = ?`,
    )
    .get(token) as
    | { user_id: string; used: number; expires_at: string }
    | undefined;

  if (!row) return undefined;
  if (row.used) return undefined;
  if (new Date(row.expires_at) < new Date()) return undefined;

  db.prepare('UPDATE link_tokens SET used = 1 WHERE token = ?').run(token);
  return getUserById(row.user_id);
}

export function getNextAvailablePort(startPort: number): number {
  const row = db
    .prepare(
      'SELECT MAX(container_port) as max_port FROM users WHERE container_port IS NOT NULL',
    )
    .get() as { max_port: number | null };
  return row.max_port ? row.max_port + 1 : startPort;
}

// ─── User Channel Linking ───

export function getUserByChannelId(
  channelType: string,
  channelUserId: string,
): UserRow | undefined {
  const row = db
    .prepare(
      'SELECT user_id FROM user_channels WHERE channel_type = ? AND channel_user_id = ?',
    )
    .get(channelType, channelUserId) as { user_id: string } | undefined;
  if (!row) return undefined;
  return getUserById(row.user_id);
}

export function linkUserChannel(
  userId: string,
  channelType: string,
  channelUserId: string,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO user_channels (user_id, channel_type, channel_user_id, linked_at) VALUES (?, ?, ?, ?)`,
  ).run(userId, channelType, channelUserId, now);
}

export function getUserChannels(
  userId: string,
): { channel_type: string; channel_user_id: string; linked_at: string }[] {
  return db
    .prepare(
      'SELECT channel_type, channel_user_id, linked_at FROM user_channels WHERE user_id = ?',
    )
    .all(userId) as {
    channel_type: string;
    channel_user_id: string;
    linked_at: string;
  }[];
}

export function unlinkUserChannel(userId: string, channelType: string): void {
  db.prepare(
    'DELETE FROM user_channels WHERE user_id = ? AND channel_type = ?',
  ).run(userId, channelType);
}

// ─── Usage Tracking ───

export function trackUsage(
  userId: string,
  sessionId: string | null,
  tokensIn: number,
  tokensOut: number,
  model: string,
  costUsd: number,
): void {
  db.prepare(
    `INSERT INTO usage_tracking (user_id, session_id, timestamp, tokens_in, tokens_out, model, cost_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    userId,
    sessionId,
    new Date().toISOString(),
    tokensIn,
    tokensOut,
    model,
    costUsd,
  );
}

export function getUserUsage(userId: string): {
  today: { tokens_in: number; tokens_out: number; cost_usd: number };
  week: { tokens_in: number; tokens_out: number; cost_usd: number };
  month: { tokens_in: number; tokens_out: number; cost_usd: number };
  all_time: { tokens_in: number; tokens_out: number; cost_usd: number };
} {
  const aggregate = (since: string) => {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(tokens_in), 0) as tokens_in, COALESCE(SUM(tokens_out), 0) as tokens_out, COALESCE(SUM(cost_usd), 0) as cost_usd
       FROM usage_tracking WHERE user_id = ? AND timestamp >= ?`,
      )
      .get(userId, since) as {
      tokens_in: number;
      tokens_out: number;
      cost_usd: number;
    };
    return row;
  };

  const now = new Date();
  const today = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).toISOString();
  const week = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const month = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

  return {
    today: aggregate(today),
    week: aggregate(week),
    month: aggregate(month),
    all_time: aggregate('1970-01-01T00:00:00.000Z'),
  };
}

// ─── Auto-Reply Rules ───

export function getAutoReplyRules(
  userId: string,
): { id: number; pattern: string; response: string; enabled: number }[] {
  return db
    .prepare(
      'SELECT id, pattern, response, enabled FROM auto_reply_rules WHERE user_id = ? AND enabled = 1',
    )
    .all(userId) as {
    id: number;
    pattern: string;
    response: string;
    enabled: number;
  }[];
}

export function createAutoReplyRule(
  userId: string,
  pattern: string,
  response: string,
): void {
  db.prepare(
    'INSERT INTO auto_reply_rules (user_id, pattern, response, created_at) VALUES (?, ?, ?, ?)',
  ).run(userId, pattern, response, new Date().toISOString());
}

// ─── Scheduled Tasks ───

export interface GatewayScheduledTask {
  id: string;
  user_id: string;
  prompt: string;
  schedule_type: string;
  schedule_value: string;
  context_mode: string;
  next_run: string | null;
  last_run: string | null;
  last_result: string | null;
  status: string;
  created_at: string;
  execution_status: string;
  dispatched_at: string | null;
  attempt_count: number;
}

export interface GatewayTaskRunLog {
  task_id: string;
  run_at: string;
  duration_ms: number;
  status: string;
  result: string | null;
  error: string | null;
}

export function createScheduledTask(task: GatewayScheduledTask): void {
  db.prepare(
    `INSERT INTO scheduled_tasks (id, user_id, prompt, schedule_type, schedule_value, context_mode, next_run, last_run, last_result, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    task.id,
    task.user_id,
    task.prompt,
    task.schedule_type,
    task.schedule_value,
    task.context_mode,
    task.next_run,
    task.last_run,
    task.last_result,
    task.status,
    task.created_at,
  );
}

export function getScheduledTaskById(
  id: string,
): GatewayScheduledTask | undefined {
  return db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
    | GatewayScheduledTask
    | undefined;
}

export function getScheduledTasksForUser(
  userId: string,
): GatewayScheduledTask[] {
  return db
    .prepare('SELECT * FROM scheduled_tasks WHERE user_id = ?')
    .all(userId) as GatewayScheduledTask[];
}

export function getDueScheduledTasks(): GatewayScheduledTask[] {
  const now = new Date().toISOString();
  return db
    .prepare(
      `SELECT * FROM scheduled_tasks
       WHERE status = 'active'
         AND execution_status = 'idle'
         AND next_run IS NOT NULL
         AND next_run <= ?
       ORDER BY next_run`,
    )
    .all(now) as GatewayScheduledTask[];
}

export function updateScheduledTask(
  id: string,
  updates: Partial<
    Pick<GatewayScheduledTask, 'status' | 'next_run' | 'last_run' | 'last_result' | 'execution_status' | 'dispatched_at' | 'attempt_count'>
  >,
): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(updates)) {
    sets.push(`${key} = ?`);
    values.push(value);
  }
  if (sets.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE scheduled_tasks SET ${sets.join(', ')} WHERE id = ?`).run(
    ...values,
  );
}

export function updateScheduledTaskAfterRun(
  id: string,
  nextRun: string | null,
  lastResult: string | null,
): void {
  const now = new Date().toISOString();
  // If next_run is null (once-tasks), auto-complete
  const status = nextRun === null ? 'completed' : 'active';
  db.prepare(
    `UPDATE scheduled_tasks SET next_run = ?, last_run = ?, last_result = ?, status = ? WHERE id = ?`,
  ).run(nextRun, now, lastResult, status, id);
}

export function deleteScheduledTask(id: string): void {
  db.prepare('DELETE FROM task_run_logs WHERE task_id = ?').run(id);
  db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
}

export function logScheduledTaskRun(log: GatewayTaskRunLog): void {
  db.prepare(
    `INSERT INTO task_run_logs (task_id, run_at, duration_ms, status, result, error) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(log.task_id, log.run_at, log.duration_ms, log.status, log.result, log.error);
}

export function claimTask(id: string): boolean {
  const result = db
    .prepare(
      `UPDATE scheduled_tasks SET execution_status = 'claimed', dispatched_at = ? WHERE id = ? AND execution_status = 'idle'`,
    )
    .run(new Date().toISOString(), id);
  return result.changes > 0;
}

export function setTaskRunning(id: string): void {
  db.prepare(
    `UPDATE scheduled_tasks SET execution_status = 'running' WHERE id = ?`,
  ).run(id);
}

export function completeTask(
  id: string,
  nextRun: string | null,
  lastResult: string,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE scheduled_tasks SET execution_status = 'idle', dispatched_at = NULL, next_run = ?, last_run = ?, last_result = ?, attempt_count = 0, status = CASE WHEN ? IS NULL THEN 'completed' ELSE status END WHERE id = ?`,
  ).run(nextRun, now, lastResult, nextRun, id);
}

export function failTask(
  id: string,
  error: string,
  maxAttempts: number,
  nextRun?: string | null,
): void {
  const task = getScheduledTaskById(id);
  if (!task) return;
  const attempts = (task.attempt_count || 0) + 1;
  if (attempts >= maxAttempts) {
    db.prepare(
      `UPDATE scheduled_tasks SET status = 'paused', execution_status = 'idle', dispatched_at = NULL, attempt_count = ?, last_result = ?, next_run = COALESCE(?, next_run) WHERE id = ?`,
    ).run(attempts, `Paused after ${attempts} failures: ${error}`, nextRun ?? null, id);
  } else {
    // Apply exponential backoff: delay retry by 5min * 2^(attempts-1)
    // Attempt 1 → 5 min, Attempt 2 → 10 min, Attempt 3+ → capped at 30 min
    const backoffMs = Math.min(5 * 60 * 1000 * Math.pow(2, attempts - 1), 30 * 60 * 1000);
    const backoffRun = new Date(Date.now() + backoffMs).toISOString();
    // Use the later of: computed next cron tick OR backoff delay
    const effectiveNextRun = nextRun && nextRun > backoffRun ? nextRun : backoffRun;
    db.prepare(
      `UPDATE scheduled_tasks SET execution_status = 'idle', dispatched_at = NULL, attempt_count = ?, next_run = ? WHERE id = ?`,
    ).run(attempts, effectiveNextRun, id);
  }
}

export function getStaleDispatchedTasks(
  cutoffIso: string,
): GatewayScheduledTask[] {
  return db
    .prepare(
      `SELECT * FROM scheduled_tasks WHERE execution_status IN ('claimed', 'running') AND dispatched_at IS NOT NULL AND dispatched_at < ?`,
    )
    .all(cutoffIso) as GatewayScheduledTask[];
}

export function resetAllDispatchedTasks(): number {
  const result = db
    .prepare(
      `UPDATE scheduled_tasks SET execution_status = 'idle', dispatched_at = NULL WHERE execution_status IN ('claimed', 'running')`,
    )
    .run();
  return result.changes;
}

// ─── Admin Helpers ───

export function getAllUsers(): UserRow[] {
  return db.prepare('SELECT * FROM users').all() as UserRow[];
}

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
  telegram_message_ids: string | null;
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

export function createAdminInstruction(instr: Omit<AdminInstruction, 'result' | 'edited_result' | 'error_message' | 'completed_at' | 'resolved_at' | 'telegram_message_ids'>): void {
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

export function updateAdminInstruction(id: string, updates: Partial<Pick<AdminInstruction, 'status' | 'result' | 'edited_result' | 'error_message' | 'completed_at' | 'resolved_at' | 'trace_id' | 'telegram_message_ids'>>): void {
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
