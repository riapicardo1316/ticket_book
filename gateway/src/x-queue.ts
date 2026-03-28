import Database from 'better-sqlite3';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'data', 'gateway.db');

let db: Database.Database;

export function initXBotTables(): void {
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS x_content_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      content_hash TEXT UNIQUE NOT NULL,
      topic_category TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      scheduled_for TEXT,
      posted_at TEXT,
      status TEXT DEFAULT 'pending',
      tweet_id TEXT,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS x_post_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tweet_id TEXT,
      content TEXT,
      topic_category TEXT,
      posted_at TEXT DEFAULT (datetime('now')),
      char_count INTEGER,
      month TEXT
    );

    CREATE TABLE IF NOT EXISTS x_monthly_counter (
      month TEXT PRIMARY KEY,
      post_count INTEGER DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_xq_status ON x_content_queue(status);
    CREATE INDEX IF NOT EXISTS idx_xq_scheduled ON x_content_queue(scheduled_for);
    CREATE INDEX IF NOT EXISTS idx_xl_month ON x_post_log(month);

    CREATE TABLE IF NOT EXISTS x_user_cache (
      user_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      last_fetched_tweet_id TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS x_daily_counter (
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      count INTEGER DEFAULT 0,
      PRIMARY KEY (date, type)
    );
  `);

  // Migrate: add engagement columns to x_content_queue
  const migrations = [
    "ALTER TABLE x_content_queue ADD COLUMN type TEXT DEFAULT 'tweet'",
    'ALTER TABLE x_content_queue ADD COLUMN reply_to_tweet_id TEXT',
    'ALTER TABLE x_content_queue ADD COLUMN quote_tweet_id TEXT',
  ];
  for (const sql of migrations) {
    try {
      db.exec(sql);
    } catch {
      /* column already exists */
    }
  }
}

function contentHash(text: string): string {
  return crypto
    .createHash('sha256')
    .update(text.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

export function enqueueTweet(content: string, topicCategory: string): boolean {
  const hash = contentHash(content);
  try {
    db.prepare(
      'INSERT INTO x_content_queue (content, content_hash, topic_category) VALUES (?, ?, ?)',
    ).run(content, hash, topicCategory);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint'))
      return false;
    throw err;
  }
}

export interface QueueItem {
  id: number;
  content: string;
  topic_category: string;
  type: string;
  reply_to_tweet_id: string | null;
  quote_tweet_id: string | null;
}

export function getNextPending(excludeTypes: string[] = []): QueueItem | null {
  const now = new Date().toISOString();
  let sql = `SELECT id, content, topic_category, type, reply_to_tweet_id, quote_tweet_id FROM x_content_queue
     WHERE status = 'pending' AND (scheduled_for IS NULL OR scheduled_for <= ?)`;
  const params: unknown[] = [now];

  if (excludeTypes.length > 0) {
    sql += ` AND type NOT IN (${excludeTypes.map(() => '?').join(',')})`;
    params.push(...excludeTypes);
  }

  sql += ` ORDER BY CASE WHEN type != 'tweet' THEN 0 ELSE 1 END, scheduled_for ASC, created_at ASC LIMIT 1`;

  const row = db.prepare(sql).get(...params) as QueueItem | undefined;
  return row || null;
}

export function markPosted(queueId: number, tweetId: string): void {
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

  const row = db
    .prepare('SELECT content, topic_category FROM x_content_queue WHERE id = ?')
    .get(queueId) as { content: string; topic_category: string } | undefined;

  if (!row) return;

  const txn = db.transaction(() => {
    db.prepare(
      "UPDATE x_content_queue SET status = 'posted', posted_at = ?, tweet_id = ? WHERE id = ?",
    ).run(now.toISOString(), tweetId, queueId);

    db.prepare(
      'INSERT INTO x_post_log (tweet_id, content, topic_category, char_count, month) VALUES (?, ?, ?, ?, ?)',
    ).run(tweetId, row.content, row.topic_category, row.content.length, month);

    db.prepare(
      'INSERT INTO x_monthly_counter (month, post_count) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET post_count = post_count + 1',
    ).run(month);
  });

  txn();
}

export function markFailed(queueId: number, error: string): void {
  db.prepare(
    "UPDATE x_content_queue SET status = 'failed', error = ? WHERE id = ?",
  ).run(error, queueId);
}

export function getMonthlyCount(): number {
  const now = new Date();
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const row = db
    .prepare('SELECT post_count FROM x_monthly_counter WHERE month = ?')
    .get(month) as { post_count: number } | undefined;
  return row?.post_count || 0;
}

export function getRecentPosts(
  n: number = 15,
): Array<{ content: string; topic_category: string }> {
  return db
    .prepare(
      'SELECT content, topic_category FROM x_post_log ORDER BY posted_at DESC LIMIT ?',
    )
    .all(n) as Array<{ content: string; topic_category: string }>;
}

export function getPendingCount(): number {
  const row = db
    .prepare(
      "SELECT COUNT(*) as count FROM x_content_queue WHERE status = 'pending'",
    )
    .get() as { count: number };
  return row.count;
}

export function getLastPostedAt(): string | null {
  const row = db
    .prepare('SELECT MAX(posted_at) as last FROM x_post_log')
    .get() as { last: string | null };
  return row?.last || null;
}

export function enqueueReply(
  content: string,
  topicCategory: string,
  replyToTweetId: string,
): boolean {
  // Check for duplicate reply to same tweet
  const existing = db
    .prepare('SELECT 1 FROM x_content_queue WHERE reply_to_tweet_id = ?')
    .get(replyToTweetId);
  if (existing) return false;

  const hash = contentHash(content);
  try {
    db.prepare(
      "INSERT INTO x_content_queue (content, content_hash, topic_category, type, reply_to_tweet_id) VALUES (?, ?, ?, 'reply', ?)",
    ).run(content, hash, topicCategory, replyToTweetId);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint'))
      return false;
    throw err;
  }
}

export function enqueueQuote(
  content: string,
  topicCategory: string,
  quoteTweetId: string,
): boolean {
  const hash = contentHash(content);
  try {
    db.prepare(
      "INSERT INTO x_content_queue (content, content_hash, topic_category, type, quote_tweet_id) VALUES (?, ?, ?, 'quote', ?)",
    ).run(content, hash, topicCategory, quoteTweetId);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint'))
      return false;
    throw err;
  }
}

export function getDailyCount(type: string): number {
  const today = new Date().toISOString().split('T')[0];
  const row = db
    .prepare('SELECT count FROM x_daily_counter WHERE date = ? AND type = ?')
    .get(today, type) as { count: number } | undefined;
  return row?.count || 0;
}

export function incrementDailyCount(type: string): void {
  const today = new Date().toISOString().split('T')[0];
  db.prepare(
    'INSERT INTO x_daily_counter (date, type, count) VALUES (?, ?, 1) ON CONFLICT(date, type) DO UPDATE SET count = count + 1',
  ).run(today, type);
}

export function getLastMentionId(): string | null {
  const row = db
    .prepare(
      "SELECT last_fetched_tweet_id as value FROM x_user_cache WHERE user_id = 'last_mention_id'",
    )
    .get() as { value: string } | undefined;
  return row?.value || null;
}

export function setLastMentionId(mentionId: string): void {
  db.prepare(
    "INSERT INTO x_user_cache (user_id, username, last_fetched_tweet_id) VALUES ('last_mention_id', 'system', ?) ON CONFLICT(user_id) DO UPDATE SET last_fetched_tweet_id = ?",
  ).run(mentionId, mentionId);
}
