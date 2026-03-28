# X Bot Content Quality Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make the X bot generate tweets grounded in current news by adding web research instructions to the generation prompt, and update the voice to be credible-first.

**Architecture:** Prompt-only changes in `gateway/src/x-scheduler.ts`. No new files, dependencies, or infrastructure. Two functions modified: `getXBotClaudeMd()` (voice + tweet rules) and `buildGenerationPrompt()` (research-first instructions).

**Tech Stack:** TypeScript (gateway)

---

### Task 1: Update Voice and Tweet Rules in `getXBotClaudeMd()`

**Files:**
- Modify: `gateway/src/x-scheduler.ts:82-103`

**Step 1: Replace the Voice section (lines 82-94)**

Replace:
```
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
```

With:
```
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
```

**Step 2: Add grounding rules to Tweet Rules section (after line 103)**

After the line `- No generic platitudes ("AI is changing everything")`, add:
```
- Every tweet should reference something real and specific -- a model, a number, a tool, an event
- If you can't point to the source, don't tweet it
```

**Step 3: Verify the build compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npm run build`
Expected: No errors

**Step 4: Commit**

```bash
git add gateway/src/x-scheduler.ts
git commit -m "feat(x-bot): update voice to credible senior engineer tone"
```

---

### Task 2: Rewrite `buildGenerationPrompt()` with Research-First Instructions

**Files:**
- Modify: `gateway/src/x-scheduler.ts:179-195`

**Step 1: Replace `buildGenerationPrompt()` function body**

Replace the entire function (lines 179-195) with:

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

Read at least 2-3 articles with WebFetch to get real details -- not just headlines.

## Step 2: Generate tweets

Now write ${X_POSTS_PER_DAY} tweets grounded in what you just found. Every tweet MUST reference something specific and current -- a real product name, a real benchmark number, a real event. No vague observations like "AI is moving fast."

RECENT TWEETS (avoid repeating similar content or angles):
${recentContext || '(No recent tweets yet -- this is our first batch!)'}

Return each tweet as a separate send_message call with JSON: {"tweet": "...", "topic_category": "..."}

Rotate across all 4 topic categories. Make each tweet distinct in format and angle.`;
}
```

**Step 2: Verify the build compiles**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npm run build`
Expected: No errors

**Step 3: Commit**

```bash
git add gateway/src/x-scheduler.ts
git commit -m "feat(x-bot): add web research step to tweet generation prompt"
```

---

### Task 3: Flush Existing Stale Queue

**Files:**
- None (database operation)

**Step 1: Clear pending tweets from the queue**

The user wants to flush existing stale content. Run a SQL command against the gateway's SQLite database to remove all pending (unposted) tweets:

```bash
cd /Users/sidgraph/proactive-agents/gateway
sqlite3 data/gateway.db "DELETE FROM x_content_queue WHERE status = 'pending';"
```

**Step 2: Verify queue is empty**

```bash
sqlite3 data/gateway.db "SELECT COUNT(*) FROM x_content_queue WHERE status = 'pending';"
```
Expected: `0`

**Step 3: Commit (no code change — just note in commit for traceability)**

No commit needed — this is a runtime data operation.

---

### Task 4: Rebuild and Restart

**Step 1: Rebuild gateway**

Run: `cd /Users/sidgraph/proactive-agents/gateway && npm run build`
Expected: No errors

**Step 2: Restart the service**

```bash
launchctl kickstart -k gui/$(id -u)/com.nanoclaw
```

**Step 3: Verify X bot picks up new CLAUDE.md**

The `provisionXBot()` function only writes CLAUDE.md if the user doesn't exist. Since the virtual user already exists, we need to manually update the CLAUDE.md:

```bash
# Find the x-bot user directory
ls /Users/sidgraph/proactive-agents/gateway/data/users/
# Then update the CLAUDE.md (path depends on X_BOT_USER_ID value)
```

Alternatively, delete the virtual user row so `provisionXBot()` re-provisions with the new CLAUDE.md on next restart.
