/**
 * Synth Memory MCP Tools
 *
 * 5-layer memory system:
 *   L1: Chat memory (session transcript — handled by Claude Agent SDK)
 *   L2: Core memory (core.md — agent-managed scratchpad)
 *   L3: User profile (profile.md — read-only, written by consolidation engine)
 *   L4: Facts store (facts.jsonl — structured facts with confidence)
 *   L5: Decisions log (decisions.jsonl)
 *
 * Also provides legacy memory_search/memory_store over conversations.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';

const MEMORY_DIR = '/workspace/group/memory';
const CORE_FILE = path.join(MEMORY_DIR, 'core.md');
const PROFILE_FILE = path.join(MEMORY_DIR, 'profile.md');
const FACTS_FILE = path.join(MEMORY_DIR, 'facts.jsonl');
const DECISIONS_FILE = path.join(MEMORY_DIR, 'decisions.jsonl');
const PROFILE_CORRECTIONS_FILE = path.join(MEMORY_DIR, 'profile-corrections.md');
const LEGACY_MEMORY_FILE = path.join(MEMORY_DIR, 'memories.json');
const SESSION_DIGEST_FILE = path.join(MEMORY_DIR, 'session-digest.md');
const CONSOLIDATION_LOG_FILE = path.join(MEMORY_DIR, 'consolidation-log.jsonl');
const CONVERSATIONS_DIR = '/workspace/group/conversations';
const IPC_MESSAGES_DIR = '/workspace/ipc/messages';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function ensureMemoryDir(): void {
  fs.mkdirSync(MEMORY_DIR, { recursive: true });
}

function readFileOrEmpty(filePath: string): string {
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8');
  } catch { /* ignore */ }
  return '';
}

function appendJsonl(filePath: string, obj: Record<string, unknown>): void {
  ensureMemoryDir();
  fs.appendFileSync(filePath, JSON.stringify(obj) + '\n');
}


// ─── Facts last_accessed update (for memory_search) ──────────────────────────

function updateFactsLastAccessed(matchedTexts: Set<string>): void {
  if (!fs.existsSync(FACTS_FILE) || matchedTexts.size === 0) return;
  try {
    const now = new Date().toISOString();
    const lines = fs.readFileSync(FACTS_FILE, 'utf-8').trim().split('\n').filter(Boolean);
    const updated = lines.map(line => {
      try {
        const f = JSON.parse(line);
        if (matchedTexts.has(f.text)) {
          f.last_accessed = now;
          // Also bump confidence slightly on access (max 1.0)
          if (typeof f.confidence === 'number') f.confidence = Math.min(1.0, f.confidence + 0.05);
        }
        return JSON.stringify(f);
      } catch { return line; }
    });
    const tmp = `${FACTS_FILE}.tmp`;
    fs.writeFileSync(tmp, updated.join('\n') + '\n');
    fs.renameSync(tmp, FACTS_FILE);
  } catch { /* ignore — non-critical */ }
}

// ─── TF-IDF search helpers (for legacy memory_search) ───────────────────────

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2);
}

function computeSimilarity(queryTokens: string[], docTokens: string[]): number {
  if (docTokens.length === 0) return 0;
  const docSet = new Set(docTokens);
  const matches = queryTokens.filter((t) => docSet.has(t)).length;
  return matches / Math.sqrt(queryTokens.length * docTokens.length);
}

interface LegacyMemoryEntry {
  id: string;
  text: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  tokens: string[];
}

function loadLegacyStore(): { entries: LegacyMemoryEntry[] } {
  try {
    if (fs.existsSync(LEGACY_MEMORY_FILE)) {
      return JSON.parse(fs.readFileSync(LEGACY_MEMORY_FILE, 'utf-8'));
    }
  } catch { /* ignore */ }
  return { entries: [] };
}

function loadConversationSnippets(): { text: string; file: string }[] {
  const snippets: { text: string; file: string }[] = [];
  try {
    if (!fs.existsSync(CONVERSATIONS_DIR)) return snippets;
    const files = fs
      .readdirSync(CONVERSATIONS_DIR)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .reverse()
      .slice(0, 50);

    for (const file of files) {
      const content = fs.readFileSync(path.join(CONVERSATIONS_DIR, file), 'utf-8');
      const paragraphs = content.split(/\n\n+/).filter((p) => p.trim().length > 50);
      for (const p of paragraphs.slice(0, 20)) {
        snippets.push({ text: p.trim(), file });
      }
    }
  } catch { /* ignore */ }
  return snippets;
}

// ─── Tool registration ──────────────────────────────────────────────────────

export function registerMemoryTools(server: McpServer): void {

  // ── memory_store (spec-compliant: id, category enum, tags → facts.jsonl) ──

  server.tool(
    'memory_store',
    'Store a fact about the user for future recall. Writes to the structured facts store with id, category, and optional tags. Category enum: professional (company/role), personal (name/location), preference (communication style), decision (choices made), technical (tech stack), relationship (people mentioned).',
    {
      text: z.string().describe('The fact to store, in natural language'),
      category: z.enum(['professional', 'personal', 'preference', 'decision', 'technical', 'relationship']).describe('Category of the fact'),
      tags: z.array(z.string()).optional().describe('Optional tags for search filtering'),
    },
    async (args) => {
      ensureMemoryDir();
      const id = `f-${Date.now().toString(16)}-${Math.random().toString(36).slice(2, 6)}`;
      const entry = {
        id,
        text: args.text,
        category: args.category,
        tags: args.tags ?? [],
        confidence: 1.0,
        created_at: new Date().toISOString(),
        last_accessed: new Date().toISOString(),
      };
      appendJsonl(FACTS_FILE, entry);
      return {
        content: [{ type: 'text' as const, text: `Stored [${args.category}] ${args.text.slice(0, 80)} (id: ${id})` }],
      };
    },
  );

  // ── memory_reflect (no params — synthesizes all memory layers) ────────────

  server.tool(
    'memory_reflect',
    'Synthesize your current memory state into a structured reflection. Reads core.md, profile.md, recent facts, and recent decisions. Use this at session start or when you need a comprehensive view of what you know about the user.',
    {},
    async () => {
      const core = readFileOrEmpty(CORE_FILE);
      const profile = readFileOrEmpty(PROFILE_FILE);

      // Read top facts
      const factsRaw = readFileOrEmpty(FACTS_FILE);
      const topFacts = factsRaw.trim()
        ? factsRaw.trim().split('\n')
            .map(l => { try { return JSON.parse(l); } catch { return null; } })
            .filter((f): f is Record<string, unknown> => f !== null && (f.confidence as number) >= 0.3)
            .sort((a, b) => (b.confidence as number) - (a.confidence as number))
            .slice(0, 10)
            .map(f => `• [${f.category}] ${f.text}`)
            .join('\n')
        : '(none)';

      // Read recent decisions
      const decsRaw = readFileOrEmpty(DECISIONS_FILE);
      const recentDecs = decsRaw.trim()
        ? decsRaw.trim().split('\n')
            .map(l => { try { return JSON.parse(l); } catch { return null; } })
            .filter((d): d is Record<string, unknown> => d !== null)
            .slice(-5).reverse()
            .map(d => `• [${d.date}] ${d.decision}`)
            .join('\n')
        : '(none)';

      const reflection = [
        '## Memory Reflection',
        '',
        '### User Profile',
        profile || '(not yet generated)',
        '',
        '### Core Memory (your scratchpad)',
        core || '(empty)',
        '',
        '### Top Facts',
        topFacts,
        '',
        '### Recent Decisions',
        recentDecs,
      ].join('\n');

      return {
        content: [{ type: 'text' as const, text: reflection }],
      };
    },
  );

  // ── L2: Core Memory (read/write scratchpad) ──────────────────────────────

  server.tool(
    'core_memory_read',
    'Read your core memory scratchpad. This contains your persistent notes about the user — preferences, ongoing projects, key context. Read this at the start of every session.',
    {},
    async () => {
      const content = readFileOrEmpty(CORE_FILE);
      return {
        content: [{ type: 'text' as const, text: content || '(empty — no notes yet)' }],
      };
    },
  );

  server.tool(
    'core_memory_write',
    'Write to your core memory scratchpad. Use this to save important information about the user — their preferences, ongoing projects, key context, decisions. This persists across sessions. Write the FULL content (replaces existing). Keep it organized with markdown sections.',
    {
      content: z.string().describe('The full markdown content to write to core memory'),
    },
    async (args) => {
      ensureMemoryDir();
      fs.writeFileSync(CORE_FILE, args.content);
      return {
        content: [{ type: 'text' as const, text: `Core memory updated (${args.content.length} chars)` }],
      };
    },
  );

  server.tool(
    'core_memory_append',
    'Append a section or note to your core memory without overwriting existing content. Use this to add new information without losing what you already have.',
    {
      text: z.string().describe('Text to append to core memory'),
    },
    async (args) => {
      ensureMemoryDir();
      const existing = readFileOrEmpty(CORE_FILE);
      const updated = existing.trimEnd() + '\n\n' + args.text + '\n';
      fs.writeFileSync(CORE_FILE, updated);
      return {
        content: [{ type: 'text' as const, text: `Appended to core memory` }],
      };
    },
  );

  // ── L3: User Profile (read-only — written by consolidation engine) ───────

  server.tool(
    'user_profile_read',
    'Read the user profile summary. This is a consolidated view of what you know about the user, generated automatically from past sessions. Read-only.',
    {},
    async () => {
      const content = readFileOrEmpty(PROFILE_FILE);
      return {
        content: [{ type: 'text' as const, text: content || '(no profile yet — will be generated after your first session)' }],
      };
    },
  );

  // ── L4: Facts Store ───────────────────────────────────────────────────────
  // store_fact is deprecated — use memory_store instead (spec-compliant with id + tags)

  server.tool(
    'recall_facts',
    'Recall stored facts about the user. Returns facts sorted by confidence. Optionally filter by category.',
    {
      category: z.string().optional().describe('Filter by category'),
      min_confidence: z.number().optional().describe('Minimum confidence threshold (default: 0.3)'),
      limit: z.number().optional().describe('Max facts to return (default: 20)'),
    },
    async (args) => {
      const raw = readFileOrEmpty(FACTS_FILE);
      if (!raw.trim()) {
        return { content: [{ type: 'text' as const, text: 'No facts stored yet.' }] };
      }

      const minConf = args.min_confidence ?? 0.3;
      const limit = args.limit ?? 20;

      let facts = raw.trim().split('\n')
        .map(line => { try { return JSON.parse(line); } catch { return null; } })
        .filter((f): f is Record<string, unknown> => f !== null && (f.confidence as number) >= minConf);

      if (args.category) {
        facts = facts.filter(f => f.category === args.category);
      }

      facts.sort((a, b) => (b.confidence as number) - (a.confidence as number));
      const top = facts.slice(0, limit);

      if (top.length === 0) {
        return { content: [{ type: 'text' as const, text: 'No matching facts found.' }] };
      }

      const formatted = top.map(f =>
        `• [${(f.confidence as number).toFixed(1)}] ${f.text} (${f.category})`
      ).join('\n');

      // Update last_accessed + nudge confidence for recalled facts (same as memory_search)
      const matchedTexts = new Set(top.map(f => f.text as string));
      setImmediate(() => updateFactsLastAccessed(matchedTexts));

      return { content: [{ type: 'text' as const, text: `${top.length} facts:\n${formatted}` }] };
    },
  );

  // ── Profile Corrections ───────────────────────────────────────────────────

  server.tool(
    'write_profile_correction',
    'Write a correction or clarification to the user profile. Use when you learn that something in the profile is wrong — e.g., old job, wrong name, outdated preference. The consolidation engine reads this file and incorporates corrections into the next profile update.',
    {
      correction: z.string().describe('The correction to record (e.g., "User no longer works at Acme Corp — now at NewCo")'),
    },
    async (args) => {
      ensureMemoryDir();
      const existing = fs.existsSync(PROFILE_CORRECTIONS_FILE)
        ? fs.readFileSync(PROFILE_CORRECTIONS_FILE, 'utf-8').trimEnd()
        : '# Profile Corrections\n';
      const entry = `\n## ${new Date().toISOString().split('T')[0]}\n${args.correction.trim()}\n`;
      fs.writeFileSync(PROFILE_CORRECTIONS_FILE, existing + entry);
      return { content: [{ type: 'text' as const, text: `Profile correction recorded: "${args.correction.slice(0, 80)}"` }] };
    },
  );

  // ── L5: Decisions Log ─────────────────────────────────────────────────────

  server.tool(
    'log_decision',
    'Log a decision made during the conversation. Decisions are important choices the user made or you agreed on together — use this to track them across sessions.',
    {
      decision: z.string().describe('The decision that was made'),
      context: z.string().optional().describe('Context or reason for the decision'),
    },
    async (args) => {
      const entry = {
        decision: args.decision,
        context: args.context ?? '',
        date: new Date().toISOString().split('T')[0],
        timestamp: new Date().toISOString(),
      };
      appendJsonl(DECISIONS_FILE, entry);
      return {
        content: [{ type: 'text' as const, text: `Decision logged: "${args.decision.slice(0, 80)}..."` }],
      };
    },
  );

  server.tool(
    'recall_decisions',
    'Recall past decisions. Returns the most recent decisions first.',
    {
      limit: z.number().optional().describe('Max decisions to return (default: 10)'),
    },
    async (args) => {
      const raw = readFileOrEmpty(DECISIONS_FILE);
      if (!raw.trim()) {
        return { content: [{ type: 'text' as const, text: 'No decisions logged yet.' }] };
      }

      const limit = args.limit ?? 10;
      const decisions = raw.trim().split('\n')
        .map(line => { try { return JSON.parse(line); } catch { return null; } })
        .filter((d): d is Record<string, unknown> => d !== null)
        .slice(-limit)
        .reverse();

      const formatted = decisions.map(d =>
        `• [${d.date}] ${d.decision}${d.context ? ` — ${d.context}` : ''}`
      ).join('\n');

      return { content: [{ type: 'text' as const, text: `${decisions.length} decisions:\n${formatted}` }] };
    },
  );

  // ── memory_status (health snapshot of all memory layers) ─────────────────

  server.tool(
    'memory_status',
    'Get a health snapshot of your memory system: fact counts, profile age, last consolidation time, and core memory size. Use this to understand the current state of what you know.',
    {},
    async () => {
      const lines: string[] = ['## Memory Status'];

      // Facts
      const factsRaw = readFileOrEmpty(FACTS_FILE);
      if (factsRaw.trim()) {
        const allFacts = factsRaw.trim().split('\n').filter(Boolean);
        const aboveThreshold = allFacts.filter(l => {
          try { return (JSON.parse(l).confidence ?? 1) >= 0.3; } catch { return false; }
        });
        lines.push(`\n*Facts store:* ${allFacts.length} total, ${aboveThreshold.length} above threshold (conf ≥ 0.3)`);
      } else {
        lines.push('\n*Facts store:* empty');
      }

      // Profile age
      try {
        if (fs.existsSync(PROFILE_FILE)) {
          const stat = fs.statSync(PROFILE_FILE);
          const ageHours = (Date.now() - stat.mtimeMs) / 3600000;
          const size = fs.readFileSync(PROFILE_FILE, 'utf-8').length;
          lines.push(`*Profile:* ${size} chars, last updated ${ageHours < 1 ? `${Math.round(ageHours * 60)}m` : `${ageHours.toFixed(1)}h`} ago`);
        } else {
          lines.push('*Profile:* not yet generated');
        }
      } catch { lines.push('*Profile:* (error reading)'); }

      // Core memory
      const core = readFileOrEmpty(CORE_FILE);
      lines.push(`*Core memory:* ${core.length} chars`);

      // Last consolidation
      try {
        if (fs.existsSync(CONSOLIDATION_LOG_FILE)) {
          const logLines = fs.readFileSync(CONSOLIDATION_LOG_FILE, 'utf-8').trim().split('\n').filter(Boolean);
          const last = logLines[logLines.length - 1];
          const entry = JSON.parse(last);
          const ts = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : 'unknown';
          lines.push(`*Last consolidation:* ${ts} (+${entry.factsAdded ?? 0} facts, +${entry.decisionsAdded ?? 0} decisions)`);
        } else {
          lines.push('*Last consolidation:* never');
        }
      } catch { lines.push('*Last consolidation:* (error reading)'); }

      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    },
  );

  // ── memory_history (recent session digest) ────────────────────────────────

  server.tool(
    'memory_history',
    'Get a summary of recent past sessions. Returns the session digest — what was discussed, decided, and done in previous conversations. Use this at session start to pick up context from where you left off.',
    {
      sessions: z.number().optional().describe('Number of recent sessions to return (default: 5)'),
    },
    async (args) => {
      const limit = args.sessions ?? 5;

      // Prefer dedicated session-digest.md
      if (fs.existsSync(SESSION_DIGEST_FILE)) {
        try {
          const content = fs.readFileSync(SESSION_DIGEST_FILE, 'utf-8').trim();
          if (content) {
            const body = content.replace(/^# Session Digest\n\n?/, '');
            const entries = body.split(/(?=### \d{4}-\d{2}-\d{2})/).map(e => e.trim()).filter(Boolean);
            const top = entries.slice(0, limit);
            if (top.length > 0) {
              return {
                content: [{
                  type: 'text' as const,
                  text: `## Session History (last ${top.length})\n\n` + top.join('\n\n'),
                }],
              };
            }
          }
        } catch { /* fall through */ }
      }

      // Fallback: scan conversations/*.md
      try {
        if (!fs.existsSync(CONVERSATIONS_DIR)) {
          return { content: [{ type: 'text' as const, text: 'No session history yet.' }] };
        }
        const files = fs.readdirSync(CONVERSATIONS_DIR)
          .filter(f => f.endsWith('.md'))
          .sort().reverse().slice(0, limit);
        if (files.length === 0) {
          return { content: [{ type: 'text' as const, text: 'No session history yet.' }] };
        }
        const summaries = files.map(file => {
          const text = fs.readFileSync(path.join(CONVERSATIONS_DIR, file), 'utf-8');
          const preview = text.split('\n').filter(l => l.trim()).slice(0, 3).join(' | ');
          const dateMatch = file.match(/(\d{4}-\d{2}-\d{2})/);
          const date = dateMatch ? dateMatch[1] : file;
          return `### ${date}\n${preview}`;
        });
        return {
          content: [{
            type: 'text' as const,
            text: `## Session History (last ${summaries.length})\n\n` + summaries.join('\n\n'),
          }],
        };
      } catch {
        return { content: [{ type: 'text' as const, text: 'No session history yet.' }] };
      }
    },
  );

  // ── memory_forget (remove facts by id or text match) ─────────────────────

  server.tool(
    'memory_forget',
    'Remove one or more facts from long-term memory. Use this when you realise a stored fact is wrong, outdated, or noise (e.g. a transient error stored as a permanent fact). Provide either a fact id (from recall_facts) or a query string that matches the text to remove.',
    {
      id: z.string().optional().describe('Exact fact id to remove (e.g. "f-19ce0a2424f-v3dw")'),
      query: z.string().optional().describe('Text to match — removes all facts whose text contains this string (case-insensitive)'),
    },
    async (args) => {
      if (!args.id && !args.query) {
        return { content: [{ type: 'text' as const, text: 'Provide either id or query.' }] };
      }
      ensureMemoryDir();
      if (!fs.existsSync(FACTS_FILE)) {
        return { content: [{ type: 'text' as const, text: 'No facts stored yet.' }] };
      }
      const lines = fs.readFileSync(FACTS_FILE, 'utf-8').trim().split('\n').filter(Boolean);
      const before = lines.length;
      const removed: string[] = [];

      const kept = lines.filter(line => {
        try {
          const f = JSON.parse(line);
          const matchById = args.id && f.id === args.id;
          const matchByQuery = args.query && f.text?.toLowerCase().includes(args.query.toLowerCase());
          if (matchById || matchByQuery) {
            removed.push(f.text?.slice(0, 80) ?? f.id);
            return false;
          }
          return true;
        } catch { return true; }
      });

      if (removed.length === 0) {
        return { content: [{ type: 'text' as const, text: 'No matching facts found.' }] };
      }

      const tmp = `${FACTS_FILE}.tmp`;
      fs.writeFileSync(tmp, kept.join('\n') + (kept.length ? '\n' : ''));
      fs.renameSync(tmp, FACTS_FILE);

      return {
        content: [{
          type: 'text' as const,
          text: `Removed ${removed.length} fact(s) (${before} → ${kept.length}):\n${removed.map(r => `• ${r}`).join('\n')}`,
        }],
      };
    },
  );

  // ── memory_consolidate_now (trigger consolidation immediately via IPC) ─────

  server.tool(
    'memory_consolidate_now',
    'Trigger a memory consolidation immediately — extracts facts, updates profile, and regenerates CLAUDE.md. Normally consolidation runs automatically at end of session. Use this when you\'ve learned something important mid-session and want it persisted to long-term memory now.',
    {},
    async () => {
      try {
        fs.mkdirSync(IPC_MESSAGES_DIR, { recursive: true });
        const filename = `consolidate-${Date.now()}.json`;
        fs.writeFileSync(
          path.join(IPC_MESSAGES_DIR, filename),
          JSON.stringify({ type: 'consolidate_now', timestamp: new Date().toISOString() }),
        );
        return {
          content: [{
            type: 'text' as const,
            text: 'Consolidation queued — memory will be processed and CLAUDE.md regenerated within the next 30 seconds.',
          }],
        };
      } catch (err) {
        return {
          content: [{
            type: 'text' as const,
            text: `Failed to queue consolidation: ${String(err)}`,
          }],
        };
      }
    },
  );

  // ── Legacy: memory_search (TF-IDF over conversations + old memories.json) ─

  server.tool(
    'memory_search',
    'Search past conversations and stored facts using keyword matching. Use this when you need to find something from previous sessions.',
    {
      query: z.string().describe('What to search for (natural language)'),
      max_results: z.number().optional().describe('Maximum results to return (default: 5)'),
      include_conversations: z.boolean().optional().describe('Also search archived conversations (default: true)'),
      tags: z.array(z.string()).optional().describe('Optional tag filter — only return facts that have at least one matching tag'),
    },
    async (args) => {
      const queryTokens = tokenize(args.query);
      const maxResults = args.max_results || 5;
      const includeConvos = args.include_conversations !== false;
      const tagFilter = args.tags && args.tags.length > 0 ? new Set(args.tags) : null;

      const results: { text: string; score: number; source: string }[] = [];

      // Search legacy memories.json (no tags on legacy entries — skip tag filter for these)
      if (!tagFilter) {
        const store = loadLegacyStore();
        for (const entry of store.entries) {
          const score = computeSimilarity(queryTokens, entry.tokens);
          if (score > 0.05) {
            results.push({ text: entry.text, score, source: `memory (${entry.createdAt.split('T')[0]})` });
          }
        }
      }

      // Search facts.jsonl — track matched texts so we can update last_accessed
      const matchedFactTexts = new Set<string>();
      const factsRaw = readFileOrEmpty(FACTS_FILE);
      if (factsRaw.trim()) {
        for (const line of factsRaw.trim().split('\n')) {
          try {
            const fact = JSON.parse(line);
            // Apply tag filter if provided — fact must have at least one matching tag
            if (tagFilter) {
              const factTags: string[] = Array.isArray(fact.tags) ? fact.tags : [];
              if (!factTags.some((t: string) => tagFilter.has(t))) continue;
            }
            const docTokens = tokenize(fact.text);
            const score = computeSimilarity(queryTokens, docTokens);
            if (score > 0.05) {
              results.push({ text: fact.text, score: score * (fact.confidence || 1), source: `fact (${fact.category || 'general'})` });
              matchedFactTexts.add(fact.text);
            }
          } catch { /* skip */ }
        }
      }

      // Search conversation archives
      if (includeConvos) {
        const snippets = loadConversationSnippets();
        for (const snippet of snippets) {
          const docTokens = tokenize(snippet.text);
          const score = computeSimilarity(queryTokens, docTokens);
          if (score > 0.05) {
            results.push({ text: snippet.text.slice(0, 500), score, source: `conversation (${snippet.file})` });
          }
        }
      }

      results.sort((a, b) => b.score - a.score);
      const topResults = results.slice(0, maxResults);

      if (topResults.length === 0) {
        return { content: [{ type: 'text' as const, text: 'No relevant memories found.' }] };
      }

      // Update last_accessed + nudge confidence for matched facts (async, non-blocking)
      if (matchedFactTexts.size > 0) {
        setImmediate(() => updateFactsLastAccessed(matchedFactTexts));
      }

      const formatted = topResults
        .map((r, i) => `[${i + 1}] (${r.source}, score: ${r.score.toFixed(2)})\n${r.text}`)
        .join('\n\n---\n\n');

      return { content: [{ type: 'text' as const, text: `Found ${topResults.length} results:\n\n${formatted}` }] };
    },
  );
}
