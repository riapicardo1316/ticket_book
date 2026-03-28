/**
 * Trace Observability System
 *
 * Replaces the old flat events/turns model with a trace → span → event hierarchy.
 * All writes are fire-and-forget via a 100ms batched write buffer.
 * Gated behind ENABLE_TRACE_OBSERVABILITY feature flag.
 */

import Database from 'better-sqlite3';
import path from 'path';
import { DATA_DIR } from './containers.js';
import {
  ENABLE_TRACE_OBSERVABILITY,
  TRACE_RETENTION_DAYS,
} from './config.js';

let db: Database.Database;

// ─── ID Generators ───

export function generateTraceId(): string {
  return `tr-${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function generateSpanId(): string {
  return `sp-${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 6)}`;
}

// ─── IST Utility ───

export function toIST(isoUtc: string): string {
  return new Date(isoUtc).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

// ─── Write Buffer (100ms batched transactions) ───

let pendingWrites: (() => void)[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function queueWrite(fn: () => void): void {
  pendingWrites.push(fn);
  if (!flushTimer) {
    flushTimer = setTimeout(flushWrites, 100);
  }
}

function flushWrites(): void {
  flushTimer = null;
  if (pendingWrites.length === 0) return;
  const batch = pendingWrites;
  pendingWrites = [];
  try {
    db.transaction(() => {
      for (const fn of batch) fn();
    })();
  } catch (err) {
    console.warn('Trace flush error:', err);
  }
}

// ─── Prepared Statements (lazy) ───

let stmts: {
  insertTrace: Database.Statement;
  endTrace: Database.Statement;
  insertSpan: Database.Statement;
  endSpan: Database.Statement;
  insertEvent: Database.Statement;
  getTrace: Database.Statement;
  getTraceSpans: Database.Statement;
  getTraceEvents: Database.Statement;
} | null = null;

function getStmts() {
  if (!stmts) {
    stmts = {
      insertTrace: db.prepare(`
        INSERT INTO traces (trace_id, user_id, session_id, trigger_type, trigger_text, started_at, status, metadata)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
      `),
      endTrace: db.prepare(`
        UPDATE traces SET ended_at = ?, duration_ms = ?, status = ?, error = ?,
          tokens_in_total = COALESCE(?, tokens_in_total), tokens_out_total = COALESCE(?, tokens_out_total),
          tool_call_count = COALESCE(?, tool_call_count), tool_error_count = COALESCE(?, tool_error_count),
          final_output = ? WHERE trace_id = ?
      `),
      insertSpan: db.prepare(`
        INSERT INTO spans (span_id, trace_id, parent_span_id, span_type, name, started_at, status, input, metadata)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `),
      endSpan: db.prepare(`
        UPDATE spans SET ended_at = ?, duration_ms = ?, status = ?, output = ?, error = ?,
          metadata = COALESCE(?, metadata) WHERE span_id = ?
      `),
      insertEvent: db.prepare(`
        INSERT INTO trace_events (trace_id, span_id, timestamp, event_type, level, message, data)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getTrace: db.prepare(`SELECT * FROM traces WHERE trace_id = ?`),
      getTraceSpans: db.prepare(
        `SELECT * FROM spans WHERE trace_id = ? ORDER BY started_at`,
      ),
      getTraceEvents: db.prepare(
        `SELECT * FROM trace_events WHERE trace_id = ? ORDER BY timestamp`,
      ),
    };
  }
  return stmts;
}

// ─── Schema ───

const SCHEMA = `
CREATE TABLE IF NOT EXISTS traces (
  trace_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  trigger_type TEXT NOT NULL,
  trigger_text TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  status TEXT DEFAULT 'active',
  error TEXT,
  tokens_in_total INTEGER DEFAULT 0,
  tokens_out_total INTEGER DEFAULT 0,
  tool_call_count INTEGER DEFAULT 0,
  tool_error_count INTEGER DEFAULT 0,
  final_output TEXT,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL REFERENCES traces(trace_id),
  parent_span_id TEXT,
  span_type TEXT NOT NULL,
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER,
  status TEXT DEFAULT 'active',
  input TEXT,
  output TEXT,
  error TEXT,
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS trace_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trace_id TEXT NOT NULL REFERENCES traces(trace_id),
  span_id TEXT,
  timestamp TEXT NOT NULL,
  event_type TEXT NOT NULL,
  level TEXT DEFAULT 'info',
  message TEXT,
  data TEXT
);

CREATE INDEX IF NOT EXISTS idx_traces_user_time ON traces(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_traces_status ON traces(status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_spans_trace ON spans(trace_id, started_at);
CREATE INDEX IF NOT EXISTS idx_spans_type ON spans(span_type, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_spans_name_status ON spans(name, status);
CREATE INDEX IF NOT EXISTS idx_tevents_trace ON trace_events(trace_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_tevents_type ON trace_events(event_type, timestamp DESC);

CREATE VIEW IF NOT EXISTS v_traces_ist AS
  SELECT *, datetime(started_at, '+5 hours', '+30 minutes') AS started_ist,
    datetime(ended_at, '+5 hours', '+30 minutes') AS ended_ist FROM traces;

CREATE VIEW IF NOT EXISTS v_spans_ist AS
  SELECT *, datetime(started_at, '+5 hours', '+30 minutes') AS started_ist FROM spans;

CREATE VIEW IF NOT EXISTS v_trace_events_ist AS
  SELECT *, datetime(timestamp, '+5 hours', '+30 minutes') AS ts_ist FROM trace_events;
`;

// ─── Init ───

export function initTraceDb(): void {
  if (!ENABLE_TRACE_OBSERVABILITY) {
    console.log('Trace observability disabled (ENABLE_TRACE_OBSERVABILITY=false)');
    return;
  }

  const dbPath = path.join(DATA_DIR, 'observability.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(SCHEMA);
  console.log('Trace observability initialized');
}

/** Expose the DB instance for the CLI and admin API */
export function getTraceDb(): Database.Database | null {
  return db || null;
}

// ─── Public API ───

export function createTrace(
  userId: string,
  triggerType: string,
  triggerText?: string,
  metadata?: Record<string, unknown>,
): string | null {
  if (!ENABLE_TRACE_OBSERVABILITY) return null;
  const traceId = generateTraceId();
  const now = new Date().toISOString();
  queueWrite(() => {
    try {
      getStmts().insertTrace.run(
        traceId,
        userId,
        null,
        triggerType,
        triggerText?.slice(0, 2000) ?? null,
        now,
        metadata ? JSON.stringify(metadata) : null,
      );
    } catch (err) {
      console.warn('createTrace error:', err);
    }
  });
  return traceId;
}

export function endTrace(
  traceId: string | null,
  status: 'success' | 'error' | 'timeout',
  opts?: {
    finalOutput?: string;
    error?: string;
    tokensIn?: number;
    tokensOut?: number;
    toolCallCount?: number;
    toolErrorCount?: number;
  },
): void {
  if (!ENABLE_TRACE_OBSERVABILITY || !traceId) return;
  const now = new Date().toISOString();
  queueWrite(() => {
    try {
      // Compute duration from started_at
      const trace = getStmts().getTrace.get(traceId) as
        | { started_at: string }
        | undefined;
      const durationMs = trace
        ? Date.now() - new Date(trace.started_at).getTime()
        : null;
      getStmts().endTrace.run(
        now,
        durationMs,
        status,
        opts?.error?.slice(0, 2000) ?? null,
        opts?.tokensIn ?? null,
        opts?.tokensOut ?? null,
        opts?.toolCallCount ?? null,
        opts?.toolErrorCount ?? null,
        opts?.finalOutput?.slice(0, 5000) ?? null,
        traceId,
      );
    } catch (err) {
      console.warn('endTrace error:', err);
    }
  });
}

export function startSpan(
  traceId: string | null,
  parentSpanId: string | null | undefined,
  spanType: string,
  name: string,
  input?: string,
  metadata?: Record<string, unknown>,
): string | null {
  if (!ENABLE_TRACE_OBSERVABILITY || !traceId) return null;
  const spanId = generateSpanId();
  const now = new Date().toISOString();
  queueWrite(() => {
    try {
      getStmts().insertSpan.run(
        spanId,
        traceId,
        parentSpanId ?? null,
        spanType,
        name,
        now,
        input?.slice(0, 2000) ?? null,
        metadata ? JSON.stringify(metadata) : null,
      );
    } catch (err) {
      console.warn('startSpan error:', err);
    }
  });
  return spanId;
}

export function endSpan(
  spanId: string | null,
  status: 'success' | 'error',
  output?: string,
  error?: string,
  metadata?: Record<string, unknown>,
): void {
  if (!ENABLE_TRACE_OBSERVABILITY || !spanId) return;
  const now = new Date().toISOString();
  queueWrite(() => {
    try {
      // Compute duration from started_at
      const span = db
        .prepare('SELECT started_at FROM spans WHERE span_id = ?')
        .get(spanId) as { started_at: string } | undefined;
      const durationMs = span
        ? Date.now() - new Date(span.started_at).getTime()
        : null;
      getStmts().endSpan.run(
        now,
        durationMs,
        status,
        output?.slice(0, 2000) ?? null,
        error?.slice(0, 2000) ?? null,
        metadata ? JSON.stringify(metadata) : null,
        spanId,
      );
    } catch (err) {
      console.warn('endSpan error:', err);
    }
  });
}

export function addTraceEvent(
  traceId: string | null,
  spanId: string | null | undefined,
  eventType: string,
  level: 'info' | 'warn' | 'error',
  message?: string,
  data?: string,
): void {
  if (!ENABLE_TRACE_OBSERVABILITY || !traceId) return;
  const now = new Date().toISOString();
  queueWrite(() => {
    try {
      getStmts().insertEvent.run(
        traceId,
        spanId ?? null,
        now,
        eventType,
        level,
        message?.slice(0, 5000) ?? null,
        data?.slice(0, 5000) ?? null,
      );
    } catch (err) {
      console.warn('addTraceEvent error:', err);
    }
  });
}

// ─── Timeline Query ───

interface TimelineNode {
  type: 'span' | 'event';
  span_id?: string;
  name?: string;
  event_type?: string;
  started_at?: string;
  started_ist?: string;
  timestamp?: string;
  ts_ist?: string;
  ended_at?: string;
  duration_ms?: number;
  status?: string;
  input?: string;
  output?: string;
  error?: string;
  level?: string;
  message?: string;
  data?: string;
  children?: TimelineNode[];
}

export function getTraceTimeline(traceId: string): {
  trace: Record<string, unknown>;
  timeline: TimelineNode[];
} | null {
  if (!db) return null;

  const trace = getStmts().getTrace.get(traceId) as
    | Record<string, unknown>
    | undefined;
  if (!trace) return null;

  const spans = getStmts().getTraceSpans.all(traceId) as Array<{
    span_id: string;
    parent_span_id: string | null;
    span_type: string;
    name: string;
    started_at: string;
    ended_at: string | null;
    duration_ms: number | null;
    status: string;
    input: string | null;
    output: string | null;
    error: string | null;
  }>;

  const events = getStmts().getTraceEvents.all(traceId) as Array<{
    span_id: string | null;
    timestamp: string;
    event_type: string;
    level: string;
    message: string | null;
    data: string | null;
  }>;

  // Build span nodes indexed by span_id
  const spanNodes = new Map<string, TimelineNode>();
  for (const s of spans) {
    spanNodes.set(s.span_id, {
      type: 'span',
      span_id: s.span_id,
      name: s.name,
      started_at: s.started_at,
      started_ist: toIST(s.started_at),
      ended_at: s.ended_at ?? undefined,
      duration_ms: s.duration_ms ?? undefined,
      status: s.status,
      input: s.input ?? undefined,
      output: s.output ?? undefined,
      error: s.error ?? undefined,
      children: [],
    });
  }

  // Build event nodes
  const eventNodes: TimelineNode[] = events.map((e) => ({
    type: 'event' as const,
    event_type: e.event_type,
    timestamp: e.timestamp,
    ts_ist: toIST(e.timestamp),
    level: e.level,
    message: e.message ?? undefined,
    data: e.data ?? undefined,
  }));

  // Attach events to their parent spans
  const orphanEvents: TimelineNode[] = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.span_id && spanNodes.has(e.span_id)) {
      spanNodes.get(e.span_id)!.children!.push(eventNodes[i]);
    } else {
      orphanEvents.push(eventNodes[i]);
    }
  }

  // Nest child spans under parent spans
  const rootNodes: TimelineNode[] = [];
  for (const s of spans) {
    const node = spanNodes.get(s.span_id)!;
    if (s.parent_span_id && spanNodes.has(s.parent_span_id)) {
      spanNodes.get(s.parent_span_id)!.children!.push(node);
    } else {
      rootNodes.push(node);
    }
  }

  // Merge orphan events into root and sort everything by time
  const timeline = [...rootNodes, ...orphanEvents].sort((a, b) => {
    const ta = a.started_at || a.timestamp || '';
    const tb = b.started_at || b.timestamp || '';
    return ta.localeCompare(tb);
  });

  // Sort children within each span
  function sortChildren(node: TimelineNode) {
    if (node.children && node.children.length > 0) {
      node.children.sort((a, b) => {
        const ta = a.started_at || a.timestamp || '';
        const tb = b.started_at || b.timestamp || '';
        return ta.localeCompare(tb);
      });
      for (const child of node.children) sortChildren(child);
    }
  }
  for (const node of timeline) sortChildren(node);

  // Add IST to trace
  const traceWithIST = {
    ...trace,
    started_ist: trace.started_at ? toIST(trace.started_at as string) : null,
    ended_ist: trace.ended_at ? toIST(trace.ended_at as string) : null,
  };

  return { trace: traceWithIST, timeline };
}

// ─── Trace Retention / Cleanup ───

let cleanupTimer: ReturnType<typeof setInterval> | null = null;

export function startTraceCleanup(): void {
  if (!ENABLE_TRACE_OBSERVABILITY) return;
  // Run once on startup, then every 24h
  runCleanup();
  cleanupTimer = setInterval(runCleanup, 24 * 60 * 60 * 1000);
}

export function stopTraceCleanup(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
}

function runCleanup(): void {
  const cutoff = new Date(
    Date.now() - TRACE_RETENTION_DAYS * 86400000,
  ).toISOString();
  try {
    db.transaction(() => {
      db.prepare(
        'DELETE FROM trace_events WHERE trace_id IN (SELECT trace_id FROM traces WHERE started_at < ?)',
      ).run(cutoff);
      db.prepare(
        'DELETE FROM spans WHERE trace_id IN (SELECT trace_id FROM traces WHERE started_at < ?)',
      ).run(cutoff);
      db.prepare('DELETE FROM traces WHERE started_at < ?').run(cutoff);
    })();
    console.log(
      `Trace cleanup: deleted traces older than ${TRACE_RETENTION_DAYS} days (before ${cutoff})`,
    );
  } catch (err) {
    console.warn('Trace cleanup error:', err);
  }
}
