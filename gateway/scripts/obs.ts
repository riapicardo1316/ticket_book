#!/usr/bin/env npx tsx
/**
 * Trace Observability CLI
 *
 * Usage: npx tsx gateway/scripts/obs.ts <command> [options]
 *
 *   users                              All users with trace counts, last active (IST)
 *   traces [--user X] [--since 24h]    Recent traces
 *   timeline <traceId>                 Full run analysis — nested spans + events in IST
 *   tools [--name Y] [--errors]        Tool call spans
 *   errors [--since 24h]               Failed traces + failed tool calls
 *   search <text>                      Full-text search across trace content
 *   stats                              System summary
 *   cleanup [--days N]                 Delete traces older than N days (default: 30)
 *   --json / --limit N
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const OBS_DB_PATH = path.join(DATA_DIR, 'observability.db');
const GW_DB_PATH = path.join(DATA_DIR, 'gateway.db');

function toIST(isoUtc: string): string {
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

function toISTShort(isoUtc: string): string {
  return new Date(isoUtc).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hour12: false,
  });
}

function parseSince(since: string): string {
  const match = since.match(/^(\d+)(h|d|m)$/);
  if (!match) return since; // Assume ISO string
  const [, n, unit] = match;
  const ms =
    unit === 'h'
      ? parseInt(n) * 3600000
      : unit === 'd'
        ? parseInt(n) * 86400000
        : parseInt(n) * 60000;
  return new Date(Date.now() - ms).toISOString();
}

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

// Open databases
let db: Database.Database;
let gwDb: Database.Database | null = null;

try {
  db = new Database(OBS_DB_PATH, { readonly: true });
} catch {
  console.error(`Cannot open ${OBS_DB_PATH} — has trace observability been initialized?`);
  process.exit(1);
}

try {
  gwDb = new Database(GW_DB_PATH, { readonly: true });
} catch {
  // gateway.db may not exist in all setups
}

function getUserEmail(userId: string): string {
  if (!gwDb) return userId.slice(0, 8);
  try {
    const row = gwDb.prepare('SELECT email FROM users WHERE id = ?').get(userId) as
      | { email: string }
      | undefined;
    return row?.email || userId.slice(0, 8);
  } catch {
    return userId.slice(0, 8);
  }
}

const jsonOutput = hasFlag('json');
const limit = parseInt(getArg('limit') || '50', 10);
const command = process.argv[2];

switch (command) {
  case 'users': {
    const rows = db
      .prepare(
        `SELECT user_id, COUNT(*) as trace_count,
         MAX(started_at) as last_active,
         SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) as errors
         FROM traces GROUP BY user_id ORDER BY last_active DESC`,
      )
      .all() as Array<{
      user_id: string;
      trace_count: number;
      last_active: string;
      errors: number;
    }>;

    if (jsonOutput) {
      console.log(JSON.stringify(rows, null, 2));
    } else {
      console.log('Users with traces:\n');
      for (const r of rows) {
        const email = getUserEmail(r.user_id);
        console.log(
          `  ${email.padEnd(30)} ${r.trace_count} traces  ${r.errors} errors  last: ${toIST(r.last_active)}`,
        );
      }
    }
    break;
  }

  case 'traces': {
    const userId = getArg('user');
    const since = getArg('since');
    let sql = 'SELECT * FROM traces WHERE 1=1';
    const params: unknown[] = [];
    if (userId) {
      // Support email or ID prefix
      if (userId.includes('@') && gwDb) {
        const user = gwDb
          .prepare('SELECT id FROM users WHERE email LIKE ?')
          .get(`%${userId}%`) as { id: string } | undefined;
        if (user) {
          sql += ' AND user_id = ?';
          params.push(user.id);
        }
      } else {
        sql += ' AND user_id LIKE ?';
        params.push(`${userId}%`);
      }
    }
    if (since) {
      sql += ' AND started_at >= ?';
      params.push(parseSince(since));
    }
    sql += ' ORDER BY started_at DESC LIMIT ?';
    params.push(limit);

    const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

    if (jsonOutput) {
      console.log(JSON.stringify(rows, null, 2));
    } else {
      console.log(`Recent traces (${rows.length}):\n`);
      for (const t of rows) {
        const email = getUserEmail(t.user_id as string);
        const dur = t.duration_ms ? `${t.duration_ms}ms` : 'active';
        const status =
          t.status === 'success'
            ? '✓'
            : t.status === 'error'
              ? '✗'
              : t.status === 'timeout'
                ? '⏱'
                : '…';
        console.log(
          `  ${status} ${(t.trace_id as string).padEnd(22)} ${email.padEnd(25)} ${toIST(t.started_at as string)}  ${dur}  ${(t.trigger_text as string)?.slice(0, 60) || ''}`,
        );
      }
    }
    break;
  }

  case 'timeline': {
    const traceId = process.argv[3];
    if (!traceId) {
      console.error('Usage: obs.ts timeline <traceId>');
      process.exit(1);
    }

    const trace = db
      .prepare('SELECT * FROM traces WHERE trace_id = ?')
      .get(traceId) as Record<string, unknown> | undefined;
    if (!trace) {
      console.error(`Trace ${traceId} not found`);
      process.exit(1);
    }

    const spans = db
      .prepare('SELECT * FROM spans WHERE trace_id = ? ORDER BY started_at')
      .all(traceId) as Array<Record<string, unknown>>;
    const events = db
      .prepare(
        'SELECT * FROM trace_events WHERE trace_id = ? ORDER BY timestamp',
      )
      .all(traceId) as Array<Record<string, unknown>>;

    if (jsonOutput) {
      console.log(JSON.stringify({ trace, spans, events }, null, 2));
      break;
    }

    const email = getUserEmail(trace.user_id as string);
    const dur = trace.duration_ms ? `${(trace.duration_ms as number) / 1000}s` : 'active';
    const statusIcon =
      trace.status === 'success'
        ? 'SUCCESS'
        : trace.status === 'error'
          ? 'ERROR'
          : trace.status === 'timeout'
            ? 'TIMEOUT'
            : 'ACTIVE';

    console.log(
      `\nTrace ${traceId} | ${email} | ${toIST(trace.started_at as string)} IST | ${dur} | ${statusIcon}\n`,
    );

    // Build parent→children map
    const spanMap = new Map<string, Record<string, unknown>>();
    const childSpans = new Map<string, string[]>();
    const rootSpans: string[] = [];

    for (const s of spans) {
      spanMap.set(s.span_id as string, s);
      const parentId = s.parent_span_id as string | null;
      if (parentId && spanMap.has(parentId)) {
        if (!childSpans.has(parentId)) childSpans.set(parentId, []);
        childSpans.get(parentId)!.push(s.span_id as string);
      } else {
        rootSpans.push(s.span_id as string);
      }
    }

    // Events by span_id
    const spanEvents = new Map<string | null, Array<Record<string, unknown>>>();
    for (const e of events) {
      const key = (e.span_id as string | null) || '__root__';
      if (!spanEvents.has(key)) spanEvents.set(key, []);
      spanEvents.get(key)!.push(e);
    }

    function printSpan(spanId: string, indent: string) {
      const s = spanMap.get(spanId)!;
      const statusChar = s.status === 'success' ? '✓' : s.status === 'error' ? '✗' : '…';
      const dur = s.duration_ms != null ? `${s.duration_ms}ms` : '';
      console.log(
        `${indent}[${toISTShort(s.started_at as string)} IST] ${s.name} (${dur}) ${statusChar}`,
      );
      if (s.input) {
        const inp = (s.input as string).slice(0, 120);
        console.log(`${indent}  input: ${inp}`);
      }
      if (s.output) {
        const out = (s.output as string).slice(0, 120);
        console.log(`${indent}  output: ${out}`);
      }
      if (s.error) {
        console.log(`${indent}  error: ${s.error}`);
      }

      // Print events attached to this span
      const evts = spanEvents.get(spanId) || [];
      for (const e of evts) {
        console.log(
          `${indent}  [${toISTShort(e.timestamp as string)} IST] [${e.event_type}] ${(e.message as string)?.slice(0, 100) || ''}`,
        );
      }

      // Print child spans
      const children = childSpans.get(spanId) || [];
      for (const childId of children) {
        printSpan(childId, indent + '  ');
      }
    }

    for (const spanId of rootSpans) {
      printSpan(spanId, '');
    }

    // Print orphan events (not attached to any span)
    const orphanEvents = spanEvents.get('__root__') || [];
    for (const e of orphanEvents) {
      console.log(
        `[${toISTShort(e.timestamp as string)} IST] [${e.event_type}] ${(e.message as string)?.slice(0, 100) || ''}`,
      );
    }
    console.log('');
    break;
  }

  case 'tools': {
    const name = getArg('name');
    const errorsOnly = hasFlag('errors');
    const since = getArg('since');

    if (name && !errorsOnly) {
      let sql = `SELECT * FROM spans WHERE span_type = 'tool_call' AND name = ?`;
      const params: unknown[] = [name];
      if (since) {
        sql += ' AND started_at >= ?';
        params.push(parseSince(since));
      }
      sql += ' ORDER BY started_at DESC LIMIT ?';
      params.push(limit);
      const rows = db.prepare(sql).all(...params);
      if (jsonOutput) {
        console.log(JSON.stringify(rows, null, 2));
      } else {
        for (const s of rows as Array<Record<string, unknown>>) {
          const statusChar = s.status === 'success' ? '✓' : '✗';
          console.log(
            `  ${statusChar} ${(s.span_id as string).padEnd(22)} ${toIST(s.started_at as string)}  ${s.duration_ms ?? '?'}ms  ${(s.input as string)?.slice(0, 80) || ''}`,
          );
        }
      }
    } else {
      let sql = `SELECT name, COUNT(*) as count,
        SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) as errors,
        ROUND(AVG(duration_ms)) as avg_ms,
        MAX(duration_ms) as max_ms
        FROM spans WHERE span_type = 'tool_call'`;
      const params: unknown[] = [];
      if (since) {
        sql += ' AND started_at >= ?';
        params.push(parseSince(since));
      }
      sql += ' GROUP BY name ORDER BY count DESC';
      const rows = db.prepare(sql).all(...params);
      if (jsonOutput) {
        console.log(JSON.stringify(rows, null, 2));
      } else {
        console.log('Tool call statistics:\n');
        console.log(
          '  Tool'.padEnd(30) + 'Count'.padEnd(8) + 'Errors'.padEnd(8) + 'Avg ms'.padEnd(10) + 'Max ms',
        );
        console.log('  ' + '-'.repeat(64));
        for (const r of rows as Array<Record<string, unknown>>) {
          console.log(
            `  ${(r.name as string).padEnd(28)} ${String(r.count).padEnd(8)} ${String(r.errors).padEnd(8)} ${String(r.avg_ms ?? '-').padEnd(10)} ${r.max_ms ?? '-'}`,
          );
        }
      }
    }
    break;
  }

  case 'errors': {
    const since = getArg('since') || '24h';
    const sinceISO = parseSince(since);

    const failedTraces = db
      .prepare(
        `SELECT * FROM traces WHERE status IN ('error', 'timeout') AND started_at >= ? ORDER BY started_at DESC LIMIT ?`,
      )
      .all(sinceISO, limit) as Array<Record<string, unknown>>;

    const failedTools = db
      .prepare(
        `SELECT s.*, t.user_id FROM spans s JOIN traces t ON s.trace_id = t.trace_id
         WHERE s.span_type = 'tool_call' AND s.status = 'error' AND s.started_at >= ?
         ORDER BY s.started_at DESC LIMIT ?`,
      )
      .all(sinceISO, limit) as Array<Record<string, unknown>>;

    if (jsonOutput) {
      console.log(JSON.stringify({ failedTraces, failedTools }, null, 2));
    } else {
      console.log(`\nFailed traces (since ${since}):\n`);
      for (const t of failedTraces) {
        const email = getUserEmail(t.user_id as string);
        console.log(
          `  ✗ ${(t.trace_id as string).padEnd(22)} ${email.padEnd(25)} ${toIST(t.started_at as string)}  ${t.error || t.status}`,
        );
      }
      console.log(`\nFailed tool calls (since ${since}):\n`);
      for (const s of failedTools) {
        const email = getUserEmail(s.user_id as string);
        console.log(
          `  ✗ ${(s.name as string).padEnd(20)} ${email.padEnd(25)} ${toIST(s.started_at as string)}  ${(s.error as string)?.slice(0, 80) || ''}`,
        );
      }
    }
    break;
  }

  case 'search': {
    const q = process.argv[3];
    if (!q) {
      console.error('Usage: obs.ts search <text>');
      process.exit(1);
    }
    const since = getArg('since');
    const pattern = `%${q}%`;

    let traceSql =
      "SELECT 'trace' as source, trace_id, user_id, trigger_text as text, started_at FROM traces WHERE (trigger_text LIKE ? OR error LIKE ? OR final_output LIKE ?)";
    const traceParams: unknown[] = [pattern, pattern, pattern];
    if (since) {
      traceSql += ' AND started_at >= ?';
      traceParams.push(parseSince(since));
    }
    traceSql += ' ORDER BY started_at DESC LIMIT ?';
    traceParams.push(limit);

    let spanSql =
      "SELECT 'span' as source, trace_id, name as text, started_at FROM spans WHERE (input LIKE ? OR output LIKE ? OR error LIKE ?)";
    const spanParams: unknown[] = [pattern, pattern, pattern];
    if (since) {
      spanSql += ' AND started_at >= ?';
      spanParams.push(parseSince(since));
    }
    spanSql += ' ORDER BY started_at DESC LIMIT ?';
    spanParams.push(limit);

    const traces = db.prepare(traceSql).all(...traceParams) as Array<Record<string, unknown>>;
    const spans = db.prepare(spanSql).all(...spanParams) as Array<Record<string, unknown>>;
    const results = [...traces, ...spans];

    if (jsonOutput) {
      console.log(JSON.stringify(results, null, 2));
    } else {
      console.log(`\nSearch results for "${q}" (${results.length}):\n`);
      for (const r of results) {
        console.log(
          `  [${r.source}] ${(r.trace_id as string).slice(0, 22)}  ${toIST(r.started_at as string)}  ${(r.text as string)?.slice(0, 80) || ''}`,
        );
      }
    }
    break;
  }

  case 'stats': {
    const totalTraces = (
      db.prepare('SELECT COUNT(*) as c FROM traces').get() as { c: number }
    ).c;
    const totalSpans = (
      db.prepare('SELECT COUNT(*) as c FROM spans').get() as { c: number }
    ).c;
    const totalEvents = (
      db.prepare('SELECT COUNT(*) as c FROM trace_events').get() as {
        c: number;
      }
    ).c;
    const activeTraces = (
      db
        .prepare("SELECT COUNT(*) as c FROM traces WHERE status = 'active'")
        .get() as { c: number }
    ).c;
    const oneHourAgo = new Date(Date.now() - 3600000).toISOString();
    const tracesLastHour = (
      db
        .prepare('SELECT COUNT(*) as c FROM traces WHERE started_at >= ?')
        .get(oneHourAgo) as { c: number }
    ).c;
    const errorsLastHour = (
      db
        .prepare(
          "SELECT COUNT(*) as c FROM traces WHERE status IN ('error','timeout') AND started_at >= ?",
        )
        .get(oneHourAgo) as { c: number }
    ).c;

    if (jsonOutput) {
      console.log(
        JSON.stringify(
          { totalTraces, totalSpans, totalEvents, activeTraces, tracesLastHour, errorsLastHour },
          null,
          2,
        ),
      );
    } else {
      console.log('\nTrace Observability Stats\n');
      console.log(`  Total traces:    ${totalTraces}`);
      console.log(`  Total spans:     ${totalSpans}`);
      console.log(`  Total events:    ${totalEvents}`);
      console.log(`  Active traces:   ${activeTraces}`);
      console.log(`  Last hour:       ${tracesLastHour} traces, ${errorsLastHour} errors`);
    }
    break;
  }

  case 'cleanup': {
    const days = parseInt(getArg('days') || '30', 10);
    // Reopen as writable
    db.close();
    db = new Database(OBS_DB_PATH);
    const cutoff = new Date(Date.now() - days * 86400000).toISOString();
    db.transaction(() => {
      db.prepare(
        'DELETE FROM trace_events WHERE trace_id IN (SELECT trace_id FROM traces WHERE started_at < ?)',
      ).run(cutoff);
      db.prepare(
        'DELETE FROM spans WHERE trace_id IN (SELECT trace_id FROM traces WHERE started_at < ?)',
      ).run(cutoff);
      const result = db
        .prepare('DELETE FROM traces WHERE started_at < ?')
        .run(cutoff);
      console.log(
        `Deleted ${result.changes} traces older than ${days} days (before ${toIST(cutoff)} IST)`,
      );
    })();
    break;
  }

  default:
    console.log(`Usage: npx tsx gateway/scripts/obs.ts <command>

  users                              All users with trace counts, last active (IST)
  traces [--user X] [--since 24h]    Recent traces
  timeline <traceId>                 Full run analysis — nested spans + events in IST
  tools [--name Y] [--errors]        Tool call spans
  errors [--since 24h]               Failed traces + failed tool calls
  search <text>                      Full-text search across trace content
  stats                              System summary
  cleanup [--days N]                 Delete traces older than N days (default: 30)
  --json / --limit N`);
    break;
}

db.close();
gwDb?.close();
