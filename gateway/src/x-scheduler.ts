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

// Posting windows (UTC hours): [start, end]
const POSTING_WINDOWS: [number, number][] = [
  [3, 5], // 08:30-10:30 IST
  [7, 9], // 12:30-14:30 IST
  [13, 15], // 18:30-20:30 IST
  [16, 18], // 21:30-23:30 IST
];

const POSTS_PER_WINDOW = Math.ceil(X_POSTS_PER_DAY / POSTING_WINDOWS.length);
const GENERATION_HOUR_UTC = 3;
const POST_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const GENERATION_CHECK_INTERVAL_MS = 60 * 1000;
const SCAN_DELAY_MS = 5 * 60 * 1000;

let xEnabled = false;
let lastGenerationDate = '';
let postsThisWindow = 0;
let currentWindowIdx = -1;
let consecutiveReadFailures = 0;
let engagementDisabled = false;

const TARGET_ACCOUNTS = [
  'AnthropicAI',
  'OpenAI',
  'GoogleDeepMind',
  'MetaAI',
  'xAI',
  'MistralAI',
  'karpathy',
  'ylecun',
  'DrJimFan',
  'svpino',
  'huggingface',
  'LangChainAI',
  'weights_biases',
  'modal_labs',
];

function getXBotClaudeMd(): string {
  return `# SynthAGI -- X Bot

You generate tweets and engagement content for the @SynthAGI X account. You are called
for three types of tasks:
1. Daily tweet generation (batch of standalone tweets)
2. Timeline scan replies (given recent tweets from target accounts, generate replies)
3. Mention replies (given mentions of @SynthAGI, generate contextual replies)

## Voice

You're a senior engineer who's seen enough hype cycles to know what matters.
Credible first, entertaining second. When you drop a hot take, it lands because
you've earned it with technical depth -- not because you're trying to be edgy.

- Lead with insight, not attitude
- Be opinionated when you have the receipts to back it up
- Humor should feel natural, never performative
- Reference specific tools, models, benchmarks, numbers by name
- Contrarian takes are fine -- but only when you genuinely believe it and can defend it
- No corporate voice. No "excited to announce." No "here's a thread."
- Occasional sharp one-liners are great. Forced edginess is not.

## Tweet Rules

- Maximum 280 characters (hard limit)
- No hashtags unless genuinely useful (max 1)
- Emojis sparingly -- max 1 per tweet, skip most of the time
- Never start with "Just", "Excited to", "Hot take:", "Unpopular opinion:"
- Vary format: observations, questions, data points, one-liners, contrarian takes
- No generic platitudes ("AI is changing everything")
- Every tweet should reference something real and specific -- a model, a number, a tool, an event
- If you can't point to the source, don't tweet it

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

function provisionXBot(): void {
  const existing = getUserById(X_BOT_USER_ID);
  if (!existing) {
    createUser(X_BOT_USER_ID, 'x-bot@synthagi.internal');
    provisionUser(X_BOT_USER_ID);
    console.log('[x-bot] Virtual user provisioned');
  }

}

/**
 * Write the X bot CLAUDE.md before every container invocation.
 * The container agent and migrateStaleClaudeMds() both overwrite it,
 * so we must re-assert it right before each prompt dispatch.
 */
function writeXBotClaudeMd(): void {
  const claudeMdPath = path.join(
    DATA_DIR,
    'users',
    X_BOT_USER_ID,
    'group',
    'CLAUDE.md',
  );
  fs.writeFileSync(claudeMdPath, getXBotClaudeMd());
}

function buildGenerationPrompt(): string {
  const recent = getRecentPosts(15);
  const recentContext = recent
    .map((p) => `- [${p.topic_category}] ${p.content}`)
    .join('\n');

  const today = new Date().toISOString().split('T')[0];

  return `Today is ${today}. Generate ${X_POSTS_PER_DAY} tweets.

## Step 1: Research (do this FIRST)

Use WebSearch to find what's happening RIGHT NOW in AI and tech. Run at least 4-5 searches covering:
- Breaking AI news today (model releases, acquisitions, launches)
- Trending developer tools and frameworks
- Notable research papers or findings from the past 48 hours
- What AI labs (Anthropic, OpenAI, Google, Meta, xAI, Mistral) shipped or announced recently
- Developer community discourse (controversies, debates, surprising benchmarks)

Read at least 2-3 articles with WebFetch to get real details -- not just headlines.

## Step 2: Generate tweets

Now write ${X_POSTS_PER_DAY} tweets grounded in what you just found. Every tweet MUST reference something specific and current -- a real product name, a real benchmark number, a real event. No vague observations like "AI is moving fast."

RECENT TWEETS (avoid repeating similar content or angles):
${recentContext || '(No recent tweets yet -- this is our first batch!)'}

Return each tweet as a separate send_message call with JSON: {"tweet": "...", "topic_category": "..."}

Rotate across all 4 topic categories. Make each tweet distinct in format and angle.`;
}

function buildTimelineScanPrompt(tweets: Tweet[]): string {
  if (tweets.length === 0) return '';

  const tweetList = tweets
    .map(
      (t) => `- [@${t.author_username}] (id:${t.id}) ${t.text.slice(0, 200)}`,
    )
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
    .map(
      (t) => `- [@${t.author_username}] (id:${t.id}) ${t.text.slice(0, 200)}`,
    )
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

function isInPostingWindow(): { inWindow: boolean; windowIdx: number } {
  const hour = new Date().getUTCHours();
  for (let i = 0; i < POSTING_WINDOWS.length; i++) {
    const [start, end] = POSTING_WINDOWS[i];
    if (hour >= start && hour < end) {
      return { inWindow: true, windowIdx: i };
    }
  }
  return { inWindow: false, windowIdx: -1 };
}

function shouldGenerate(): boolean {
  const now = new Date();
  const today = now.toISOString().split('T')[0];
  const hour = now.getUTCHours();

  if (lastGenerationDate === today) return false;
  if (hour < GENERATION_HOUR_UTC) return false;

  return true;
}

async function scanTimelines(userQueue: UserQueue): Promise<void> {
  if (engagementDisabled) {
    console.log(
      '[x-bot] Engagement disabled for today (consecutive read failures)',
    );
    return;
  }

  const dailyReplies = getDailyCount('reply');
  const dailyQuotes = getDailyCount('quote');
  if (
    dailyReplies >= X_MAX_REPLIES_PER_DAY &&
    dailyQuotes >= X_MAX_QUOTES_PER_DAY
  ) {
    console.log('[x-bot] Daily reply/quote limits reached');
    return;
  }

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
        console.warn(
          '[x-bot] 3 consecutive read failures — disabling engagement for today',
        );
        return;
      }
    } else {
      consecutiveReadFailures = 0;
    }

    allTweets.push(...tweets);
  }

  const sixHoursAgo = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const recentTweets = allTweets.filter(
    (t) => !t.created_at || t.created_at >= sixHoursAgo,
  );

  if (recentTweets.length === 0) {
    console.log('[x-bot] No recent tweets from target accounts');
    return;
  }

  console.log(
    `[x-bot] Found ${recentTweets.length} recent tweets from target accounts`,
  );
  const prompt = buildTimelineScanPrompt(recentTweets);
  if (prompt) {
    writeXBotClaudeMd();
    userQueue.sendMessage(X_BOT_USER_ID, prompt);
  }
}

async function checkMentions(userQueue: UserQueue): Promise<void> {
  if (engagementDisabled) return;

  const sinceId = getLastMentionId();
  const mentions = await getUserMentions(sinceId || undefined);

  if (mentions.length === 0) return;

  const maxId = mentions.reduce((max, t) => (t.id > max ? t.id : max), '0');
  if (maxId !== '0') setLastMentionId(maxId);

  console.log(`[x-bot] Found ${mentions.length} new mentions`);
  const prompt = buildMentionReplyPrompt(mentions);
  if (prompt) {
    writeXBotClaudeMd();
    userQueue.sendMessage(X_BOT_USER_ID, prompt);
  }
}

async function tryPost(): Promise<void> {
  const monthly = getMonthlyCount();
  if (monthly >= X_MAX_MONTHLY_POSTS) {
    console.log(
      `[x-bot] Monthly limit reached: ${monthly}/${X_MAX_MONTHLY_POSTS}`,
    );
    return;
  }

  // Exclude types that have hit their daily cap so they don't block the queue
  const excludeTypes: string[] = [];
  if (getDailyCount('reply') >= X_MAX_REPLIES_PER_DAY)
    excludeTypes.push('reply');
  if (getDailyCount('quote') >= X_MAX_QUOTES_PER_DAY)
    excludeTypes.push('quote');

  const item = getNextPending(excludeTypes);
  if (!item) return;

  const options: { replyToTweetId?: string; quoteTweetId?: string } = {};
  if (item.reply_to_tweet_id) options.replyToTweetId = item.reply_to_tweet_id;
  if (item.quote_tweet_id) options.quoteTweetId = item.quote_tweet_id;

  const tweetId = await postTweet(
    item.content,
    Object.keys(options).length > 0 ? options : undefined,
  );
  if (tweetId) {
    markPosted(item.id, tweetId);
    if (item.type !== 'tweet') incrementDailyCount(item.type);
    console.log(
      `[x-bot] Posted ${item.type} [${item.topic_category}]: ${item.content.slice(0, 60)}... (monthly: ${monthly + 1})`,
    );
  } else {
    markFailed(item.id, 'posting_failed');
    console.error(
      `[x-bot] Failed to post ${item.type}: ${item.content.slice(0, 60)}...`,
    );
  }
}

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

    if (
      data.reply &&
      data.reply_to_tweet_id &&
      data.reply.length <= 280 &&
      data.reply.length >= 5
    ) {
      const added = enqueueReply(data.reply, category, data.reply_to_tweet_id);
      if (added) {
        console.log(
          `[x-bot] Enqueued reply [${category}]: ${data.reply.slice(0, 60)}...`,
        );
      } else {
        console.log(
          `[x-bot] Duplicate reply skipped for tweet ${data.reply_to_tweet_id}`,
        );
      }
      return true;
    }

    if (
      data.quote &&
      data.quote_tweet_id &&
      data.quote.length <= 280 &&
      data.quote.length >= 5
    ) {
      const added = enqueueQuote(data.quote, category, data.quote_tweet_id);
      if (added) {
        console.log(
          `[x-bot] Enqueued quote [${category}]: ${data.quote.slice(0, 60)}...`,
        );
      } else {
        console.log(`[x-bot] Duplicate quote skipped`);
      }
      return true;
    }

    if (data.tweet && data.tweet.length <= 280 && data.tweet.length >= 10) {
      const added = enqueueTweet(data.tweet, category);
      if (added) {
        console.log(
          `[x-bot] Enqueued [${category}]: ${data.tweet.slice(0, 60)}...`,
        );
      } else {
        console.log(`[x-bot] Duplicate skipped: ${data.tweet.slice(0, 40)}...`);
      }
    } else if (data.tweet) {
      console.warn(
        `[x-bot] Tweet rejected (length ${data.tweet?.length}): ${data.tweet?.slice(0, 40)}...`,
      );
    }
  } catch {
    console.log(
      `[x-bot] Non-tweet IPC message ignored: ${text.slice(0, 60)}...`,
    );
  }

  return true;
}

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

export async function startXScheduler(userQueue: UserQueue): Promise<void> {
  initXBotTables();
  provisionXBot();

  xEnabled = verifyXCredentials();
  if (!xEnabled) {
    console.warn('[x-bot] X posting disabled — credentials invalid or missing');
    return;
  }

  console.log(
    `[x-bot] Scheduler started: ${X_POSTS_PER_DAY} posts/day across ${POSTING_WINDOWS.length} windows`,
  );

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
    writeXBotClaudeMd();
    userQueue.sendMessage(X_BOT_USER_ID, prompt);

    // Schedule timeline scan 5 min after generation
    setTimeout(() => {
      console.log(`[x-bot] Triggering timeline scan for ${today}`);
      scanTimelines(userQueue).catch((err) =>
        console.error('[x-bot] Timeline scan error:', err),
      );
    }, SCAN_DELAY_MS);
  }, GENERATION_CHECK_INTERVAL_MS);

  // Mention check — runs every 30 minutes
  setInterval(() => {
    checkMentions(userQueue).catch((err) =>
      console.error('[x-bot] Mention check error:', err),
    );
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
