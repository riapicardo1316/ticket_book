# SynthAGI Engagement Engine Design

**Goal:** Add reply, quote-tweet, and mention-response capabilities to the @SynthAGI X bot to drive community engagement and traffic to getsynth.io.

**Architecture:** Three daily container jobs (generate tweets, scan timelines, check mentions) feed a unified content queue. The gateway handles all X API calls via IPC tasks. Conservative engagement limits (2-3 replies/day, 1 quote/day) to build reputation organically.

---

## 1. Architecture Overview

The engagement engine adds two new phases to the existing daily flow:

1. **Generate standalone tweets** (existing, 03:00 UTC)
2. **Scan target timelines** (NEW, 03:05 UTC) — reads recent tweets from ~25 AI/tech accounts, container scores relevance and generates replies
3. **Check mentions** (NEW, every 30 min) — reads @SynthAGI mentions, container generates contextual replies

All three phases use the same pattern: gateway sends IPC task to container, container processes with Claude, returns results via `send_message`, gateway enqueues to `x_content_queue`.

## 2. Target Accounts & Read Strategy

### Target list (~25 accounts)

**Big AI Labs:**
- @AnthropicAI, @OpenAI, @GoogleDeepMind, @MetaAI, @xAI, @MistralAI

**Prominent Researchers/Builders:**
- @kaborojevic, @sama, @demaborojevic, @ylecun, @DrJimFan, @svpino, @karpathy, @swaborojevic

**AI/Dev Community:**
- @huggingface, @LangChainAI, @weights_biases, @modal_labs

### IPC Tasks

**`gw_x_read_timeline`** — Container requests recent tweets from target accounts:
```json
{"task": "gw_x_read_timeline", "accounts": ["@AnthropicAI", "@OpenAI"], "since_hours": 6}
```
Gateway calls `GET /2/tweets/search/recent?query=from:AnthropicAI OR from:OpenAI`, filters to last 6 hours, returns results to container.

**`gw_x_read_mentions`** — Container requests recent @SynthAGI mentions:
```json
{"task": "gw_x_read_mentions", "since_id": "last_seen_mention_id"}
```
Gateway calls `GET /2/users/:id/mentions`, returns new mentions.

## 3. Relevance Scoring & Reply Generation

The container receives timeline data and scores each tweet for reply-worthiness:

**Score criteria (Claude evaluates):**
- Technical substance (not just announcements/marketing)
- Opportunity to add genuine insight
- Alignment with SynthAGI's voice and expertise
- Recency (< 6 hours old)

**Hard filters:**
- Skip retweets, self-replies, threads (only reply to original tweets)
- Skip tweets with < 10 engagement (not worth the API credit)
- Max 2-3 replies per scan, 1 quote-tweet

**Reply rules:**
- Add genuine technical insight, not "great point!"
- Match the tone of the original tweet
- Keep under 200 chars when possible (leave room for conversation)
- Never sycophantic, never argumentative for its own sake
- Link to getsynth.io only when genuinely relevant (rare)

## 4. Gateway IPC Tasks & Schema Changes

### New file: `x-reader.ts`

```typescript
export async function searchRecentTweets(query: string, maxResults: number): Promise<Tweet[]>
export async function getUserMentions(userId: string, sinceId?: string): Promise<Tweet[]>
```

Both use OAuth 1.0a signing (same as x-poster.ts) with GET requests.

### Schema changes to `x-queue.ts`

**`x_content_queue` new columns:**
- `type TEXT DEFAULT 'tweet'` — values: `tweet`, `reply`, `quote`
- `reply_to_tweet_id TEXT` — target tweet ID for replies
- `quote_tweet_id TEXT` — target tweet ID for quotes

**New table: `x_user_cache`**
```sql
CREATE TABLE IF NOT EXISTS x_user_cache (
  user_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  last_fetched_tweet_id TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
```

**New table: `x_daily_counter`**
```sql
CREATE TABLE IF NOT EXISTS x_daily_counter (
  date TEXT NOT NULL,
  type TEXT NOT NULL,
  count INTEGER DEFAULT 0,
  PRIMARY KEY (date, type)
);
```

### Reply dedup

Before enqueueing a reply, check:
```sql
SELECT 1 FROM x_content_queue WHERE reply_to_tweet_id = ?
```
Only one reply per target tweet.

## 5. Posting Changes

**`postTweet()` signature update:**
```typescript
export async function postTweet(
  text: string,
  options?: { replyToTweetId?: string; quoteTweetId?: string }
): Promise<string | null>
```

Request body changes by type:
- **Reply:** `{ text, reply: { in_reply_to_tweet_id: "..." } }`
- **Quote tweet:** `{ text, quote_tweet_id: "..." }`
- **Standalone:** `{ text }` (unchanged)

OAuth signing unchanged — JSON body is not part of OAuth signature.

## 6. Scheduling Changes

### Updated daily flow

| Time (UTC) | Job | Frequency |
|------------|-----|-----------|
| 03:00 | Generate standalone tweets | Once/day |
| 03:05 | Scan target timelines | Once/day |
| Every 30 min | Check mentions | ~48x/day |
| In posting windows | Post from queue | Every 5 min |

### Queue ordering

Replies and quotes are time-sensitive, so they post first:
```sql
ORDER BY type != 'tweet' DESC, scheduled_for ASC, created_at ASC
```

### Daily caps

```typescript
X_MAX_REPLIES_PER_DAY = 3
X_MAX_QUOTES_PER_DAY = 1
```

Tracked in `x_daily_counter` table, reset naturally by date key.

## 7. Error Handling

**Read API failures:**
- On failure: log error, skip cycle, retry next interval
- 3 consecutive failures: disable engagement for rest of day (resets at generation time)

**Stale reply prevention:**
- Tweets > 6 hours old are not replied to
- Enforced at both gateway (filter) and container (prompt instruction) level

**Duplicate reply prevention:**
- `reply_to_tweet_id` uniqueness check before enqueue
- Existing `content_hash` dedup still applies

**Estimated daily credit usage:**
- Timeline reads: ~25 credits/day
- Mention checks: ~48 credits/day
- Posts (tweets + replies + quotes): ~12 credits/day
- **Total additional:** ~85 credits/day

## 8. Implementation Summary

### New files
| File | Purpose |
|------|---------|
| `x-reader.ts` | `searchRecentTweets()`, `getUserMentions()` — X API v2 GET with OAuth |

### Modified files
| File | Changes |
|------|---------|
| `x-poster.ts` | Add `replyToTweetId`, `quoteTweetId` options to `postTweet()` |
| `x-queue.ts` | Add `type`, `reply_to_tweet_id`, `quote_tweet_id` columns; `x_user_cache` table; `x_daily_counter` table; reply dedup |
| `x-scheduler.ts` | Timeline scan job, mention check job, daily caps, engagement disable flag |
| `config.ts` | `X_MENTION_CHECK_INTERVAL_MS`, `X_MAX_REPLIES_PER_DAY`, `X_MAX_QUOTES_PER_DAY` |
| `index.ts` | Handle `gw_x_read_timeline`, `gw_x_read_mentions` IPC tasks |
| `api.ts` | Extend `/api/x-bot/status` with engagement stats |

### Container CLAUDE.md additions
- Target account list
- Reply generation rules (relevance scoring, voice, no sycophancy)
- Quote-tweet guidelines (add insight, not just commentary)
- Mention reply rules (helpful, brief, rare CTA)

### Implementation order
1. Schema migrations (x-queue.ts)
2. x-reader.ts (read API)
3. x-poster.ts (reply/quote support)
4. x-scheduler.ts (new jobs)
5. Container CLAUDE.md (engagement prompts)
6. Config + index.ts + api.ts wiring
7. Deploy with dry-run mode first
