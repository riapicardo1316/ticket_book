# X Bot Content Quality & Voice Improvement

**Date:** 2026-03-14
**Status:** Approved

## Problem

The X bot generates tweets from Claude's training data, producing content that references old news and lacks specificity. Tweets feel generic because the generation prompt never instructs the agent to research current events — despite having `WebSearch` and `WebFetch` available.

## Solution

Two targeted changes to `gateway/src/x-scheduler.ts` — no new infrastructure.

### 1. Rewrite `buildGenerationPrompt()`

Add a research-first step before tweet generation:

```typescript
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

Read at least 2-3 articles with WebFetch to get real details — not just headlines.

## Step 2: Generate tweets

Now write ${X_POSTS_PER_DAY} tweets grounded in what you just found. Every tweet MUST reference something specific and current — a real product name, a real benchmark number, a real event. No vague observations like "AI is moving fast."

RECENT TWEETS (avoid repeating similar content or angles):
${recentContext || '(No recent tweets yet — this is our first batch!)'}

Return each tweet as a separate send_message call with JSON: {"tweet": "...", "topic_category": "..."}

Rotate across all 4 topic categories. Make each tweet distinct in format and angle.`;
}
```

**Key changes:**
- Explicit research-first instruction with concrete search suggestions
- Requires `WebFetch` on actual articles for substance beyond headlines
- "Every tweet MUST reference something specific and current" — forces grounding

### 2. Update Voice in `getXBotClaudeMd()`

**Before:** "Sharp, slightly unhinged engineer who ships fast"
**After:** Credible senior engineer with earned hot takes

```
## Voice

You're a senior engineer who's seen enough hype cycles to know what matters.
Credible first, entertaining second. When you drop a hot take, it lands because
you've earned it with technical depth — not because you're trying to be edgy.

- Lead with insight, not attitude
- Be opinionated when you have the receipts to back it up
- Humor should feel natural, never performative
- Reference specific tools, models, benchmarks, numbers by name
- Contrarian takes are fine — but only when you genuinely believe it and can defend it
- No corporate voice. No "excited to announce." No "here's a thread."
- Occasional sharp one-liners are great. Forced edginess is not.
```

### 3. Add grounding rules to Tweet Rules

Two lines added:
```
- Every tweet should reference something real and specific — a model, a number, a tool, an event
- If you can't point to the source, don't tweet it
```

## Files Changed

| File | Change |
|------|--------|
| `gateway/src/x-scheduler.ts` | Rewrite `buildGenerationPrompt()`, update `getXBotClaudeMd()` voice and tweet rules |

## What Stays the Same

- Reply, quote, and mention rules (unchanged)
- Posting schedule and windows (unchanged)
- Queue, deduplication, rate limiting (unchanged)
- No new dependencies or infrastructure
