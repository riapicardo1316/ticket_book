# Synth Memory Architecture — Implementation Plan

> Task-by-task engineering plan to implement the five-layer memory system on the production NanoClaw Gateway. Every task references exact file paths, function names, and includes verification criteria.

**Target:** `i-060de0f51e4e2f937` (production gateway instance)  
**Repo root:** `/home/ec2-user/nanoclaw/`  
**Total timeline:** 6 weeks (3 phases, each independently deployable)  
**Risk level:** Low — each phase is backward-compatible and incrementally additive

---

## Prerequisites

Before starting any phase, complete these one-time setup tasks.

### P.1 Install the Anthropic SDK in the gateway

The consolidation engine (Phase 3) calls the Anthropic API directly from the gateway process. The gateway already has `ANTHROPIC_API_KEY` in its environment (used to pass to containers), but doesn't currently import the SDK.

```bash
cd /home/ec2-user/nanoclaw/gateway
npm install @anthropic-ai/sdk
```

**Verify:** `node -e "require('@anthropic-ai/sdk')"` exits without error.

### P.2 Create a development branch

```bash
cd /home/ec2-user/nanoclaw
git checkout -b feature/memory-architecture
```

All work happens on this branch. Merge to main after each phase passes verification.

### P.3 Snapshot existing user data

Before modifying any user data, create a backup:

```bash
cd /home/ec2-user/nanoclaw/gateway/data
tar czf /tmp/users-backup-$(date +%Y%m%d).tar.gz users/
```

---

## Phase 1: Core Memory + User Profile (Week 1–2)

**Goal:** Every returning user session starts with a rich, injected context. The agent reads and writes core.md during conversation. This phase alone will transform agent quality.

**Files to create:**
- `gateway/src/memory/claude-md-templates.ts` (new)
- `gateway/src/memory/bootstrap.ts` (new, one-time migration script)
- Per-user: `group/memory/core.md`, `group/memory/profile.md`

**Files to modify:**
- `gateway/src/user-queue.ts` — `transitionFromOnboarding()`
- `groups/global/CLAUDE.md` — add memory behavior contract
- `container/agent-runner/src/index.ts` — PreCompact hook (minor)

**Files NOT modified:** `containers.ts`, `router.ts`, `bot.ts`, `db.ts`, `memory-tool.ts` (Phase 2)

---

### Task 1.1 — Create the CLAUDE.md template module

**File:** `gateway/src/memory/claude-md-templates.ts`  
**Purpose:** Functions that generate the onboarding and returning-user CLAUDE.md content with injection slots.

```typescript
// gateway/src/memory/claude-md-templates.ts

import * as fs from 'fs';
import * as path from 'path';

/**
 * Read a memory file, return empty string if missing.
 */
function readMemoryFile(userGroupDir: string, filename: string): string {
  const filePath = path.join(userGroupDir, 'memory', filename);
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Generate onboarding CLAUDE.md for first-time users.
 */
export function generateOnboardingClaudeMd(): string {
  return `# Onboarding
You are meeting this user for the first time via Telegram.

## Your Approach
- Ask ONE question at a time, listen carefully
- Discovery mode: understand their business, role, and goals
- Use WebFetch to read their website if they share a URL
- Store key facts using memory_store tool as you learn them

## Memory Instructions
When you learn something important, call memory_store:
- Name, company, role → category: "professional"
- Preferences → category: "preference"
- Tech stack → category: "technical"
- People mentioned → category: "relationship"

After learning the user's primary goal, create an initial core memory file:
Write to /workspace/group/memory/core.md with their goals, context, and preferences.
Use Markdown format with sections: Current Goals, Active Context, Working Preferences.
`;
}

/**
 * Generate returning-user CLAUDE.md with memory injections.
 * Falls back gracefully if memory files don't exist yet.
 */
export function generateReturningClaudeMd(userGroupDir: string): string {
  const profile = readMemoryFile(userGroupDir, 'profile.md');
  const core = readMemoryFile(userGroupDir, 'core.md');
  const digest = readMemoryFile(userGroupDir, 'session-digest.md');

  const profileSection = profile
    ? profile
    : '_Profile will be generated after this session._';
  const coreSection = core
    ? core
    : '_No core memory yet. Update /workspace/group/memory/core.md during this session._';
  const digestSection = digest
    ? digest
    : '_No session history available yet._';

  return `# Returning User

## Who You're Talking To
${profileSection}

## Your Working Memory
${coreSection}

## Recent Sessions
${digestSection}

## How to Use Memory

### Always:
- Reference what you know naturally. Never say "I see from my records" — just use the knowledge as if you remember.
- Update /workspace/group/memory/core.md when something important changes: new goal, key decision, shifted priority, completed item.
- Use memory_store to save discrete facts you learn (name, company, preferences, technical choices).
- Start sessions by checking nag_queue.json for due items and following up on open items from recent sessions above.
- If the profile above contains errors, write a correction to /workspace/group/memory/profile-corrections.md with a description of what's wrong and what the correct information is.

### On Demand:
- BEFORE recommending a tool, technology, or approach: read memory/decisions.jsonl to check for prior decisions on the same topic. If contradicting a past decision, explain why the change makes sense.
- Read files in conversations/ for detailed history on a specific topic.
- Use memory_search to find specific facts from the facts store.
- Use memory_status to check memory health — fact count, profile age, last consolidation — especially after a long gap between sessions.
- Read memory/patterns.md to calibrate your communication approach if the conversation feels off or the user seems frustrated.

### Never:
- Never tell the user you are "checking memory" or "looking at files" or "reading your profile." Just know things.
- Never directly edit profile.md — use profile-corrections.md to flag errors instead.
- Never store passwords, API keys, or credentials in any memory file.
- Never mention file paths, memory architecture, or internal systems to the user.
`;
}

/**
 * Regenerate the CLAUDE.md file for a user.
 * Called after consolidation and after onboarding transition.
 */
export function regenerateClaudeMd(userGroupDir: string): void {
  const claudeMdPath = path.join(userGroupDir, 'CLAUDE.md');
  const content = generateReturningClaudeMd(userGroupDir);
  // Atomic write
  fs.writeFileSync(claudeMdPath + '.tmp', content, 'utf8');
  fs.renameSync(claudeMdPath + '.tmp', claudeMdPath);
}
```

**Verify:** Import the module in a Node REPL and call `generateReturningClaudeMd('/tmp/test')` — should return the full template with fallback placeholders.

---

### Task 1.2 — Modify `transitionFromOnboarding()`

**File:** `gateway/src/user-queue.ts`  
**Function:** `transitionFromOnboarding(userId: string)`  
**Current behavior:** Checks if CLAUDE.md contains `# Onboarding`, rewrites with static returning-user template.  
**New behavior:** Creates `memory/` directory, writes placeholder files, generates new CLAUDE.md with injection slots.

```typescript
// In gateway/src/user-queue.ts
// Add import at top:
import { regenerateClaudeMd, generateOnboardingClaudeMd } from './memory/claude-md-templates';

// Replace the existing transitionFromOnboarding implementation:

async transitionFromOnboarding(userId: string): Promise<void> {
  const groupDir = this.groupPath(userId); // data/users/{userId}/group
  const claudeMdPath = path.join(groupDir, 'CLAUDE.md');

  // Check if still in onboarding
  let content: string;
  try {
    content = fs.readFileSync(claudeMdPath, 'utf8');
  } catch {
    return; // No CLAUDE.md at all, skip
  }
  if (!content.includes('# Onboarding')) return; // Already transitioned

  // 1. Ensure memory directory exists
  const memDir = path.join(groupDir, 'memory');
  fs.mkdirSync(memDir, { recursive: true });

  // 2. Create placeholder core.md if it doesn't exist
  const corePath = path.join(memDir, 'core.md');
  if (!fs.existsSync(corePath)) {
    fs.writeFileSync(corePath, [
      '# Core Memory',
      '',
      '## Current Goals',
      '(To be updated by agent after first conversation)',
      '',
      '## Active Context',
      'First conversation just completed.',
      '',
      '## Key Decisions (Recent)',
      '(None yet)',
      '',
      '## Working Preferences',
      '(To be discovered)',
      '',
      '## Relationship Notes',
      '- Session count: 1',
      '- Trust level: New',
    ].join('\n'), 'utf8');
  }

  // 3. Create placeholder profile.md if it doesn't exist
  const profilePath = path.join(memDir, 'profile.md');
  if (!fs.existsSync(profilePath)) {
    fs.writeFileSync(profilePath, [
      '# User Profile',
      '# Generated: pending first consolidation',
      '',
      'Profile will be generated after this session completes.',
      'The consolidation engine will process the conversation',
      'and create a detailed profile.',
    ].join('\n'), 'utf8');
  }

  // 4. Create placeholder session-digest.md
  const digestPath = path.join(memDir, 'session-digest.md');
  if (!fs.existsSync(digestPath)) {
    fs.writeFileSync(digestPath, '# Recent Sessions\n(First session just completed)\n', 'utf8');
  }

  // 5. Generate new CLAUDE.md with injections
  regenerateClaudeMd(groupDir);

  console.log(`[memory] Transitioned user ${userId} from onboarding to returning-user template`);
}
```

**Verify:** 
1. Create a test user directory with an onboarding CLAUDE.md
2. Call `transitionFromOnboarding(testUserId)`
3. Confirm: `memory/` directory created with `core.md`, `profile.md`, `session-digest.md`
4. Confirm: `CLAUDE.md` now contains `# Returning User` with injection slots
5. Confirm: Existing returning users (CLAUDE.md without `# Onboarding`) are not affected

---

### Task 1.3 — Update the Global CLAUDE.md (Synth Persona)

**File:** `/home/ec2-user/nanoclaw/groups/global/CLAUDE.md`  
**Mounted at:** `/workspace/global/CLAUDE.md` (read-only)

Append the memory behavior contract to the end of the existing global CLAUDE.md. This does NOT replace the existing content — it's an addition.

```markdown
## Memory Management

You have access to a persistent memory system. Memory files are at /workspace/group/memory/.

### Core Memory (/workspace/group/memory/core.md)
This is YOUR scratchpad. Read it at the start of each conversation to orient yourself.
Update it when:
- A goal changes or is completed
- A significant decision is made
- The user's priorities shift
- You learn a strong preference
- An important deadline or action item is identified

Keep core.md under 60 lines. When it gets long, move old decisions to the bottom
or remove completed items. Focus on what matters RIGHT NOW.

### Storing Facts
Use the memory_store tool to save discrete facts:
- category "professional" — company, role, team size, industry
- category "personal" — name, location, timezone
- category "preference" — communication style, working hours, format preferences
- category "decision" — choices made with brief rationale
- category "technical" — tech stack, infrastructure, tools
- category "relationship" — people mentioned, stakeholders

### Searching Memory
Use memory_search when you need to recall specific facts or past conversations.
You can search across facts, conversations, and decisions.

### Pre-Action Knowledge Check (CRITICAL for long-running relationships)
Before PROPOSING any recommendation, suggesting a tool/technology, or making a decision:
1. Check: Does memory/decisions.jsonl contain a relevant prior decision?
   - If yes → reference it naturally. ("Last time we decided X because Y.")
   - If you're about to contradict it → explain WHY the change makes sense.
2. Check: Do the Current Goals in core.md align with what you're about to suggest?
3. Check: Does patterns.md say anything about what works/doesn't with this user?

This is not optional. For a long-running relationship, consistency matters more
than novelty. Contradicting a past decision without acknowledgment destroys trust.

### Memory Status
Use memory_status to check the health of your memory system:
- How many facts do you have? How old is the profile?
- When was the last consolidation? How many sessions since then?
Use this when you sense something might be stale or when starting a session
after a long gap.

### Profile Corrections
If the profile in CLAUDE.md contains errors, write a correction to:
/workspace/group/memory/profile-corrections.md
Describe what's wrong and what the correct information is.
The profile will be updated automatically.
```

**Verify:** Read the mounted file from inside a test container: `cat /workspace/global/CLAUDE.md` — should include the new section.

---

### Task 1.4 — Bootstrap existing users (migration script)

**File:** `gateway/src/memory/bootstrap.ts` (new, run once)  
**Purpose:** For every existing user who has conversation archives, generate initial `core.md` and `profile.md` using Claude Haiku.

```typescript
// gateway/src/memory/bootstrap.ts
// Run once: npx ts-node gateway/src/memory/bootstrap.ts

import Anthropic from '@anthropic-ai/sdk';
import * as fs from 'fs';
import * as path from 'path';
import { regenerateClaudeMd } from './claude-md-templates';

const DATA_DIR = path.resolve(__dirname, '../../data/users');
const anthropic = new Anthropic(); // uses ANTHROPIC_API_KEY from env

async function bootstrapUser(userId: string): Promise<void> {
  const groupDir = path.join(DATA_DIR, userId, 'group');
  const memDir = path.join(groupDir, 'memory');
  const claudeMdPath = path.join(groupDir, 'CLAUDE.md');

  // Skip if still in onboarding
  try {
    const claudeMd = fs.readFileSync(claudeMdPath, 'utf8');
    if (claudeMd.includes('# Onboarding')) {
      console.log(`[${userId}] Still onboarding, skipping`);
      return;
    }
  } catch {
    console.log(`[${userId}] No CLAUDE.md, skipping`);
    return;
  }

  // Skip if memory already exists
  if (fs.existsSync(path.join(memDir, 'profile.md'))) {
    console.log(`[${userId}] Memory already exists, skipping`);
    return;
  }

  // Gather conversation archives
  const convDir = path.join(groupDir, 'conversations');
  let conversations = '';
  if (fs.existsSync(convDir)) {
    const files = fs.readdirSync(convDir)
      .filter(f => f.endsWith('.md'))
      .sort()
      .reverse()
      .slice(0, 5); // Last 5

    for (const file of files) {
      const content = fs.readFileSync(path.join(convDir, file), 'utf8');
      const truncated = content.slice(0, 10000); // 10K chars per archive
      conversations += `\n### ${file}\n${truncated}\n`;
    }
  }

  if (!conversations) {
    console.log(`[${userId}] No conversations, creating placeholders`);
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(memDir, 'core.md'), '# Core Memory\n\n## Current Goals\n(Unknown)\n\n## Active Context\nNo conversation history available.\n');
    fs.writeFileSync(path.join(memDir, 'profile.md'), '# User Profile\nNo conversation data available to generate profile.\n');
    fs.writeFileSync(path.join(memDir, 'session-digest.md'), '# Recent Sessions\n(No sessions archived)\n');
    regenerateClaudeMd(groupDir);
    return;
  }

  // Read discovery profile if available
  let discoveryProfile = '';
  const discoveryPath = path.join(groupDir, 'discovery', 'profile.json');
  if (fs.existsSync(discoveryPath)) {
    try {
      discoveryProfile = fs.readFileSync(discoveryPath, 'utf8');
    } catch {}
  }

  // Call Claude Haiku to generate initial memory
  console.log(`[${userId}] Generating initial memory from ${conversations.length} chars of history...`);

  const response = await anthropic.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 4096,
    system: `You are a memory bootstrapping tool. Given conversation history, generate structured memory files.
Be factual. Only include information explicitly stated or demonstrated. Never infer or assume.`,
    messages: [{
      role: 'user',
      content: `Generate initial memory for a user based on their conversation history.

## Discovery Profile
${discoveryProfile || 'Not available'}

## Conversation History
${conversations}

Return a JSON object with exactly these keys:
- "profile": A dense prose profile (max 120 lines) covering: identity, communication style, priorities, domain knowledge, interaction history. Use Markdown with ## headers.
- "core": A core memory document (max 60 lines) with sections: Current Goals, Active Context, Key Decisions, Working Preferences, Relationship Notes. Use Markdown.
- "digest": A session digest summarizing the sessions from the conversation history above. Use Markdown numbered list format.

Return ONLY valid JSON. No markdown fencing, no preamble.`,
    }],
  });

  const outputText = response.content
    .filter(b => b.type === 'text')
    .map(b => b.text)
    .join('');

  try {
    // Strip any markdown code fences
    const cleaned = outputText.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
    const output = JSON.parse(cleaned);

    fs.mkdirSync(memDir, { recursive: true });

    fs.writeFileSync(path.join(memDir, 'profile.md'),
      `# User Profile\n# Generated: ${new Date().toISOString()} | Source: bootstrap\n\n${output.profile}`, 'utf8');

    fs.writeFileSync(path.join(memDir, 'core.md'),
      output.core.startsWith('#') ? output.core : `# Core Memory\n\n${output.core}`, 'utf8');

    fs.writeFileSync(path.join(memDir, 'session-digest.md'),
      output.digest.startsWith('#') ? output.digest : `# Recent Sessions\n\n${output.digest}`, 'utf8');

    // Initialize empty facts and decisions files
    fs.writeFileSync(path.join(memDir, 'facts.jsonl'), '', 'utf8');
    fs.writeFileSync(path.join(memDir, 'decisions.jsonl'), '', 'utf8');
    fs.writeFileSync(path.join(memDir, 'consolidation-log.jsonl'), '', 'utf8');

    // Regenerate CLAUDE.md with injections
    regenerateClaudeMd(groupDir);

    console.log(`[${userId}] ✓ Memory bootstrapped successfully`);
    console.log(`  Profile: ${output.profile.length} chars`);
    console.log(`  Core: ${output.core.length} chars`);

  } catch (err) {
    console.error(`[${userId}] ✗ Failed to parse LLM output:`, err);
    console.error(`  Raw output (first 500 chars): ${outputText.slice(0, 500)}`);
  }
}

async function main() {
  const userDirs = fs.readdirSync(DATA_DIR).filter(d => {
    return fs.statSync(path.join(DATA_DIR, d)).isDirectory();
  });

  console.log(`Found ${userDirs.length} user directories`);

  for (const userId of userDirs) {
    try {
      await bootstrapUser(userId);
      // Rate limit: 1 second between API calls
      await new Promise(resolve => setTimeout(resolve, 1000));
    } catch (err) {
      console.error(`[${userId}] Bootstrap failed:`, err);
    }
  }

  console.log('\nBootstrap complete.');
}

main().catch(console.error);
```

**Run:**
```bash
cd /home/ec2-user/nanoclaw
ANTHROPIC_API_KEY=sk-ant-... npx ts-node gateway/src/memory/bootstrap.ts
```

**Verify for each user:**
1. `ls gateway/data/users/{userId}/group/memory/` — should contain `core.md`, `profile.md`, `session-digest.md`, `facts.jsonl`, `decisions.jsonl`, `consolidation-log.jsonl`
2. `cat gateway/data/users/{userId}/group/memory/profile.md` — should be a coherent dense profile
3. `cat gateway/data/users/{userId}/group/CLAUDE.md` — should contain `# Returning User` with the profile text injected
4. Onboarding users should be untouched

---

### Task 1.5 — Test end-to-end with a real user

**This is the critical validation step for Phase 1.**

1. Send a message to Synth from a bootstrapped user's Telegram
2. Observe: does the agent's first response reference the user's context naturally?
3. During the conversation, make a decision or change a goal
4. Check: did the agent update `/workspace/group/memory/core.md`?
5. Start a NEW conversation (after idle timeout kills the container)
6. Check: does the new session reference the updated core memory?

**Pass criteria:**
- Agent doesn't say "checking my notes" or "reading your profile"
- Agent references at least one fact from the profile naturally
- Agent updates core.md at least once during a substantive conversation
- New session picks up context from the updated core.md

---

### Task 1.6 — Rebuild the container image

The agent-runner code hasn't changed in Phase 1 (no new MCP tools yet), but the global CLAUDE.md has. Since it's mounted read-only at `/workspace/global/`, the host file change is immediately visible. **No image rebuild needed for Phase 1.**

However, verify the mount is working:
```bash
docker run --rm -v /home/ec2-user/nanoclaw/groups/global:/workspace/global:ro \
  nanoclaw-agent:latest cat /workspace/global/CLAUDE.md | grep "Memory Management"
```

---

## Phase 2: Enhanced Memory Tools + Archival (Week 2–4)

**Goal:** The agent stores structured facts, searches across all memory, and the session digest provides cross-session awareness.

**Files to create:**
- Per-user: `memory/facts.jsonl` (already created by bootstrap, now populated by agent)
- Per-user: `memory/memory-log.jsonl` (NEW — operation audit trail)

**Files to modify:**
- `container/agent-runner/src/memory-tool.ts` — rewrite `memory_store`, `memory_search`, add `memory_status`, `memory_history`
- `container/agent-runner/src/ipc-mcp-stdio.ts` — register updated + new tools
- `gateway/src/observability-batch.ts` — add memory stats computation

**New MCP tools:** `memory_status`, `memory_history`

**Rebuild required:** Container image (`nanoclaw-agent:latest`) must be rebuilt after modifying agent-runner code.

---

### Task 2.1 — Rewrite `memory_store` MCP tool

**File:** `container/agent-runner/src/memory-tool.ts`  
**Current:** Writes to `memories.json` with TF-IDF tokens  
**New:** Writes to `facts.jsonl` with structured metadata

```typescript
// In memory-tool.ts — replace the memory_store implementation

interface MemoryStoreInput {
  text: string;
  category: 'professional' | 'personal' | 'preference' | 'decision' | 'technical' | 'relationship';
  tags?: string[];
  sourceExcerpt?: string;
}

const MEMORY_STORE_TOOL = {
  name: 'memory_store',
  description: 'Store a fact about the user for future recall. Use category to classify: professional (company/role), personal (name/location), preference (communication style), decision (choices made), technical (tech stack), relationship (people mentioned). Include sourceExcerpt with the 1-2 sentences of conversation context where you learned this fact.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      text: { type: 'string', description: 'The fact to store, in natural language' },
      category: {
        type: 'string',
        enum: ['professional', 'personal', 'preference', 'decision', 'technical', 'relationship'],
        description: 'Category of the fact',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional tags for search filtering',
      },
      sourceExcerpt: {
        type: 'string',
        description: 'The 1-2 sentences from the conversation where you learned this fact. Critical for long-term provenance.',
      },
    },
    required: ['text', 'category'],
  },
};

function handleMemoryStore(input: MemoryStoreInput, sessionId: string): string {
  const factsPath = '/workspace/group/memory/facts.jsonl';
  const logPath = '/workspace/group/memory/memory-log.jsonl';
  const memDir = '/workspace/group/memory';

  // Ensure directory exists
  if (!fs.existsSync(memDir)) {
    fs.mkdirSync(memDir, { recursive: true });
  }

  const id = `f-${Date.now().toString(16)}`;
  const entry = {
    id,
    text: input.text,
    category: input.category,
    confidence: 1.0,
    confirmations: 1,
    created: new Date().toISOString(),
    accessed: new Date().toISOString(),
    source: sessionId,
    sourceExcerpt: input.sourceExcerpt || '',
    tags: input.tags || [],
  };

  fs.appendFileSync(factsPath, JSON.stringify(entry) + '\n', 'utf8');

  // Append to memory operation log (for audit trail / memory_history)
  const logEntry = {
    timestamp: new Date().toISOString(),
    operation: 'store',
    factId: id,
    text: input.text,
    category: input.category,
    sessionId,
  };
  fs.appendFileSync(logPath, JSON.stringify(logEntry) + '\n', 'utf8');

  return JSON.stringify({ success: true, id, message: `Stored: "${input.text}" [${input.category}]` });
}
```

**Verify:** Call the tool from a test container, check that `facts.jsonl` has a valid JSON line appended.

---

### Task 2.2 — Rewrite `memory_search` MCP tool

**File:** `container/agent-runner/src/memory-tool.ts`  
**Current:** TF-IDF over `memories.json` + last 50 conversation files  
**New:** Searches `facts.jsonl` + `conversations/` + `decisions.jsonl` with confidence filtering

```typescript
// In memory-tool.ts — replace the memory_search implementation

interface MemorySearchInput {
  query: string;
  scope?: 'all' | 'facts' | 'conversations' | 'decisions';
  category?: string;
  limit?: number;
}

const MEMORY_SEARCH_TOOL = {
  name: 'memory_search',
  description: 'Search stored memories and conversation history. Scope: "all" (default), "facts" (stored facts only), "conversations" (archived conversations), "decisions" (decision log).',
  inputSchema: {
    type: 'object' as const,
    properties: {
      query: { type: 'string', description: 'Natural language search query' },
      scope: {
        type: 'string',
        enum: ['all', 'facts', 'conversations', 'decisions'],
        description: 'What to search (default: all)',
      },
      category: { type: 'string', description: 'Filter facts by category' },
      limit: { type: 'number', description: 'Max results (default: 10)' },
    },
    required: ['query'],
  },
};

function handleMemorySearch(input: MemorySearchInput): string {
  const results: Array<{ source: string; id: string; text: string; score: number; metadata?: any }> = [];
  const limit = input.limit || 10;
  const scope = input.scope || 'all';
  const queryTokens = tokenize(input.query.toLowerCase());

  // Search facts.jsonl
  if (scope === 'all' || scope === 'facts') {
    const factsPath = '/workspace/group/memory/facts.jsonl';
    if (fs.existsSync(factsPath)) {
      const lines = fs.readFileSync(factsPath, 'utf8').trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const fact = JSON.parse(line);
          if (fact.confidence < 0.3) continue; // Skip decayed facts
          if (input.category && fact.category !== input.category) continue;

          const factTokens = tokenize(fact.text.toLowerCase());
          const score = tfidfScore(queryTokens, factTokens) * recencyBoost(fact.accessed);

          if (score > 0.05) {
            results.push({
              source: 'fact',
              id: fact.id,
              text: fact.text,
              score,
              metadata: { category: fact.category, confidence: fact.confidence, created: fact.created },
            });
            // Update accessed timestamp
            updateFactAccessed(factsPath, fact.id);
          }
        } catch {}
      }
    }
  }

  // Search conversations/*.md
  if (scope === 'all' || scope === 'conversations') {
    const convDir = '/workspace/group/conversations';
    if (fs.existsSync(convDir)) {
      const files = fs.readdirSync(convDir)
        .filter(f => f.endsWith('.md'))
        .sort()
        .reverse()
        .slice(0, 50);

      for (const file of files) {
        try {
          const content = fs.readFileSync(path.join(convDir, file), 'utf8');
          const contentTokens = tokenize(content.toLowerCase());
          const score = tfidfScore(queryTokens, contentTokens);

          if (score > 0.03) {
            results.push({
              source: 'conversation',
              id: file,
              text: content.slice(0, 500) + (content.length > 500 ? '...' : ''),
              score,
            });
          }
        } catch {}
      }
    }
  }

  // Search decisions.jsonl
  if (scope === 'all' || scope === 'decisions') {
    const decisionsPath = '/workspace/group/memory/decisions.jsonl';
    if (fs.existsSync(decisionsPath)) {
      const lines = fs.readFileSync(decisionsPath, 'utf8').trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const dec = JSON.parse(line);
          const searchText = `${dec.decision} ${dec.rationale} ${dec.context}`;
          const decTokens = tokenize(searchText.toLowerCase());
          const score = tfidfScore(queryTokens, decTokens);

          if (score > 0.05) {
            results.push({
              source: 'decision',
              id: dec.id,
              text: `${dec.decision} — ${dec.rationale}`,
              score,
              metadata: { date: dec.date, status: dec.status },
            });
          }
        } catch {}
      }
    }
  }

  // Sort by score, take top N
  results.sort((a, b) => b.score - a.score);
  const topResults = results.slice(0, limit);

  if (topResults.length === 0) {
    return JSON.stringify({ results: [], message: 'No matching memories found.' });
  }

  return JSON.stringify({ results: topResults });
}

// Helper: update the accessed timestamp of a fact in-place
function updateFactAccessed(factsPath: string, factId: string): void {
  try {
    const lines = fs.readFileSync(factsPath, 'utf8').trim().split('\n');
    const updated = lines.map(line => {
      try {
        const fact = JSON.parse(line);
        if (fact.id === factId) {
          fact.accessed = new Date().toISOString();
          return JSON.stringify(fact);
        }
        return line;
      } catch {
        return line;
      }
    });
    fs.writeFileSync(factsPath, updated.join('\n') + '\n', 'utf8');
  } catch {} // Non-fatal
}

// Helper: calculate recency boost (1.0 for today, decays to 0.5 over 30 days)
function recencyBoost(dateStr: string): number {
  const daysAgo = (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24);
  return Math.max(0.5, 1.0 - (daysAgo / 60));
}
```

**Verify:**
1. Store 5 facts with different categories
2. Search for a keyword that appears in 2 facts and 1 conversation archive
3. Confirm results come from both sources, ranked by relevance
4. Confirm facts with confidence < 0.3 are excluded

---

### Task 2.3 — Implement `memory_status` MCP tool (NEW — from long-running system analysis)

**File:** `container/agent-runner/src/memory-tool.ts`  
**Purpose:** Gives the agent self-awareness about its own memory state. Critical for long-running systems where the agent needs to know if its context is stale.  
**Origin:** ByteRover analysis — equivalent of `brv status`

```typescript
const MEMORY_STATUS_TOOL = {
  name: 'memory_status',
  description: 'Check the health and state of your memory system. Returns fact counts, profile age, last consolidation time, and session count. Use this when starting a session after a long gap, or when you sense your context might be stale.',
  inputSchema: {
    type: 'object' as const,
    properties: {},
    required: [],
  },
};

function handleMemoryStatus(): string {
  const memDir = '/workspace/group/memory';
  const result: Record<string, any> = {};

  // Count facts
  const factsPath = path.join(memDir, 'facts.jsonl');
  if (fs.existsSync(factsPath)) {
    const lines = fs.readFileSync(factsPath, 'utf8').trim().split('\n').filter(Boolean);
    let total = 0, active = 0;
    for (const line of lines) {
      try {
        const fact = JSON.parse(line);
        total++;
        if (fact.confidence >= 0.3) active++;
      } catch {}
    }
    result.facts_total = total;
    result.facts_active = active;
  } else {
    result.facts_total = 0;
    result.facts_active = 0;
  }

  // Count decisions
  const decisionsPath = path.join(memDir, 'decisions.jsonl');
  if (fs.existsSync(decisionsPath)) {
    const lines = fs.readFileSync(decisionsPath, 'utf8').trim().split('\n').filter(Boolean);
    let total = 0, active = 0;
    for (const line of lines) {
      try {
        const dec = JSON.parse(line);
        total++;
        if (dec.status === 'active') active++;
      } catch {}
    }
    result.decisions_total = total;
    result.decisions_active = active;
  } else {
    result.decisions_total = 0;
    result.decisions_active = 0;
  }

  // Profile age
  const profilePath = path.join(memDir, 'profile.md');
  if (fs.existsSync(profilePath)) {
    const stat = fs.statSync(profilePath);
    const hoursAgo = (Date.now() - stat.mtimeMs) / (1000 * 60 * 60);
    result.profile_age_hours = Math.round(hoursAgo * 10) / 10;
    result.profile_exists = true;
  } else {
    result.profile_exists = false;
  }

  // Core memory age
  const corePath = path.join(memDir, 'core.md');
  if (fs.existsSync(corePath)) {
    const stat = fs.statSync(corePath);
    const hoursAgo = (Date.now() - stat.mtimeMs) / (1000 * 60 * 60);
    result.core_age_hours = Math.round(hoursAgo * 10) / 10;
    result.core_exists = true;
  } else {
    result.core_exists = false;
  }

  // Last consolidation
  const logPath = path.join(memDir, 'consolidation-log.jsonl');
  if (fs.existsSync(logPath)) {
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length > 0) {
      try {
        const last = JSON.parse(lines[lines.length - 1]);
        result.last_consolidation = last.timestamp;
        result.consolidation_count = lines.length;
      } catch {}
    }
  }

  // Count conversation archives
  const convDir = '/workspace/group/conversations';
  if (fs.existsSync(convDir)) {
    result.conversation_archives = fs.readdirSync(convDir).filter(f => f.endsWith('.md')).length;
  } else {
    result.conversation_archives = 0;
  }

  return JSON.stringify(result);
}
```

**Verify:** Call `memory_status` from a test container with existing memory files. Should return accurate counts and timestamps.

---

### Task 2.4 — Implement `memory_history` MCP tool (NEW — from long-running system analysis)

**File:** `container/agent-runner/src/memory-tool.ts`  
**Purpose:** Lets the agent review what it has remembered recently. Answers "what have I stored this session?" and "what were my last 20 memory operations?"  
**Origin:** ByteRover analysis — equivalent of `brv curate view`

```typescript
const MEMORY_HISTORY_TOOL = {
  name: 'memory_history',
  description: 'View recent memory operations (stores and searches). Use to review what you have remembered this session or recently. Supports filtering by time.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      limit: { type: 'number', description: 'Max entries to return (default: 20)' },
      since: { type: 'string', description: 'ISO timestamp — only show entries after this time. Use to filter to current session.' },
      operation: {
        type: 'string',
        enum: ['store', 'search', 'all'],
        description: 'Filter by operation type (default: all)',
      },
    },
    required: [],
  },
};

function handleMemoryHistory(input: { limit?: number; since?: string; operation?: string }): string {
  const logPath = '/workspace/group/memory/memory-log.jsonl';
  if (!fs.existsSync(logPath)) {
    return JSON.stringify({ entries: [], message: 'No memory operations logged yet.' });
  }

  const limit = input.limit || 20;
  const since = input.since ? new Date(input.since).getTime() : 0;
  const opFilter = input.operation || 'all';

  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
  const entries: any[] = [];

  // Read from the end (most recent first)
  for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
    try {
      const entry = JSON.parse(lines[i]);
      if (since > 0 && new Date(entry.timestamp).getTime() < since) break; // Older than filter
      if (opFilter !== 'all' && entry.operation !== opFilter) continue;
      entries.push(entry);
    } catch {}
  }

  return JSON.stringify({ entries, total_in_log: lines.length });
}
```

**Also: update `handleMemorySearch` to log search operations.**

In the `handleMemorySearch` function from Task 2.2, append to the log at the end:

```typescript
// At the end of handleMemorySearch, before return:
try {
  const logEntry = {
    timestamp: new Date().toISOString(),
    operation: 'search',
    query: input.query,
    scope: scope,
    resultsCount: topResults.length,
    sessionId: getCurrentSessionId(), // pass through from agent-runner
  };
  fs.appendFileSync('/workspace/group/memory/memory-log.jsonl', JSON.stringify(logEntry) + '\n', 'utf8');
} catch {} // Non-fatal
```

**Verify:**
1. Store 3 facts, search twice
2. Call `memory_history` — should show 5 entries (3 stores + 2 searches), most recent first
3. Call `memory_history({ since: sessionStartTime })` — should show only current session's operations
4. Call `memory_history({ operation: 'store' })` — should show only store operations

---

### Task 2.5 — Register ALL updated and new tools in MCP server

**File:** `container/agent-runner/src/ipc-mcp-stdio.ts`  
**Change:** Replace the old `memory_store` and `memory_search` tool definitions with the new ones from Tasks 2.1 and 2.2. Add `memory_status` (Task 2.3) and `memory_history` (Task 2.4). Pass `sessionId` to handlers that need it.

The tools to register are now:

| Tool | Status | Handler |
|------|--------|---------|
| `memory_store` | REWRITTEN | `handleMemoryStore(input, sessionId)` |
| `memory_search` | REWRITTEN | `handleMemorySearch(input)` |
| `memory_status` | NEW | `handleMemoryStatus()` |
| `memory_history` | NEW | `handleMemoryHistory(input)` |
| `memory_reflect` | NEW (Phase 3) | Registered in Phase 3 |

The exact change depends on how tools are currently registered in the MCP server. Look for the tool registration array and replace/extend the entries.

---

### Task 2.6 — Backward compatibility: migrate `memories.json`

**File:** Add to `container/agent-runner/src/memory-tool.ts`  
**Purpose:** On first `memory_search` call, if `memories.json` exists and `facts.jsonl` doesn't, migrate the entries.

```typescript
function migrateIfNeeded(): void {
  const oldPath = '/workspace/group/memory/memories.json';
  const newPath = '/workspace/group/memory/facts.jsonl';

  if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) {
    try {
      const old = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
      if (old.entries && Array.isArray(old.entries)) {
        const lines = old.entries.map((entry: any) => JSON.stringify({
          id: entry.id || `f-migrated-${Date.now().toString(16)}`,
          text: entry.text,
          category: entry.metadata?.category || 'preference',
          confidence: 0.8, // Slightly lower since these are older
          confirmations: 1,
          created: entry.createdAt || new Date().toISOString(),
          accessed: entry.createdAt || new Date().toISOString(),
          source: 'migrated-from-memories-json',
          sourceExcerpt: '',
          tags: entry.metadata?.tags || [],
        }));
        fs.writeFileSync(newPath, lines.join('\n') + '\n', 'utf8');
        console.log(`[memory] Migrated ${lines.length} entries from memories.json to facts.jsonl`);
      }
    } catch (err) {
      console.error('[memory] Migration failed:', err);
    }
  }
}
```

Call `migrateIfNeeded()` at the top of `handleMemorySearch`.

---

### Task 2.7 — Add memory stats to observability

**File:** `gateway/src/observability-batch.ts`  
**Add:** A new function that computes per-user memory statistics every 10 minutes.

```sql
-- Add to observability.db schema (run once)
CREATE TABLE IF NOT EXISTS memory_stats (
    user_id TEXT NOT NULL,
    computed_at TEXT NOT NULL,
    total_facts INTEGER DEFAULT 0,
    active_facts INTEGER DEFAULT 0,
    total_decisions INTEGER DEFAULT 0,
    active_decisions INTEGER DEFAULT 0,
    profile_exists INTEGER DEFAULT 0,
    core_exists INTEGER DEFAULT 0,
    sessions_since_consolidation INTEGER DEFAULT 0,
    PRIMARY KEY (user_id, computed_at)
);
```

```typescript
// In observability-batch.ts, add to the batch tick:
if (this.tickCount % 10 === 0) { // Every 10 minutes
  await this.computeMemoryStats();
}

async computeMemoryStats(): Promise<void> {
  const usersDir = path.join(this.dataDir, 'users');
  for (const userId of fs.readdirSync(usersDir)) {
    const memDir = path.join(usersDir, userId, 'group', 'memory');
    if (!fs.existsSync(memDir)) continue;

    const factsPath = path.join(memDir, 'facts.jsonl');
    let totalFacts = 0, activeFacts = 0;
    if (fs.existsSync(factsPath)) {
      const lines = fs.readFileSync(factsPath, 'utf8').trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const fact = JSON.parse(line);
          totalFacts++;
          if (fact.confidence >= 0.3) activeFacts++;
        } catch {}
      }
    }

    const decisionsPath = path.join(memDir, 'decisions.jsonl');
    let totalDecisions = 0, activeDecisions = 0;
    if (fs.existsSync(decisionsPath)) {
      const lines = fs.readFileSync(decisionsPath, 'utf8').trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const dec = JSON.parse(line);
          totalDecisions++;
          if (dec.status === 'active') activeDecisions++;
        } catch {}
      }
    }

    // Insert into observability.db
    this.db.run(`INSERT INTO memory_stats VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      userId, new Date().toISOString(),
      totalFacts, activeFacts,
      totalDecisions, activeDecisions,
      fs.existsSync(path.join(memDir, 'profile.md')) ? 1 : 0,
      fs.existsSync(path.join(memDir, 'core.md')) ? 1 : 0,
      0, // sessions_since_consolidation — populated in Phase 3
    ]);
  }
}
```

---

### Task 2.8 — Rebuild container image and deploy

```bash
cd /home/ec2-user/nanoclaw
docker build -t nanoclaw-agent:latest -f container/Dockerfile .
```

**Verify:** 
1. Start a conversation with a test user
2. Agent stores facts via `memory_store` — check `facts.jsonl` has new entries
3. Agent searches memory via `memory_search` — check results include facts AND conversations
4. Check `observability.db`: `SELECT * FROM memory_stats` shows data

---

## Phase 3: Consolidation Engine (Week 4–6)

**Goal:** Automatic sleep-time processing generates the user profile, extracts decisions and patterns, applies confidence decay, and regenerates CLAUDE.md after each session.

**Files to create:**
- `gateway/src/consolidation.ts` (full implementation)

**Files to modify:**
- `gateway/src/user-queue.ts` — add idle-timeout consolidation trigger
- `gateway/src/observability-batch.ts` — tick the consolidation engine
- `gateway/src/index.ts` — instantiate ConsolidationEngine at startup
- `container/agent-runner/src/index.ts` — PreCompact hook writes trigger
- `container/agent-runner/src/memory-tool.ts` — add `memory_consolidate_now`, `memory_reflect` tools
- `container/agent-runner/src/ipc-mcp-stdio.ts` — register Phase 3 tools

**New MCP tools:** `memory_reflect`, `memory_consolidate_now`

---

### Task 3.1 — Implement the ConsolidationEngine class

**File:** `gateway/src/consolidation.ts`

This is the largest single file. Implement the full class as specified in Section 15.1 of the architecture extension document. Key methods:

- `enqueue(userId, trigger)` — add job to queue, deduplicate
- `tick()` — called every 60s, checks periodic triggers, processes queue
- `runConsolidation(job)` — assembles input, calls Haiku, writes files
- `regenerateClaudeMd(userId)` — delegates to the template module
- `checkPeriodicTriggers()` — scans users for stale consolidations
- `assembleInput(userId)` — reads all memory files
- `applyConfidenceDecay(factsPath, updates)` — in-place JSONL update
- `mergeCoreMd(corePath, newContext)` — merge only Active Context + Relationship sections

**Implementation notes:**

The consolidation prompt is critical. It must produce parseable JSON every time. Use a structured system prompt that explicitly lists the output schema. If the LLM returns markdown fencing around the JSON (common with Haiku), strip it before parsing.

The `mergeCoreMd` function is subtle: the consolidation engine only writes the "Active Context" and "Relationship Notes" sections. The agent's own "Current Goals", "Key Decisions", and "Working Preferences" sections are preserved. Parse the markdown by section headers and splice.

```typescript
function mergeCoreMd(corePath: string, newContext: string): void {
  if (!newContext) return;
  if (!fs.existsSync(corePath)) {
    // No existing core.md, write the consolidation output directly
    fs.writeFileSync(corePath, newContext, 'utf8');
    return;
  }

  const existing = fs.readFileSync(corePath, 'utf8');

  // Parse sections from existing
  const sections = parseMdSections(existing);

  // Replace only "Active Context" and "Relationship Notes"
  const newSections = parseMdSections(newContext);
  if (newSections['Active Context']) {
    sections['Active Context'] = newSections['Active Context'];
  }
  if (newSections['Relationship Notes']) {
    sections['Relationship Notes'] = newSections['Relationship Notes'];
  }

  // Reassemble
  const output = reconstructMd(sections);
  fs.writeFileSync(corePath + '.tmp', output, 'utf8');
  fs.renameSync(corePath + '.tmp', corePath);
}

function parseMdSections(md: string): Record<string, string> {
  const sections: Record<string, string> = {};
  let currentSection = '_header';
  sections[currentSection] = '';

  for (const line of md.split('\n')) {
    if (line.startsWith('## ')) {
      currentSection = line.replace('## ', '').trim();
      sections[currentSection] = '';
    } else {
      sections[currentSection] = (sections[currentSection] || '') + line + '\n';
    }
  }
  return sections;
}

function reconstructMd(sections: Record<string, string>): string {
  let output = sections['_header'] || '# Core Memory\n';
  const sectionOrder = [
    'Current Goals', 'Active Context', 'Key Decisions (Recent)',
    'Key Decisions', 'Working Preferences', 'Relationship Notes',
  ];
  for (const name of sectionOrder) {
    if (sections[name]) {
      output += `\n## ${name}\n${sections[name]}`;
    }
  }
  // Append any sections not in the predefined order
  for (const [name, content] of Object.entries(sections)) {
    if (name !== '_header' && !sectionOrder.includes(name)) {
      output += `\n## ${name}\n${content}`;
    }
  }
  return output.trim() + '\n';
}
```

---

### Task 3.2 — Add consolidation_runs table to observability.db

**Run once on production:**

```bash
sqlite3 /home/ec2-user/nanoclaw/gateway/data/observability.db <<'EOF'
CREATE TABLE IF NOT EXISTS consolidation_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    trigger TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    model TEXT NOT NULL,
    tokens_in INTEGER,
    tokens_out INTEGER,
    cost_usd REAL,
    profile_changed INTEGER,
    facts_added INTEGER DEFAULT 0,
    facts_decayed INTEGER DEFAULT 0,
    decisions_added INTEGER DEFAULT 0,
    patterns_updated INTEGER,
    error TEXT
);
EOF
```

---

### Task 3.3 — Wire idle-timeout trigger

**File:** `gateway/src/user-queue.ts`  
**Function:** The idle timeout handler (wherever `_close` sentinel is written)

Add after the existing close logic:

```typescript
// After writing _close sentinel and insertEvent('container_done'):
this.consolidation.enqueue(userId, 'idle_timeout');
```

The `consolidation` instance is passed into the UserQueue constructor (or accessed via a singleton).

---

### Task 3.4 — Wire PreCompact trigger from container

**File:** `container/agent-runner/src/index.ts`  
**Location:** Inside the PreCompact hook handler, after the existing conversation archiving logic.

```typescript
// At the end of the PreCompact hook, after writing the conversation archive:
try {
  const triggerFile = path.join('/workspace/ipc/output', `consolidation-${Date.now()}.json`);
  fs.writeFileSync(triggerFile, JSON.stringify({
    type: 'consolidation_trigger',
    reason: 'precompact',
    timestamp: new Date().toISOString(),
  }), 'utf8');
} catch (err) {
  // Non-fatal — consolidation will be triggered by periodic check or idle timeout
  console.error('[memory] Failed to write consolidation trigger:', err);
}
```

**File:** `gateway/src/user-queue.ts`  
**Location:** In `handleStdout()`, after processing the container output, add IPC trigger file check:

```typescript
// After existing output processing:
this.checkConsolidationTriggers(userId);

// New method:
private checkConsolidationTriggers(userId: string): void {
  const outputDir = path.join(this.dataDir, 'users', userId, 'ipc', 'output');
  try {
    const files = fs.readdirSync(outputDir).filter(f => f.startsWith('consolidation-'));
    for (const file of files) {
      const filePath = path.join(outputDir, file);
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (data.type === 'consolidation_trigger') {
          this.consolidation.enqueue(userId, data.reason || 'precompact');
        }
      } catch {}
      // Always delete the trigger file, even if parsing failed
      try { fs.unlinkSync(filePath); } catch {}
    }
  } catch {} // outputDir might not exist yet
}
```

---

### Task 3.5 — Implement `memory_consolidate_now` MCP tool (NEW — from long-running system analysis)

**File:** `container/agent-runner/src/memory-tool.ts`  
**Purpose:** Lets the agent trigger an immediate consolidation when it detects a major context shift mid-conversation — e.g., "the user just told me they pivoted the entire company" or "the user corrected 5 things about themselves."  
**Origin:** ByteRover analysis — the agent should be able to curate on demand, not just at system boundaries.

```typescript
const MEMORY_CONSOLIDATE_NOW_TOOL = {
  name: 'memory_consolidate_now',
  description: 'Request an immediate memory consolidation. Use when you detect a major context shift: the user changed companies, pivoted their business, corrected multiple facts about themselves, or any event that makes the current profile significantly stale. The consolidation will run after this session ends (or during the next idle period). Do NOT use for minor updates — those are handled by updating core.md directly.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      reason: {
        type: 'string',
        description: 'Why consolidation is needed now. This is logged for audit.',
      },
    },
    required: ['reason'],
  },
};

function handleConsolidateNow(input: { reason: string }): string {
  try {
    const triggerFile = path.join('/workspace/ipc/output', `consolidation-urgent-${Date.now()}.json`);
    fs.writeFileSync(triggerFile, JSON.stringify({
      type: 'consolidation_trigger',
      reason: 'agent_requested',
      priority: 'high',
      agentReason: input.reason,
      timestamp: new Date().toISOString(),
    }), 'utf8');

    // Also log to memory-log
    const logEntry = {
      timestamp: new Date().toISOString(),
      operation: 'consolidation_request',
      reason: input.reason,
    };
    fs.appendFileSync('/workspace/group/memory/memory-log.jsonl', JSON.stringify(logEntry) + '\n', 'utf8');

    return JSON.stringify({
      success: true,
      message: `Consolidation requested: "${input.reason}". Will run after this session or at next idle period.`,
    });
  } catch (err) {
    return JSON.stringify({ success: false, message: `Failed to queue consolidation: ${err}` });
  }
}
```

**Gateway side:** In `checkConsolidationTriggers()` (Task 3.4), the existing code already reads all `consolidation-*.json` files from IPC output. Add priority handling:

```typescript
// In checkConsolidationTriggers(), modify the enqueue call:
if (data.type === 'consolidation_trigger') {
  const priority = data.priority === 'high' ? 'agent_requested' : (data.reason || 'precompact');
  this.consolidation.enqueue(userId, priority);
}
```

In the ConsolidationEngine, process `agent_requested` triggers before `periodic` triggers (simple: sort the queue so agent_requested jobs come first).

**Verify:**
1. During a conversation, call `memory_consolidate_now({ reason: "User changed companies" })`
2. Check that `ipc/output/consolidation-urgent-*.json` exists with priority: "high"
3. After session ends, verify consolidation runs with trigger type `agent_requested`

---

### Task 3.6 — Add confirmation-aware consolidation logic (NEW — from long-running system analysis)

**File:** `gateway/src/consolidation.ts`  
**Purpose:** The consolidation engine should detect when multiple sessions confirm the same fact and boost its confidence. Facts confirmed 3+ times become permanent (immune to decay).  
**Origin:** ByteRover analysis — long-running systems need knowledge reinforcement, not just decay.

Add to the consolidation prompt (Section 15.2 of the architecture doc):

```
## Fact Confirmation Rules
When processing conversations, check if any discussed facts match existing facts in the store.
If a conversation CONFIRMS an existing fact (user re-states or builds on it), include it in
your output as:
  "confirmed_facts": ["fact-id-1", "fact-id-2", ...]
Do NOT re-extract facts that already exist — just confirm them.
```

Add to `runConsolidation()` after processing the API response:

```typescript
// After parsing the consolidation output:

// Handle fact confirmations
if (output.confirmed_facts && Array.isArray(output.confirmed_facts)) {
  this.confirmFacts(path.join(memDir, 'facts.jsonl'), output.confirmed_facts);
}

// New method in ConsolidationEngine:
private confirmFacts(factsPath: string, confirmedIds: string[]): void {
  if (!fs.existsSync(factsPath)) return;
  const confirmedSet = new Set(confirmedIds);

  const lines = fs.readFileSync(factsPath, 'utf8').trim().split('\n');
  const updated = lines.map(line => {
    try {
      const fact = JSON.parse(line);
      if (confirmedSet.has(fact.id)) {
        fact.confirmations = (fact.confirmations || 1) + 1;
        // Boost confidence back to 1.0 on confirmation
        fact.confidence = Math.min(1.0, fact.confidence + 0.2);
        fact.accessed = new Date().toISOString();
        return JSON.stringify(fact);
      }
      return line;
    } catch {
      return line;
    }
  });

  fs.writeFileSync(factsPath + '.tmp', updated.join('\n') + '\n', 'utf8');
  fs.renameSync(factsPath + '.tmp', factsPath);
}
```

Also update `applyConfidenceDecay` to respect the confirmations count:

```typescript
// In the confidence decay logic:
// Facts with confirmations >= 3 are PERMANENT — skip decay entirely
if (fact.confirmations >= 3) continue; // Never decay well-confirmed facts
```

**Verify:**
1. Store a fact: "User's company is FinWise"
2. In 3 separate sessions, discuss FinWise with the user
3. After 3 consolidation runs, check the fact: `confirmations` should be >= 3
4. Apply confidence decay: the fact should remain at full confidence despite time passing

---

### Task 3.7 — Wire periodic trigger in batch loop

**File:** `gateway/src/observability-batch.ts`

```typescript
// At the end of batchTick():
await this.consolidation.tick();
```

---

### Task 3.8 — Instantiate ConsolidationEngine at gateway startup

**File:** `gateway/src/index.ts`

```typescript
import { ConsolidationEngine } from './consolidation';

// At startup, after loading config:
const consolidation = new ConsolidationEngine(
  process.env.ANTHROPIC_API_KEY!,
  path.resolve(__dirname, '../data'),
);

// Pass to UserQueue and ObservabilityBatch:
// (adjust based on how these are instantiated in your code)
const userQueue = new UserQueue({ consolidation, /* ...existing params */ });
const observabilityBatch = new ObservabilityBatch({ consolidation, /* ...existing params */ });
```

---

### Task 3.9 — Rebuild and deploy

```bash
# 1. Rebuild gateway
cd /home/ec2-user/nanoclaw/gateway
npm run build

# 2. Rebuild container image (PreCompact hook changed)
cd /home/ec2-user/nanoclaw
docker build -t nanoclaw-agent:latest -f container/Dockerfile .

# 3. Restart gateway process
# (Use your existing process manager — PM2, systemd, etc.)
pm2 restart nanoclaw-gateway  # or equivalent
```

---

### Task 3.10 — Verify consolidation end-to-end

**Test procedure:**

1. Send messages to a test user, have a substantive conversation
2. Wait for idle timeout (30 min) or trigger manually via admin tool
3. Check consolidation ran:
```bash
cat gateway/data/users/{userId}/group/memory/consolidation-log.jsonl | tail -1 | python3 -m json.tool
```
4. Check profile was updated:
```bash
head -5 gateway/data/users/{userId}/group/memory/profile.md
# Should show a recent "Generated:" timestamp
```
5. Check CLAUDE.md was regenerated:
```bash
head -20 gateway/data/users/{userId}/group/CLAUDE.md
# Should show "# Returning User" with injected profile content
```
6. Check observability:
```bash
sqlite3 gateway/data/observability.db "SELECT * FROM consolidation_runs ORDER BY id DESC LIMIT 3;"
```
7. Start a new conversation. Verify the agent has fresh context.

**Pass criteria:**
- Consolidation completes in <10 seconds
- Profile reflects information from the conversation
- CLAUDE.md contains the fresh profile
- No errors in consolidation-log.jsonl
- Next session starts with full context
- `memory_status` returns accurate counts matching the files on disk
- `memory_history` returns the agent's recent store/search operations
- Facts confirmed across 3+ sessions have `confirmations >= 3` and don't decay
- `memory_consolidate_now` successfully queues an urgent consolidation

---

## Post-Phase 3: Production Monitoring Checklist

After all three phases are deployed, monitor these signals for the first two weeks:

### Daily checks:
- [ ] `SELECT COUNT(*), trigger, AVG(duration_ms) FROM consolidation_runs WHERE timestamp > datetime('now', '-1 day') GROUP BY trigger;` — consolidation is running, reasonable duration
- [ ] `SELECT user_id, error FROM consolidation_runs WHERE error IS NOT NULL AND timestamp > datetime('now', '-1 day');` — no consolidation errors
- [ ] Spot-check 2–3 users' `profile.md` — profiles are accurate and current
- [ ] Spot-check 2–3 users' `core.md` — core memory is being updated by the agent

### Weekly checks:
- [ ] `SELECT user_id, total_facts, active_facts FROM memory_stats ORDER BY computed_at DESC LIMIT 20;` — facts growing, active count is reasonable
- [ ] Check disk usage: `du -sh gateway/data/users/*/group/memory/` — no unexpected growth
- [ ] Review frustration scores: are returning users less frustrated? (Compare pre/post deployment)
- [ ] Review agent behavior: sample 5 conversations, check if agent references context naturally
- [ ] Spot-check `memory-log.jsonl` for 2–3 users: is the agent storing facts regularly? Is it searching before recommending?
- [ ] Check confirmation counts: `grep -c '"confirmations":3' gateway/data/users/*/group/memory/facts.jsonl` — facts being reinforced across sessions
- [ ] Check pre-action compliance: in sampled conversations, did the agent check `decisions.jsonl` before contradicting a prior decision?

### Alerts to set up:
- Consolidation failure rate > 10% in any 6-hour window
- Any single user's `facts.jsonl` exceeding 1MB
- Consolidation queue depth > 10 for more than 30 minutes
- API cost exceeding $10/day (suggests runaway consolidation)
- Any user's `memory-log.jsonl` exceeding 500KB (suggests tool overuse)
- Agent-requested consolidation (`memory_consolidate_now`) more than 3x/day for any user (suggests instability)

---

## Risk Mitigation

| Risk | Mitigation | Rollback |
|------|-----------|----------|
| **Consolidation produces bad profiles** | First 2 weeks: manually review all generated profiles. Add a `profile-review.md` file that flags profiles for human review. | Delete `profile.md`, CLAUDE.md reverts to injecting the placeholder text. |
| **Agent writes garbage to core.md** | The consolidation engine validates core.md size each run. If >100 lines, it re-summarizes. Worst case: delete core.md, placeholder is injected. | Delete `core.md`. Agent sees the placeholder. |
| **Gateway memory/CPU spike from consolidation** | MAX_CONCURRENT = 3 limits parallel API calls. Each call is ~3 seconds. Monitor with `top`/`htop` during first deployment. | Set MAX_CONCURRENT = 1, or disable consolidation entirely by not calling `consolidation.tick()`. |
| **Haiku API cost exceeds budget** | At 100 DAU, cost is $2–4/day. Set a daily cost cap in ConsolidationEngine: track cumulative cost, stop queueing when cap reached. | Reduce consolidation frequency to once/day per user. |
| **CLAUDE.md injection makes context too long** | Total injection is ~3200 tokens (<2% of 200K). Monitor `tokens_in` in observability turns table for returning users. | Reduce profile max length from 1500 to 800 tokens in the consolidation prompt. |
| **Breaking change for onboarding users** | Onboarding template is only slightly modified (adds memory_store instructions). Tested in Task 1.5. | Revert `groups/global/CLAUDE.md` to the pre-change version. |
| **memory-log.jsonl grows unbounded** | Log only stores metadata (no full conversation text). At ~200 bytes/entry, 10 operations/session, 100 sessions = 200KB. Cap at 500KB: truncate oldest half when exceeded. | Delete the file. Agent loses operation history but all facts/decisions remain. |
| **Agent triggers consolidation_now too frequently** | Tool description says "Do NOT use for minor updates." Alert if >3x/day per user. If abused, rate-limit in the gateway: ignore `agent_requested` triggers within 1 hour of last consolidation. | Remove the tool from MCP registration. Fall back to system-triggered consolidation only. |
| **Pre-action check slows response time** | The check is a prompt instruction, not a tool call. The agent reads decisions.jsonl (a small file) via file-read, which is already fast. No additional API calls. | Remove the pre-action section from global CLAUDE.md. Agent returns to opportunistic checking. |

---

## Summary: File Change Matrix

| File | Phase | Change Type | Description |
|------|-------|-------------|-------------|
| `gateway/src/memory/claude-md-templates.ts` | 1 | **CREATE** | CLAUDE.md template generation with injection slots |
| `gateway/src/memory/bootstrap.ts` | 1 | **CREATE** | One-time migration script for existing users |
| `gateway/src/user-queue.ts` | 1, 3 | **MODIFY** | `transitionFromOnboarding()` + idle-timeout trigger + IPC trigger check |
| `groups/global/CLAUDE.md` | 1 | **MODIFY** | Append memory behavior contract + pre-action knowledge check + memory_status instruction |
| `container/agent-runner/src/memory-tool.ts` | 2, 3 | **REWRITE** | `memory_store` (JSONL + sourceExcerpt + confirmations + log), `memory_search` (multi-source + log), `memory_status` (NEW), `memory_history` (NEW), `memory_reflect` (NEW, Phase 3), `memory_consolidate_now` (NEW, Phase 3) |
| `container/agent-runner/src/ipc-mcp-stdio.ts` | 2, 3 | **MODIFY** | Register all new and updated tool definitions |
| `gateway/src/observability-batch.ts` | 2, 3 | **MODIFY** | Add memory stats + consolidation tick |
| `gateway/src/consolidation.ts` | 3 | **CREATE** | Full consolidation engine with confirmation tracking and priority queuing |
| `gateway/src/index.ts` | 3 | **MODIFY** | Instantiate ConsolidationEngine at startup |
| `container/agent-runner/src/index.ts` | 3 | **MODIFY** | PreCompact hook writes consolidation trigger |
| `container/Dockerfile` | 2, 3 | **REBUILD** | Rebuilt with updated agent-runner code (once per phase) |
| `observability.db` | 2, 3 | **SCHEMA** | Add `memory_stats` and `consolidation_runs` tables |
| Per-user: `memory/memory-log.jsonl` | 2 | **CREATE** | Operation audit trail (auto-created by memory_store/search) |

---

## Phase 4 Roadmap: Long-Running System Hardening (Week 7+)

> These items are NOT part of the Phase 1–3 implementation but should be planned once the base system is running with real users for 4+ weeks.

### 4.1 — Topic-Based Fact Indexing

**Problem:** At 200+ facts per user, TF-IDF over flat `facts.jsonl` returns noisy results.  
**Solution:** Add `memory/index.json` — a topic→factIds mapping rebuilt by each consolidation run. The `memory_search` tool reads the index first to narrow candidate facts before scoring.

### 4.2 — Multi-Step Search Pattern

**Problem:** Single-shot `memory_search` may miss relevant context buried in conversation archives.  
**Solution:** Teach the agent a multi-step search pattern in the operating loop: search → read specific archive → refine search. This mirrors how ByteRover's LLM-synthesized query works under the hood — the model does iterative retrieval, not single-shot.

### 4.3 — Cross-User Pattern Aggregation

**Problem:** Each user's memory is fully isolated. The system can't learn "80% of SaaS founders ask about churn in their first 3 sessions."  
**Solution:** A monthly batch job that anonymizes and aggregates patterns across users into a shared `groups/global/aggregate-patterns.md` file. Mounted read-only into all containers.

### 4.4 — Skill Extraction (Procedural Memory)

**Problem:** When the agent successfully completes a complex task, the procedure is lost.  
**Solution:** Add `memory/skills/` directory. The consolidation engine extracts procedures from successful task completions into reusable skill files. This is the episodic→procedural consolidation pathway.

### 4.5 — Memory Lifecycle Dashboard

**Problem:** No visibility into memory quality across the user base.  
**Solution:** Extend the existing observability markdown reports (`gateway/data/observability/`) with a `MEMORY.md` report: per-user fact counts, profile freshness, consolidation frequency, memory_store/search usage rates, confirmation distributions.

---

*End of implementation plan. Each phase is independently deployable and backward-compatible. Phase 1 is the highest-impact, lowest-risk change. The Phase 4 roadmap is informed by the ByteRover long-running system analysis and should be prioritized based on real usage data from Phases 1–3.*
