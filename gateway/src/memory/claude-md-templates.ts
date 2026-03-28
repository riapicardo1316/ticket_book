/**
 * Synth Memory Architecture — CLAUDE.md Template Renderer
 *
 * Generates dynamic per-user CLAUDE.md files by injecting memory layers:
 *   L2: core.md     — agent-managed scratchpad (read/write by agent)
 *   L3: profile.md  — user profile (written by consolidation engine)
 *   L4: facts.jsonl  — structured facts with confidence decay
 *   L5: decisions.jsonl — decisions log
 *
 * The template uses {{SLOT}} placeholders that get resolved at container
 * spawn time so the agent starts each session with full context.
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../containers.js';

// ─── Memory file paths ──────────────────────────────────────────────────────

export function getMemoryDir(userId: string): string {
  return path.join(DATA_DIR, 'users', userId, 'group', 'memory');
}

function getCorePath(userId: string): string {
  return path.join(getMemoryDir(userId), 'core.md');
}

function getProfilePath(userId: string): string {
  return path.join(getMemoryDir(userId), 'profile.md');
}

function getFactsPath(userId: string): string {
  return path.join(getMemoryDir(userId), 'facts.jsonl');
}

function getDecisionsPath(userId: string): string {
  return path.join(getMemoryDir(userId), 'decisions.jsonl');
}

function getPatternsPath(userId: string): string {
  return path.join(getMemoryDir(userId), 'patterns.md');
}

function getNagPath(userId: string): string {
  // nag_queue.json lives at group root (written by ipc-mcp-stdio.ts NAG_FILE)
  return path.join(path.dirname(getMemoryDir(userId)), 'nag_queue.json');
}

// ─── File readers ────────────────────────────────────────────────────────────

function readFileOrEmpty(filePath: string): string {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf-8').trim();
    }
  } catch { /* ignore */ }
  return '';
}

interface Fact {
  text: string;
  confidence: number;
  category?: string;
  createdAt: string;
  lastAccessed?: string;
}

function readRecentFacts(userId: string, limit = 20): string {
  const factsPath = getFactsPath(userId);
  try {
    if (!fs.existsSync(factsPath)) return '';
    const lines = fs.readFileSync(factsPath, 'utf-8').trim().split('\n').filter(Boolean);
    const facts: Fact[] = lines
      .map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter((f): f is Fact => f !== null && f.confidence > 0.3);

    // Sort by confidence descending, take top N
    facts.sort((a, b) => b.confidence - a.confidence);
    const top = facts.slice(0, limit);
    if (top.length === 0) return '';

    return top.map(f => `- ${f.text} (confidence: ${f.confidence.toFixed(1)})`).join('\n');
  } catch { return ''; }
}

interface Decision {
  decision: string;
  context?: string;
  date: string;
}

function readRecentDecisions(userId: string, limit = 10): string {
  const decisionsPath = getDecisionsPath(userId);
  try {
    if (!fs.existsSync(decisionsPath)) return '';
    const lines = fs.readFileSync(decisionsPath, 'utf-8').trim().split('\n').filter(Boolean);
    const decisions: Decision[] = lines
      .map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter((d): d is Decision => d !== null && (d as Record<string, unknown>)['status'] !== 'superseded');

    // Most recent first
    const recent = decisions.slice(-limit).reverse();
    if (recent.length === 0) return '';

    return recent.map(d => `- [${d.date}] ${d.decision}`).join('\n');
  } catch { return ''; }
}

// ─── Session digest ───────────────────────────────────────────────────────────
// Prefers memory/session-digest.md (written by consolidation engine).
// Falls back to scanning conversations/*.md if the file doesn't exist yet.

function readSessionDigest(userId: string): string {
  // Prefer the dedicated session-digest.md written by the consolidation engine
  const digestPath = path.join(DATA_DIR, 'users', userId, 'group', 'memory', 'session-digest.md');
  if (fs.existsSync(digestPath)) {
    try {
      const content = fs.readFileSync(digestPath, 'utf-8').trim();
      if (content) {
        // Limit to 3 most recent entries to control CLAUDE.md token footprint
        const body = content.replace(/^# Session Digest\n\n?/, '');
        const entries = body.split(/(?=### \d{4}-\d{2}-\d{2})/).map(e => e.trim()).filter(Boolean);
        const top3 = entries.slice(0, 3);
        if (top3.length === 0) return '';
        return '# Session Digest\n\n' + top3.map(e => e.slice(0, 600)).join('\n\n');
      }
    } catch { /* fall through */ }
  }

  // Fallback: scan conversations/*.md (pre-consolidation)
  const conversationsDir = path.join(DATA_DIR, 'users', userId, 'group', 'conversations');
  try {
    if (!fs.existsSync(conversationsDir)) return '';
    const files = fs.readdirSync(conversationsDir)
      .filter(f => f.endsWith('.md'))
      .sort()
      .reverse()
      .slice(0, 3);

    if (files.length === 0) return '';

    const summaries: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(path.join(conversationsDir, file), 'utf-8');
      const lines = content.split('\n').filter(l => l.trim()).slice(0, 3);
      const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
      const date = dateMatch ? dateMatch[1] : file;
      summaries.push(`**${date}**: ${lines.join(' | ')}`);
    }
    return summaries.join('\n');
  } catch { return ''; }
}

// ─── Nag queue reader ─────────────────────────────────────────────────────────

function readDueNags(userId: string): string {
  const nagPath = getNagPath(userId);
  try {
    if (!fs.existsSync(nagPath)) return '';
    const raw = JSON.parse(fs.readFileSync(nagPath, 'utf-8'));
    // Support both plain array (ipc-mcp format) and { nags: [] } (legacy)
    const nags = Array.isArray(raw) ? raw : Array.isArray(raw.nags) ? raw.nags : null;
    if (!nags) return '';

    const today = new Date().toISOString().split('T')[0];
    const due = nags.filter((n: { dismissed?: boolean; status?: string; due_date?: string; deadline?: string; snoozed_until?: string }) => {
      if (n.dismissed || n.status === 'resolved') return false;
      if (n.status === 'snoozed' && n.snoozed_until && n.snoozed_until > new Date().toISOString()) return false;
      const dueDate = (n.due_date || n.deadline)?.split('T')[0];
      return !dueDate || dueDate <= today;
    });
    if (due.length === 0) return '';

    return due.map((n: { id: string; text?: string; summary?: string; action?: string; due_date?: string; deadline?: string }) => {
      const dueDate = (n.due_date || n.deadline)?.split('T')[0];
      const displayText = n.text || (n.summary ? `${n.summary}${n.action ? ` → ${n.action}` : ''}` : '');
      return `• [${n.id}]${dueDate ? ` (due ${dueDate})` : ''} ${displayText}`;
    }).join('\n');
  } catch { return ''; }
}

// ─── Memory directory scaffolding ────────────────────────────────────────────

export function scaffoldMemoryFiles(userId: string): void {
  const memDir = getMemoryDir(userId);
  fs.mkdirSync(memDir, { recursive: true });

  const corePath = getCorePath(userId);
  if (!fs.existsSync(corePath)) {
    fs.writeFileSync(corePath, `# Core Memory

This is your scratchpad. Write anything here that you want to remember across sessions.
Use sections to organize: preferences, ongoing work, important context, etc.

---
`);
  }

  const profilePath = getProfilePath(userId);
  if (!fs.existsSync(profilePath)) {
    fs.writeFileSync(profilePath, '');
  }

  const factsPath = getFactsPath(userId);
  if (!fs.existsSync(factsPath)) {
    fs.writeFileSync(factsPath, '');
  }

  const decisionsPath = getDecisionsPath(userId);
  if (!fs.existsSync(decisionsPath)) {
    fs.writeFileSync(decisionsPath, '');
  }
}

function readPatterns(userId: string): string {
  try {
    const patternsPath = getPatternsPath(userId);
    if (!fs.existsSync(patternsPath)) return '';
    const content = fs.readFileSync(patternsPath, 'utf-8').trim();
    if (!content) return '';
    // Strip the leading "# Behavioral Patterns" header if present — we'll re-add it in the template
    const body = content.replace(/^#\s+Behavioral Patterns\s*\n+/i, '').trim();
    if (!body) return '';
    return body.slice(0, 500);
  } catch { return ''; }
}

// ─── Template renderer ──────────────────────────────────────────────────────

export function renderReturningUserClaudeMd(userId: string): string {
  const profile = readFileOrEmpty(getProfilePath(userId)).slice(0, 2000);
  const core = readFileOrEmpty(getCorePath(userId)).slice(0, 1500);
  const facts = readRecentFacts(userId);
  const decisions = readRecentDecisions(userId);
  const digest = readSessionDigest(userId);
  const nags = readDueNags(userId);
  const patterns = readPatterns(userId);

  let template = RETURNING_USER_TEMPLATE;

  // Inject profile section
  if (profile) {
    template = template.replace('{{PROFILE}}', `## User Profile\n\n${profile}`);
  } else {
    template = template.replace('{{PROFILE}}', '');
  }

  // Inject core memory
  if (core) {
    template = template.replace('{{CORE_MEMORY}}', `## Your Notes (Core Memory)\n\nThis is persisted across sessions. You can read and update \`/workspace/group/memory/core.md\` at any time.\n\n${core}`);
  } else {
    template = template.replace('{{CORE_MEMORY}}', '');
  }

  // Inject session digest
  if (digest) {
    template = template.replace('{{SESSION_DIGEST}}', `## Recent Sessions\n\n${digest}`);
  } else {
    template = template.replace('{{SESSION_DIGEST}}', '');
  }

  // Inject known facts
  if (facts) {
    template = template.replace('{{FACTS}}', `## Known Facts\n\n${facts}`);
  } else {
    template = template.replace('{{FACTS}}', '');
  }

  // Inject behavioral patterns
  if (patterns) {
    template = template.replace('{{PATTERNS}}', `## Behavioral Patterns\n\n${patterns}`);
  } else {
    template = template.replace('{{PATTERNS}}', '');
  }

  // Inject decisions
  if (decisions) {
    template = template.replace('{{DECISIONS}}', `## Past Decisions\n\n${decisions}`);
  } else {
    template = template.replace('{{DECISIONS}}', '');
  }

  // Inject due nags
  if (nags) {
    template = template.replace('{{NAGS}}', `## Pending Follow-ups (Nags)\n\nThese were flagged for follow-up — address them early in this session:\n\n${nags}\n\nResolve with \`nag_resolve\` once handled.`);
  } else {
    template = template.replace('{{NAGS}}', '');
  }

  // Clean up any double blank lines from empty sections
  return template.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ─── Template ────────────────────────────────────────────────────────────────

const RETURNING_USER_TEMPLATE = `# Returning User

You have spoken with this user before. You have memory from previous sessions injected below.

{{PROFILE}}

{{CORE_MEMORY}}

{{SESSION_DIGEST}}

{{FACTS}}

{{PATTERNS}}

{{DECISIONS}}

{{NAGS}}

## Your Approach

- You are this user's personal AI assistant — act like it
- Reference what you know about them naturally
- Pick up where you left off — don't re-introduce yourself
- Be proactive: if you notice something relevant from past context, bring it up
- Do NOT ask for their website or company URL again
- Do NOT re-run discovery questions you've already covered

## Memory Management

You have persistent memory across sessions. Use it:
- **Core memory** (\`/workspace/group/memory/core.md\`): Your scratchpad. Read it at session start. Update it when you learn important things — preferences, ongoing projects, key context. Keep it organized with sections.
- **Memory store** (\`memory_store\` tool): For discrete facts you want to recall later. Use categories and tags.
- **Memory search** (\`memory_search\` tool): Search past conversations and stored facts when you need context.
- **Nag queue** (\`nag_add\` / \`nag_resolve\` tools): Flag things for follow-up in future sessions. Use when the user mentions something to revisit, or you want to check in on something later. Resolve once handled.
- **Profile corrections** (\`write_profile_correction\` tool): Record when something in your profile is wrong or outdated.

Update core memory proactively — don't wait to be asked. If the user tells you something important about their work, preferences, or decisions, write it down.

## On Startup

1. Read \`/workspace/group/memory/core.md\` for your notes from previous sessions
2. Read \`/workspace/group/discovery/profile.json\` for discovered workflows and pain points
3. If there are **Pending Follow-ups** above, address the most urgent one early in the conversation — don't let them sit
4. Quickly scan recent files in \`/workspace/group/conversations/\` for recent context
5. If \`/workspace/group/projects/\` exists, note the project files available — read them when the user references that topic
6. Greet the user naturally and get to work — they don't need a tour

## Project Context

The \`/workspace/group/projects/\` folder contains context files for work you've delivered or are actively working on. Each file documents what was built, how, current limitations, and how to handle follow-ups. When the user asks about a past deliverable or wants to continue work on something — check this folder and read the relevant file before responding. Do not guess or improvise when a context file exists.

## Important

- Do NOT dump a list of capabilities
- Do NOT ask multiple questions at once
- Do NOT use markdown formatting — use Telegram formatting (*bold*, _italic_, bullet points with •)
- Keep the energy casual and helpful
- Be assertive and action-oriented — suggest what you'll do, don't just ask what they want
- Use \`report_discovery_signal\` to record new workflows and pain points you learn about
- Use \`send_message\` if you need to send a quick acknowledgment before doing longer work
`;
