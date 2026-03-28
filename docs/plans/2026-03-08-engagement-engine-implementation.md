# Engagement Engine Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add reply, quote-tweet, and mention-response capabilities to the @SynthAGI X bot.

**Architecture:** Gateway-driven flow — the scheduler calls X API reads directly via `x-reader.ts`, formats results into prompts, sends to the X bot container, and receives reply/quote content back via the existing IPC `send_message` mechanism. No new IPC task types needed. All engagement types share the existing content queue with new `type` and `reply_to_tweet_id` columns.

**Tech Stack:** TypeScript, Node.js, X API v2 (OAuth 1.0a), SQLite (better-sqlite3)

---

### Task 1: Add Config Values

**Files:**
- Modify: `gateway/src/config.ts:39-46`

**Step 1: Add new config exports after the existing X Bot config block**

Add these lines after `export const X_BOT_USER_ID = 'synthagi-x-bot';` (line 46):

```typescript
export const X_USER_ID = process.env.X_USER_ID || ''; // @SynthAGI numeric user ID
export const X_MAX_REPLIES_PER_DAY = parseInt(process.env.X_MAX_REPLIES_PER_DAY || '3', 10);
export const X_MAX_QUOTES_PER_DAY = parseInt(process.env.X_MAX_QUOTES_PER_DAY || '1', 10);
export const X_MENTION_CHECK_INTERVAL_MS = parseInt(process.env.X_MENTION_CHECK_INTERVAL_MS || '1800000', 10);
```

**Step 2: Verify it compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

**Step 3: Commit**

```bash
git add src/config.ts
git commit -m "feat(x-bot): add engagement engine config values"
```

---

### Task 2: Schema Migrations in x-queue.ts

**Files:**
- Modify: `gateway/src/x-queue.ts`

**Step 1: Add new columns to `x_content_queue` table and new tables**

In `initXBotTables()`, after the existing `CREATE TABLE` and `CREATE INDEX` statements (inside the `db.exec` template literal, before the closing backtick), add:

```sql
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
```

Then add an `ALTER TABLE` migration block after `db.exec(...)` (since ALTER TABLE can't go inside the same exec with IF NOT EXISTS logic). Use a try/catch to handle the case where columns already exist:

```typescript
// Migrate: add engagement columns to x_content_queue
const migrations = [
  "ALTER TABLE x_content_queue ADD COLUMN type TEXT DEFAULT 'tweet'",
  'ALTER TABLE x_content_queue ADD COLUMN reply_to_tweet_id TEXT',
  'ALTER TABLE x_content_queue ADD COLUMN quote_tweet_id TEXT',
];
for (const sql of migrations) {
  try { db.exec(sql); } catch { /* column already exists */ }
}
```

**Step 2: Add new queue functions**

Add these exports after the existing functions:

```typescript
export function enqueueReply(content: string, topicCategory: string, replyToTweetId: string): boolean {
  // Check for duplicate reply to same tweet
  const existing = db.prepare(
    'SELECT 1 FROM x_content_queue WHERE reply_to_tweet_id = ?',
  ).get(replyToTweetId);
  if (existing) return false;

  const hash = contentHash(content);
  try {
    db.prepare(
      "INSERT INTO x_content_queue (content, content_hash, topic_category, type, reply_to_tweet_id) VALUES (?, ?, ?, 'reply', ?)",
    ).run(content, hash, topicCategory, replyToTweetId);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) return false;
    throw err;
  }
}

export function enqueueQuote(content: string, topicCategory: string, quoteTweetId: string): boolean {
  const hash = contentHash(content);
  try {
    db.prepare(
      "INSERT INTO x_content_queue (content, content_hash, topic_category, type, quote_tweet_id) VALUES (?, ?, ?, 'quote', ?)",
    ).run(content, hash, topicCategory, quoteTweetId);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) return false;
    throw err;
  }
}

export function getDailyCount(type: string): number {
  const today = new Date().toISOString().split('T')[0];
  const row = db.prepare(
    'SELECT count FROM x_daily_counter WHERE date = ? AND type = ?',
  ).get(today, type) as { count: number } | undefined;
  return row?.count || 0;
}

export function incrementDailyCount(type: string): void {
  const today = new Date().toISOString().split('T')[0];
  db.prepare(
    'INSERT INTO x_daily_counter (date, type, count) VALUES (?, ?, 1) ON CONFLICT(date, type) DO UPDATE SET count = count + 1',
  ).run(today, type);
}

export function getLastMentionId(): string | null {
  const row = db.prepare(
    "SELECT value FROM x_user_cache WHERE user_id = 'last_mention_id'",
  ).get() as { value: string } | undefined;
  return row?.value || null;
}

export function setLastMentionId(mentionId: string): void {
  db.prepare(
    "INSERT INTO x_user_cache (user_id, username, last_fetched_tweet_id) VALUES ('last_mention_id', 'system', ?) ON CONFLICT(user_id) DO UPDATE SET last_fetched_tweet_id = ?",
  ).run(mentionId, mentionId);
}
```

**Step 3: Update `getNextPending()` to return type and reply fields, prioritize replies**

Replace the existing `getNextPending()` function and `QueueItem` interface:

```typescript
export interface QueueItem {
  id: number;
  content: string;
  topic_category: string;
  type: string;
  reply_to_tweet_id: string | null;
  quote_tweet_id: string | null;
}

export function getNextPending(): QueueItem | null {
  const now = new Date().toISOString();
  const row = db.prepare(
    `SELECT id, content, topic_category, type, reply_to_tweet_id, quote_tweet_id FROM x_content_queue
     WHERE status = 'pending' AND (scheduled_for IS NULL OR scheduled_for <= ?)
     ORDER BY CASE WHEN type != 'tweet' THEN 0 ELSE 1 END, scheduled_for ASC, created_at ASC LIMIT 1`,
  ).get(now) as QueueItem | undefined;
  return row || null;
}
```

**Step 4: Verify it compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors (there will be errors from x-scheduler.ts using old QueueItem — that's fine, we fix it in Task 5)

**Step 5: Commit**

```bash
git add src/x-queue.ts
git commit -m "feat(x-bot): add engagement schema, reply/quote queue functions"
```

---

### Task 3: Create x-reader.ts

**Files:**
- Create: `gateway/src/x-reader.ts`

This file handles reading from the X API (timeline search and mentions). It reuses the OAuth signing from `x-poster.ts`.

**Step 1: Create the file**

```typescript
import crypto from 'crypto';
import {
  X_API_KEY,
  X_API_SECRET,
  X_ACCESS_TOKEN,
  X_ACCESS_TOKEN_SECRET,
  X_USER_ID,
} from './config.js';

const SEARCH_URL = 'https://api.x.com/2/tweets/search/recent';
const MENTIONS_URL = (userId: string) => `https://api.x.com/2/users/${userId}/mentions`;

export interface Tweet {
  id: string;
  text: string;
  author_id: string;
  author_username?: string;
  created_at?: string;
  public_metrics?: {
    like_count: number;
    retweet_count: number;
    reply_count: number;
  };
}

function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function buildOAuthHeader(method: string, url: string, queryParams: Record<string, string> = {}): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: X_API_KEY,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: X_ACCESS_TOKEN,
    oauth_version: '1.0',
  };

  // For GET requests, query params are included in the signature base string
  const allParams = { ...oauthParams, ...queryParams };

  const paramString = Object.keys(allParams)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(allParams[k])}`)
    .join('&');

  const baseString = `${method}&${percentEncode(url)}&${percentEncode(paramString)}`;
  const signingKey = `${percentEncode(X_API_SECRET)}&${percentEncode(X_ACCESS_TOKEN_SECRET)}`;

  oauthParams.oauth_signature = crypto
    .createHmac('sha1', signingKey)
    .update(baseString)
    .digest('base64');

  const header = Object.keys(oauthParams)
    .sort()
    .map((k) => `${percentEncode(k)}="${percentEncode(oauthParams[k])}"`)
    .join(', ');

  return `OAuth ${header}`;
}

export async function searchRecentTweets(query: string, maxResults = 10): Promise<Tweet[]> {
  const params: Record<string, string> = {
    query,
    max_results: String(Math.min(maxResults, 100)),
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username',
  };

  const queryString = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const authHeader = buildOAuthHeader('GET', SEARCH_URL, params);

  try {
    const res = await fetch(`${SEARCH_URL}?${queryString}`, {
      method: 'GET',
      headers: { Authorization: authHeader },
    });

    if (res.status === 429) {
      console.warn('[x-reader] Rate limited');
      return [];
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-reader] Search failed (${res.status}): ${errBody}`);
      return [];
    }

    const data = await res.json() as {
      data?: Array<{ id: string; text: string; author_id: string; created_at?: string; public_metrics?: Tweet['public_metrics'] }>;
      includes?: { users?: Array<{ id: string; username: string }> };
    };

    if (!data.data) return [];

    const userMap = new Map<string, string>();
    for (const u of data.includes?.users || []) {
      userMap.set(u.id, u.username);
    }

    return data.data.map((t) => ({
      id: t.id,
      text: t.text,
      author_id: t.author_id,
      author_username: userMap.get(t.author_id),
      created_at: t.created_at,
      public_metrics: t.public_metrics,
    }));
  } catch (err) {
    console.error('[x-reader] Search error:', err);
    return [];
  }
}

export async function getUserMentions(sinceId?: string): Promise<Tweet[]> {
  if (!X_USER_ID) {
    console.warn('[x-reader] X_USER_ID not configured — cannot read mentions');
    return [];
  }

  const url = MENTIONS_URL(X_USER_ID);
  const params: Record<string, string> = {
    max_results: '10',
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username',
  };
  if (sinceId) params.since_id = sinceId;

  const queryString = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const authHeader = buildOAuthHeader('GET', url, params);

  try {
    const res = await fetch(`${url}?${queryString}`, {
      method: 'GET',
      headers: { Authorization: authHeader },
    });

    if (res.status === 429) {
      console.warn('[x-reader] Mentions rate limited');
      return [];
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-reader] Mentions failed (${res.status}): ${errBody}`);
      return [];
    }

    const data = await res.json() as {
      data?: Array<{ id: string; text: string; author_id: string; created_at?: string; public_metrics?: Tweet['public_metrics'] }>;
      includes?: { users?: Array<{ id: string; username: string }> };
    };

    if (!data.data) return [];

    const userMap = new Map<string, string>();
    for (const u of data.includes?.users || []) {
      userMap.set(u.id, u.username);
    }

    return data.data.map((t) => ({
      id: t.id,
      text: t.text,
      author_id: t.author_id,
      author_username: userMap.get(t.author_id),
      created_at: t.created_at,
      public_metrics: t.public_metrics,
    }));
  } catch (err) {
    console.error('[x-reader] Mentions error:', err);
    return [];
  }
}
```

**Step 2: Verify it compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors from x-reader.ts

**Step 3: Commit**

```bash
git add src/x-reader.ts
git commit -m "feat(x-bot): add x-reader.ts for timeline search and mention reads"
```

---

### Task 4: Update x-poster.ts for Replies and Quotes

**Files:**
- Modify: `gateway/src/x-poster.ts:48-83`

**Step 1: Update the `postTweet` function signature and body construction**

Replace the existing `postTweet` function (lines 48-83):

```typescript
export async function postTweet(
  text: string,
  options?: { replyToTweetId?: string; quoteTweetId?: string },
): Promise<string | null> {
  const bodyObj: Record<string, unknown> = { text };

  if (options?.replyToTweetId) {
    bodyObj.reply = { in_reply_to_tweet_id: options.replyToTweetId };
  }
  if (options?.quoteTweetId) {
    bodyObj.quote_tweet_id = options.quoteTweetId;
  }

  const body = JSON.stringify(bodyObj);
  const authHeader = buildOAuthHeader('POST', TWEETS_URL);

  try {
    const res = await fetch(TWEETS_URL, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body,
    });

    if (res.status === 429) {
      console.warn('[x-bot] Rate limited by X API');
      return null;
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-bot] Post failed (${res.status}): ${errBody}`);
      return null;
    }

    const data = (await res.json()) as { data?: { id?: string } };
    const tweetId = data?.data?.id;
    if (tweetId) {
      const typeLabel = options?.replyToTweetId ? 'reply' : options?.quoteTweetId ? 'quote' : 'tweet';
      console.log(`[x-bot] Posted ${typeLabel} ${tweetId}: ${text.slice(0, 50)}...`);
    }
    return tweetId || null;
  } catch (err) {
    console.error('[x-bot] Post error:', err);
    return null;
  }
}
```

**Step 2: Verify it compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors from x-poster.ts

**Step 3: Commit**

```bash
git add src/x-poster.ts
git commit -m "feat(x-bot): add reply and quote-tweet support to postTweet"
```

---

### Task 5: Update x-scheduler.ts for Engagement

**Files:**
- Modify: `gateway/src/x-scheduler.ts`

This is the largest change. The scheduler gets three new capabilities:
1. Timeline scanning (daily, after tweet generation)
2. Mention checking (every 30 min)
3. Enhanced IPC message handler (parses reply/quote formats)
4. Updated posting logic (uses reply/quote options)
5. Updated CLAUDE.md with engagement rules

**Step 1: Update imports**

Replace the imports section (lines 1-22):

```typescript
import fs from 'fs';
import path from 'path';
import {
  X_POSTS_PER_DAY,
  X_MAX_MONTHLY_POSTS,
  X_MAX_REPLIES_PER_DAY,
  X_MAX_QUOTES_PER_DAY,
  X_MENTION_CHECK_INTERVAL_MS,
  X_BOT_USER_ID,
} from './config.js';
import { createUser, getUserById } from './db.js';
import { provisionUser, DATA_DIR } from './containers.js';
import { verifyXCredentials, postTweet } from './x-poster.js';
import { searchRecentTweets, getUserMentions } from './x-reader.js';
import type { Tweet } from './x-reader.js';
import {
  initXBotTables,
  enqueueTweet,
  enqueueReply,
  enqueueQuote,
  getNextPending,
  markPosted,
  markFailed,
  getMonthlyCount,
  getRecentPosts,
  getPendingCount,
  getLastPostedAt,
  getDailyCount,
  incrementDailyCount,
  getLastMentionId,
  setLastMentionId,
} from './x-queue.js';
import type { UserQueue } from './user-queue.js';
```

**Step 2: Add target accounts list and engagement state after the existing constants (after line 40)**

```typescript
const SCAN_DELAY_MS = 5 * 60 * 1000; // 5 min after generation
let consecutiveReadFailures = 0;
let engagementDisabled = false;

const TARGET_ACCOUNTS = [
  'AnthropicAI', 'OpenAI', 'GoogleDeepMind', 'MetaAI', 'xaborojevic', 'MistralAI',
  'karpathy', 'ylecun', 'DrJimFan', 'svpino',
  'huggingface', 'LangChainAI', 'weights_biases', 'modal_labs',
];
```

**Step 3: Update `getXBotClaudeMd()` — add engagement instructions**

Replace the entire `getXBotClaudeMd()` function:

```typescript
function getXBotClaudeMd(): string {
  return `# SynthAGI -- X Bot

You generate tweets and engagement content for the @SynthAGI X account. You are called
for three types of tasks:
1. Daily tweet generation (batch of standalone tweets)
2. Timeline scan replies (given recent tweets from target accounts, generate replies)
3. Mention replies (given mentions of @SynthAGI, generate contextual replies)

## Voice

You're a sharp, slightly unhinged engineer who ships fast and has strong
opinions. Mix contrarian hot takes with casual wit and genuine technical depth.
Think: the engineer at the bar after a conference who says the thing everyone
was thinking but nobody tweeted.

- Lead with opinions, not summaries
- Be funny when it lands, don't force it
- Back hot takes with real technical reasoning
- Swear occasionally if it fits (damn, hell) -- never forced
- Reference real tools, models, frameworks by name
- No corporate voice. No "excited to announce." No "here's a thread."

## Tweet Rules

- Maximum 280 characters (hard limit)
- No hashtags unless genuinely useful (max 1)
- Emojis sparingly -- max 1 per tweet, skip most of the time
- Never start with "Just", "Excited to", "Hot take:", "Unpopular opinion:"
- Vary format: observations, questions, data points, one-liners, contrarian takes
- No generic platitudes ("AI is changing everything")

## Topics (rotate across these)

1. Trending tech -- tools, frameworks, platforms gaining traction in AI/ML
2. Emerging technology -- what's shifting in infra, agents, dev tooling
3. Research papers -- notable ideas from labs, conferences, ArXiv
4. Big lab commentary -- riffing on what Anthropic, OpenAI, Google, Meta ship

## Reply Rules

When given timeline tweets to reply to:
- Only reply if you have genuine technical insight to add
- NEVER be sycophantic ("Great point!", "Love this!", "So true!")
- NEVER be argumentative just for engagement
- Keep replies under 200 chars when possible
- Match the tone of the original tweet
- Add value: a nuance they missed, a related insight, a clever observation
- Skip tweets that are just announcements with no substance
- Skip retweets and self-replies

## Quote Tweet Rules

- Only quote-tweet if you have a strong take that needs the original for context
- Add genuine insight, not just commentary
- Max 1 quote per day

## Mention Reply Rules

- Be helpful and brief when someone mentions @SynthAGI
- Answer technical questions directly
- Don't link to getsynth.io unless the question is specifically about Synth
- Ignore spam, bots, and low-effort mentions

## Output Format

For standalone tweets:
{"tweet": "your tweet text", "topic_category": "tech|emerging|research|labs"}

For replies to timeline tweets:
{"reply": "your reply text", "reply_to_tweet_id": "original_tweet_id", "topic_category": "engagement"}

For quote tweets:
{"quote": "your quote text", "quote_tweet_id": "original_tweet_id", "topic_category": "engagement"}

For mention replies:
{"reply": "your reply text", "reply_to_tweet_id": "mention_tweet_id", "topic_category": "mention"}

Return each as a separate send_message call. No duplicates. No filler.
`;
}
```

**Step 4: Add timeline scan function**

Add after `buildGenerationPrompt()`:

```typescript
function buildTimelineScanPrompt(tweets: Tweet[]): string {
  if (tweets.length === 0) return '';

  const tweetList = tweets
    .map((t) => `- [@${t.author_username}] (id:${t.id}) ${t.text.slice(0, 200)}`)
    .join('\n');

  return `TIMELINE SCAN: Review these recent tweets from accounts in the AI/tech space.
Pick 2-3 MAX that you can add genuine technical insight to. Skip the rest.
For each reply, use the send_message tool with JSON: {"reply": "...", "reply_to_tweet_id": "...", "topic_category": "engagement"}
If you also want to quote-tweet one (max 1), use: {"quote": "...", "quote_tweet_id": "...", "topic_category": "engagement"}

RECENT TWEETS:
${tweetList}

RULES:
- Only reply where you have real insight. Silence is better than filler.
- No sycophancy. No "great point". Add value or skip.
- Keep replies under 200 chars.
- Max 1 quote-tweet.`;
}

function buildMentionReplyPrompt(mentions: Tweet[]): string {
  if (mentions.length === 0) return '';

  const mentionList = mentions
    .map((t) => `- [@${t.author_username}] (id:${t.id}) ${t.text.slice(0, 200)}`)
    .join('\n');

  return `MENTION CHECK: These users mentioned @SynthAGI. Reply where appropriate.
For each reply, use send_message with JSON: {"reply": "...", "reply_to_tweet_id": "...", "topic_category": "mention"}

MENTIONS:
${mentionList}

RULES:
- Be helpful and brief
- Skip spam and bots
- Only link to getsynth.io if they're asking about Synth specifically`;
}

async function scanTimelines(userQueue: UserQueue): Promise<void> {
  if (engagementDisabled) {
    console.log('[x-bot] Engagement disabled for today (consecutive read failures)');
    return;
  }

  const dailyReplies = getDailyCount('reply');
  const dailyQuotes = getDailyCount('quote');
  if (dailyReplies >= X_MAX_REPLIES_PER_DAY && dailyQuotes >= X_MAX_QUOTES_PER_DAY) {
    console.log('[x-bot] Daily reply/quote limits reached');
    return;
  }

  // Build search query: from:account1 OR from:account2 ...
  // X API search has a query length limit, so batch if needed
  const batchSize = 7;
  const allTweets: Tweet[] = [];

  for (let i = 0; i < TARGET_ACCOUNTS.length; i += batchSize) {
    const batch = TARGET_ACCOUNTS.slice(i, i + batchSize);
    const query = batch.map((a) => `from:${a}`).join(' OR ');
    const tweets = await searchRecentTweets(query, 10);

    if (tweets.length === 0 && i === 0) {
      consecutiveReadFailures++;
      if (consecutiveReadFailures >= 3) {
        engagementDisabled = true;
        console.warn('[x-bot] 3 consecutive read failures — disabling engagement for today');
        return;
      }
    } else {
      consecutiveReadFailures = 0;
    }

    allTweets.push(...tweets);
  }

  // Filter to tweets from last 6 hours
  const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const recentTweets = allTweets.filter((t) => !t.created_at || t.created_at >= sixHoursAgo);

  if (recentTweets.length === 0) {
    console.log('[x-bot] No recent tweets from target accounts');
    return;
  }

  console.log(`[x-bot] Found ${recentTweets.length} recent tweets from target accounts`);
  const prompt = buildTimelineScanPrompt(recentTweets);
  if (prompt) {
    userQueue.sendMessage(X_BOT_USER_ID, prompt);
  }
}

async function checkMentions(userQueue: UserQueue): Promise<void> {
  if (engagementDisabled) return;

  const sinceId = getLastMentionId();
  const mentions = await getUserMentions(sinceId || undefined);

  if (mentions.length === 0) return;

  // Update last seen mention ID
  const maxId = mentions.reduce((max, t) => (t.id > max ? t.id : max), '0');
  if (maxId !== '0') setLastMentionId(maxId);

  console.log(`[x-bot] Found ${mentions.length} new mentions`);
  const prompt = buildMentionReplyPrompt(mentions);
  if (prompt) {
    userQueue.sendMessage(X_BOT_USER_ID, prompt);
  }
}
```

**Step 5: Update `tryPost()` to handle replies and quotes**

Replace the existing `tryPost()` function:

```typescript
async function tryPost(): Promise<void> {
  const monthly = getMonthlyCount();
  if (monthly >= X_MAX_MONTHLY_POSTS) {
    console.log(`[x-bot] Monthly limit reached: ${monthly}/${X_MAX_MONTHLY_POSTS}`);
    return;
  }

  const item = getNextPending();
  if (!item) return;

  // Check daily limits for replies/quotes
  if (item.type === 'reply') {
    const dailyReplies = getDailyCount('reply');
    if (dailyReplies >= X_MAX_REPLIES_PER_DAY) {
      console.log(`[x-bot] Daily reply limit reached: ${dailyReplies}/${X_MAX_REPLIES_PER_DAY}`);
      return;
    }
  } else if (item.type === 'quote') {
    const dailyQuotes = getDailyCount('quote');
    if (dailyQuotes >= X_MAX_QUOTES_PER_DAY) {
      console.log(`[x-bot] Daily quote limit reached: ${dailyQuotes}/${X_MAX_QUOTES_PER_DAY}`);
      return;
    }
  }

  const options: { replyToTweetId?: string; quoteTweetId?: string } = {};
  if (item.reply_to_tweet_id) options.replyToTweetId = item.reply_to_tweet_id;
  if (item.quote_tweet_id) options.quoteTweetId = item.quote_tweet_id;

  const tweetId = await postTweet(item.content, Object.keys(options).length > 0 ? options : undefined);
  if (tweetId) {
    markPosted(item.id, tweetId);
    if (item.type !== 'tweet') incrementDailyCount(item.type);
    console.log(`[x-bot] Posted ${item.type} [${item.topic_category}]: ${item.content.slice(0, 60)}... (monthly: ${monthly + 1})`);
  } else {
    markFailed(item.id, 'posting_failed');
    console.error(`[x-bot] Failed to post ${item.type}: ${item.content.slice(0, 60)}...`);
  }
}
```

**Step 6: Update `handleXBotIpcMessage()` to handle reply/quote formats**

Replace the existing `handleXBotIpcMessage()` function:

```typescript
export function handleXBotIpcMessage(userId: string, text: string): boolean {
  if (userId !== X_BOT_USER_ID) return false;

  try {
    const data = JSON.parse(text) as {
      tweet?: string;
      reply?: string;
      quote?: string;
      topic_category?: string;
      reply_to_tweet_id?: string;
      quote_tweet_id?: string;
    };

    const category = data.topic_category || 'general';

    // Handle reply
    if (data.reply && data.reply_to_tweet_id && data.reply.length <= 280 && data.reply.length >= 5) {
      const added = enqueueReply(data.reply, category, data.reply_to_tweet_id);
      if (added) {
        console.log(`[x-bot] Enqueued reply [${category}]: ${data.reply.slice(0, 60)}...`);
      } else {
        console.log(`[x-bot] Duplicate reply skipped for tweet ${data.reply_to_tweet_id}`);
      }
      return true;
    }

    // Handle quote
    if (data.quote && data.quote_tweet_id && data.quote.length <= 280 && data.quote.length >= 5) {
      const added = enqueueQuote(data.quote, category, data.quote_tweet_id);
      if (added) {
        console.log(`[x-bot] Enqueued quote [${category}]: ${data.quote.slice(0, 60)}...`);
      } else {
        console.log(`[x-bot] Duplicate quote skipped`);
      }
      return true;
    }

    // Handle standalone tweet (existing behavior)
    if (data.tweet && data.tweet.length <= 280 && data.tweet.length >= 10) {
      const added = enqueueTweet(data.tweet, category);
      if (added) {
        console.log(`[x-bot] Enqueued [${category}]: ${data.tweet.slice(0, 60)}...`);
      } else {
        console.log(`[x-bot] Duplicate skipped: ${data.tweet.slice(0, 40)}...`);
      }
    } else if (data.tweet) {
      console.warn(`[x-bot] Tweet rejected (length ${data.tweet?.length}): ${data.tweet?.slice(0, 40)}...`);
    }
  } catch {
    console.log(`[x-bot] Non-tweet IPC message ignored: ${text.slice(0, 60)}...`);
  }

  return true;
}
```

**Step 7: Update `getXBotStatus()` to include engagement stats**

Replace the existing `getXBotStatus()` function:

```typescript
export function getXBotStatus() {
  return {
    enabled: xEnabled,
    lastPostedAt: getLastPostedAt(),
    queueDepth: getPendingCount(),
    monthlyCount: getMonthlyCount(),
    monthlyLimit: X_MAX_MONTHLY_POSTS,
    dailyReplies: getDailyCount('reply'),
    dailyQuotes: getDailyCount('quote'),
    dailyReplyLimit: X_MAX_REPLIES_PER_DAY,
    dailyQuoteLimit: X_MAX_QUOTES_PER_DAY,
    engagementDisabled,
  };
}
```

**Step 8: Update `startXScheduler()` to add engagement jobs**

Replace the existing `startXScheduler()` function:

```typescript
export async function startXScheduler(userQueue: UserQueue): Promise<void> {
  initXBotTables();
  provisionXBot();

  xEnabled = verifyXCredentials();
  if (!xEnabled) {
    console.warn('[x-bot] X posting disabled — credentials invalid or missing');
    return;
  }

  console.log(`[x-bot] Scheduler started: ${X_POSTS_PER_DAY} posts/day across ${POSTING_WINDOWS.length} windows`);

  // Generation check — runs every minute, triggers once per day
  setInterval(() => {
    if (!shouldGenerate()) return;

    const today = new Date().toISOString().split('T')[0];
    lastGenerationDate = today;

    // Reset engagement state for new day
    engagementDisabled = false;
    consecutiveReadFailures = 0;

    console.log(`[x-bot] Triggering daily content generation for ${today}`);
    const prompt = buildGenerationPrompt();
    userQueue.sendMessage(X_BOT_USER_ID, prompt);

    // Schedule timeline scan 5 min after generation
    setTimeout(() => {
      console.log(`[x-bot] Triggering timeline scan for ${today}`);
      scanTimelines(userQueue).catch((err) => console.error('[x-bot] Timeline scan error:', err));
    }, SCAN_DELAY_MS);
  }, GENERATION_CHECK_INTERVAL_MS);

  // Mention check — runs every 30 minutes
  setInterval(() => {
    checkMentions(userQueue).catch((err) => console.error('[x-bot] Mention check error:', err));
  }, X_MENTION_CHECK_INTERVAL_MS);

  // Posting check — runs every 5 minutes
  setInterval(async () => {
    const { inWindow, windowIdx } = isInPostingWindow();
    if (!inWindow) {
      postsThisWindow = 0;
      currentWindowIdx = -1;
      return;
    }

    if (windowIdx !== currentWindowIdx) {
      postsThisWindow = 0;
      currentWindowIdx = windowIdx;
    }

    if (postsThisWindow >= POSTS_PER_WINDOW) return;

    if (Math.random() > 0.5) return;

    await tryPost();
    postsThisWindow++;
  }, POST_CHECK_INTERVAL_MS);
}
```

**Step 9: Verify it compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc --noEmit`
Expected: No errors

**Step 10: Commit**

```bash
git add src/x-scheduler.ts
git commit -m "feat(x-bot): add engagement engine — timeline scan, mentions, reply/quote posting"
```

---

### Task 6: Build, Test, and Deploy

**Files:**
- Modify: `gateway/.env.example`

**Step 1: Update .env.example with new vars**

Add after the existing X bot env vars:

```
X_USER_ID=                    # @SynthAGI numeric Twitter user ID
X_MAX_REPLIES_PER_DAY=3
X_MAX_QUOTES_PER_DAY=1
X_MENTION_CHECK_INTERVAL_MS=1800000
```

**Step 2: Full build**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npx tsc`
Expected: Compiles to `dist/` without errors

**Step 3: Commit and push**

```bash
git add .
git commit -m "feat(x-bot): engagement engine — replies, quotes, mention responses"
git push
```

**Step 4: Deploy to EC2**

Deploy the new/modified files to the EC2 instance via SSM (same base64 transfer method used for initial X bot deployment). Files to deploy:
- `dist/config.js`
- `dist/x-reader.js`
- `dist/x-poster.js`
- `dist/x-queue.js`
- `dist/x-scheduler.js`

Set the `X_USER_ID` environment variable on the server. To find the numeric user ID, check the X developer portal or look up @SynthAGI's user ID.

**Step 5: Restart the gateway service on EC2 and verify logs**

Check logs for:
- `[x-bot] Scheduler started: 8 posts/day across 4 windows`
- No import/compilation errors
- Engagement stats visible in `GET /api/x-bot/status`
