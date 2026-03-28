/**
 * Synth Memory — Post-Session Consolidation Engine
 *
 * Runs after container exits. Reads the session transcript (JSONL)
 * and calls Haiku (via Claude CLI) to produce ONE structured JSON output:
 *   - profile            → profile.md (overwrite)
 *   - core_active_context → core.md Active Context section (merge)
 *   - new_facts          → facts.jsonl (append)
 *   - decayed_fact_ids   → facts.jsonl (confidence update)
 *   - new_decisions      → decisions.jsonl (append)
 *   - superseded_decision_ids → decisions.jsonl (status update)
 *   - patterns           → patterns.md (overwrite)
 *   - session_digest_entry → session-digest.md (prepend, keep 10)
 *
 * Also appends a run record to consolidation-log.jsonl.
 * Uses `claude` CLI with --print mode (OAuth token, no API key needed).
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { DATA_DIR } from '../containers.js';
import { getMemoryDir, renderReturningUserClaudeMd } from './claude-md-templates.js';
import { addTraceEvent } from '../trace.js';

const HAIKU_MODEL = 'claude-haiku-4-5-20251001';
const FACTS_HARD_CAP = 500;

// ─── Claude CLI call ──────────────────────────────────────────────────────────

interface HaikuResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

function callHaikuSync(prompt: string): HaikuResult {
  // Build clean env once — strip CLAUDECODE so the nested-session guard
  // doesn't block the consolidation subprocess.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k !== 'CLAUDECODE' && v !== undefined) env[k] = v;
  }
  env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}`;

  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const raw = execFileSync('claude', [
        '--print',
        '--model', HAIKU_MODEL,
        '--max-turns', '1',
        prompt,
      ], {
        encoding: 'utf-8',
        timeout: 180000,
        env,
      });
      const text = raw.trim();
      // Estimate tokens (~4 chars per token). Good enough for consumption monitoring.
      const tokensIn = Math.round(prompt.length / 4);
      const tokensOut = Math.round(text.length / 4);
      return { text, tokensIn, tokensOut };
    } catch (e) {
      console.error(`[consolidation] Claude CLI error (attempt ${attempt}/${MAX_ATTEMPTS}): ${e}`);
      // No sleep between retries — Atomics.wait blocks the gateway event loop.
      // Three immediate retries are sufficient for transient failures.
    }
  }
  return { text: '', tokensIn: 0, tokensOut: 0 };
}

// ─── Transcript reader ────────────────────────────────────────────────────────

function extractMessagesFromJsonl(filePath: string): string[] {
  const lines = fs.readFileSync(filePath, 'utf-8').trim().split('\n');
  const messages: string[] = [];
  for (const line of lines.slice(-200)) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'human') {
        const content = obj.message?.content;
        if (typeof content === 'string' && content.trim()) {
          messages.push(`USER: ${content.slice(0, 500)}`);
        } else if (Array.isArray(content)) {
          for (const c of content) {
            if (c?.type === 'text' && c.text?.trim()) {
              messages.push(`USER: ${c.text.slice(0, 500)}`);
            }
          }
        }
      } else if (obj.type === 'assistant') {
        const content = obj.message?.content;
        if (typeof content === 'string' && content.trim()) {
          messages.push(`ASSISTANT: ${content.slice(0, 500)}`);
        } else if (Array.isArray(content)) {
          for (const c of content) {
            if (c?.type === 'text' && c.text?.trim()) {
              messages.push(`ASSISTANT: ${c.text.slice(0, 500)}`);
            }
          }
        }
      }
    } catch { /* skip */ }
  }
  return messages;
}

function getLatestTranscript(userId: string): string {
  const sessionsDir = path.join(DATA_DIR, 'users', userId, '.claude', 'projects', '-workspace-group');
  try {
    if (!fs.existsSync(sessionsDir)) return '';

    const now = Date.now();
    const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

    // Sort all JSONL files newest-first, keep up to 3 from the last 24 hours
    const files = fs.readdirSync(sessionsDir)
      .filter(f => f.endsWith('.jsonl'))
      .map(f => {
        const fullPath = path.join(sessionsDir, f);
        let mtime = 0;
        try { mtime = fs.statSync(fullPath).mtimeMs; } catch { /* skip */ }
        return { name: f, fullPath, mtime };
      })
      .filter(f => (now - f.mtime) < TWENTY_FOUR_HOURS)
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 3);

    if (files.length === 0) return '';

    // Read each file and concatenate with session break markers
    const sessionParts: string[] = [];
    for (const file of files) {
      try {
        const msgs = extractMessagesFromJsonl(file.fullPath);
        if (msgs.length > 0) {
          sessionParts.push(msgs.join('\n'));
        }
      } catch { /* skip unreadable files */ }
    }

    if (sessionParts.length === 0) return '';

    // Newest session first; separate with break markers so Haiku sees session boundaries
    return sessionParts.join('\n\n---SESSION BREAK---\n\n');
  } catch { return ''; }
}

// ─── Output schema ────────────────────────────────────────────────────────────

interface ConsolidationOutput {
  profile: string;
  core_active_context: string;
  new_facts: { text: string; category: string; tags: string[] }[];
  decayed_fact_ids: string[];
  new_decisions: { description: string; rationale: string; date: string }[];
  superseded_decision_ids: string[];
  tag_enrichment: { id: string; tags: string[] }[];
  patterns: string;
  session_digest_entry: string;
}

// ─── Fact deduplication ───────────────────────────────────────────────────────

function jaccardSimilarity(a: string, b: string): number {
  const tokA = new Set(a.toLowerCase().split(/\W+/).filter(t => t.length > 3));
  const tokB = new Set(b.toLowerCase().split(/\W+/).filter(t => t.length > 3));
  if (tokA.size === 0 && tokB.size === 0) return 1;
  let intersection = 0;
  for (const t of tokA) { if (tokB.has(t)) intersection++; }
  const union = tokA.size + tokB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function isDuplicateFact(newText: string, existing: FactEntry[]): boolean {
  return existing.some(f => jaccardSimilarity(newText, f.text) > 0.7);
}

// ─── Single comprehensive Haiku call ─────────────────────────────────────────

function runConsolidationCall(
  transcript: string,
  existingProfile: string,
  existingPatterns: string,
  untaggedFacts: { id: string; text: string; category: string }[],
): { output: ConsolidationOutput; tokensIn: number; tokensOut: number } | null {
  const untaggedSection = untaggedFacts.length > 0
    ? `\n\nUNTAGGED FACTS TO ENRICH (add 2-4 specific tags to each):\n${untaggedFacts.slice(0, 30).map(f => `  {"id": "${f.id}", "category": "${f.category}", "text": "${f.text.replace(/"/g, "'")}"}`).join('\n')}`
    : '';

  const systemPrompt = `You are a memory consolidation engine. Given a user's conversation history and current memory files, produce an updated memory snapshot. Output ONLY valid JSON — no markdown fencing, no preamble, no trailing text.

CRITICAL: If the existing profile contains a "## Corrections to apply" section, those corrections are FACTS that MUST override anything else in the profile. Incorporate them fully — do not repeat the incorrect information.

Schema:
{
  "profile": "dense prose, ~300 words max, covering: who the user is, their work context, communication style, goals, relationship history",
  "core_active_context": "3-5 SHORT lines summarising THIS session only — what was discussed, what is pending, what changed. Do NOT include the user profile or biographical details here.",
  "new_facts": [{"text": "...", "category": "professional|personal|preference|decision|technical|relationship", "tags": ["tag1","tag2"]}],
  "decayed_fact_ids": [],
  "new_decisions": [{"description": "...", "rationale": "...", "date": "YYYY-MM-DD"}],
  "superseded_decision_ids": [],
  "tag_enrichment": [{"id": "fact-id-from-untagged-list", "tags": ["tag1","tag2","tag3"]}],
  "patterns": "behavioral pattern notes — communication style, working patterns, preferences observed",
  "session_digest_entry": "one short paragraph summarising THIS session for future reference"
}

Rules:
- Only output facts explicitly stated or clearly demonstrated about the USER. No guessing.
- Facts must be about the user (who they are, what they do, preferences, relationships, decisions) — NOT about the assistant, the system, or infrastructure implementation details (NanoClaw internals, consolidation engine, MCP tools, container architecture, etc.)
- Do NOT store transient events as facts (e.g. authentication errors, API failures, timeouts) — these are noise, not user facts.
- Do NOT store facts the assistant speculated or inferred without user confirmation.
- If a field has no data, use empty string or empty array.
- For tag_enrichment, only include entries for facts in the UNTAGGED FACTS list.`;

  const userMessage = `EXISTING PROFILE:\n${existingProfile || '(none)'}\n\nEXISTING PATTERNS:\n${existingPatterns || '(none)'}${untaggedSection}\n\nSESSION TRANSCRIPT:\n${transcript.slice(-8000)}\n\nToday: ${new Date().toISOString().split('T')[0]}\n\nProduce the JSON:`;

  const { text: raw, tokensIn, tokensOut } = callHaikuSync(`${systemPrompt}\n\n---\n\n${userMessage}`);
  if (!raw) return null;

  try {
    const cleaned = raw
      .replace(/^```json\s*/m, '')
      .replace(/^```\s*/m, '')
      .replace(/```\s*$/m, '')
      .trim();
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace === -1) return null;
    const output = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as ConsolidationOutput;
    return { output, tokensIn, tokensOut };
  } catch (e) {
    console.warn(`[consolidation] JSON parse error: ${e}`);
    console.warn(`[consolidation] Raw output (first 500): ${raw.slice(0, 500)}`);
    return null;
  }
}

// ─── Atomic file write ────────────────────────────────────────────────────────

function atomicWrite(filePath: string, content: string): void {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content, 'utf-8');
  fs.renameSync(tmp, filePath);
}

// ─── core.md: merge only Active Context section ───────────────────────────────

function mergeCoreActiveContext(corePath: string, newContext: string): void {
  if (!newContext?.trim()) return;

  let existing = fs.existsSync(corePath)
    ? fs.readFileSync(corePath, 'utf-8')
    : '# Core Memory\n\n## Active Context\n';

  const newSection = `## Active Context\n${newContext.trim()}\n`;
  const sectionRegex = /(## Active Context\n)([\s\S]*?)(?=\n## |\n# |$)/;

  existing = sectionRegex.test(existing)
    ? existing.replace(sectionRegex, newSection)
    : existing.trimEnd() + '\n\n' + newSection;

  atomicWrite(corePath, existing);
}

// ─── facts.jsonl: append + category-aware decay ───────────────────────────────

interface FactEntry {
  id: string;
  text: string;
  category: string;
  tags: string[];
  confidence: number;
  created_at: string;
  last_accessed: string;
}

// Decay rate per day (0 = no decay). Floor = minimum confidence.
const DECAY_BY_CATEGORY: Record<string, { rate: number; floor: number }> = {
  professional: { rate: 0,     floor: 0.1 },
  personal:     { rate: 0,     floor: 0.1 },
  relationship: { rate: 0,     floor: 0.1 },
  decision:     { rate: 0,     floor: 0.1 }, // superseded via superseded_decision_ids
  technical:    { rate: 0.01,  floor: 0.2 },
  preference:   { rate: 0.02,  floor: 0.1 },
  general:      { rate: 0.015, floor: 0.1 },
};

function applyFactsUpdate(
  factsPath: string,
  newFacts: { text: string; category: string; tags: string[] }[],
  decayedIds: string[],
  preloaded?: FactEntry[],
): { added: number; decayed: number } {
  fs.mkdirSync(path.dirname(factsPath), { recursive: true });

  let existing: FactEntry[] = preloaded ?? [];
  if (!preloaded) {
    if (fs.existsSync(factsPath)) {
      const raw = fs.readFileSync(factsPath, 'utf-8').trim();
      if (raw) {
        existing = raw.split('\n')
          .map(l => { try { return JSON.parse(l) as FactEntry; } catch { return null; } })
          .filter((f): f is FactEntry => f !== null);
      }
    }
  }

  const now = Date.now();
  const DAY_MS = 86400000;
  const decayedIdSet = new Set(decayedIds);
  let decayedCount = 0;

  existing = existing.map(fact => {
    const { rate, floor } = DECAY_BY_CATEGORY[fact.category] ?? DECAY_BY_CATEGORY.general;

    if (decayedIdSet.has(fact.id)) {
      fact.confidence = Math.max(floor, fact.confidence - 0.2);
      decayedCount++;
      return fact;
    }

    if (rate > 0) {
      const age = (now - new Date(fact.last_accessed ?? fact.created_at).getTime()) / DAY_MS;
      if (age > 1) {
        const newConf = Math.max(floor, fact.confidence - (age * rate));
        if (newConf < fact.confidence) {
          fact.confidence = newConf;
          decayedCount++;
        }
      }
    }

    return fact;
  });

  // Hard cap: at 500, prune entries below 0.1
  if (existing.length >= FACTS_HARD_CAP) {
    existing = existing.filter(f => f.confidence >= 0.1);
    if (existing.length >= FACTS_HARD_CAP) {
      existing.sort((a, b) => b.confidence - a.confidence);
      existing = existing.slice(0, FACTS_HARD_CAP - newFacts.length);
    }
  }

  const today = new Date().toISOString();
  const appended: FactEntry[] = newFacts.map(f => ({
    id: `f-${Date.now().toString(16)}-${Math.random().toString(36).slice(2, 6)}`,
    text: f.text,
    category: f.category ?? 'general',
    tags: f.tags ?? [],
    confidence: 1.0,
    created_at: today,
    last_accessed: today,
  }));

  atomicWrite(factsPath, [...existing, ...appended].map(f => JSON.stringify(f)).join('\n') + '\n');
  return { added: appended.length, decayed: decayedCount };
}

// ─── decisions.jsonl: append + mark superseded ───────────────────────────────

function applyDecisionsUpdate(
  decisionsPath: string,
  newDecisions: { description: string; rationale: string; date: string }[],
  supersededIds: string[],
): number {
  fs.mkdirSync(path.dirname(decisionsPath), { recursive: true });

  let existing: Record<string, unknown>[] = [];
  if (fs.existsSync(decisionsPath)) {
    const raw = fs.readFileSync(decisionsPath, 'utf-8').trim();
    if (raw) {
      existing = raw.split('\n')
        .map(l => { try { return JSON.parse(l); } catch { return null; } })
        .filter((d): d is Record<string, unknown> => d !== null);
    }
  }

  const supersededSet = new Set(supersededIds);
  existing = existing.map(d =>
    supersededSet.has(d.id as string) ? { ...d, status: 'superseded' } : d
  );

  const today = new Date().toISOString().split('T')[0];
  const appended = newDecisions.map(d => ({
    id: `d-${Date.now().toString(16)}-${Math.random().toString(36).slice(2, 6)}`,
    decision: d.description,
    context: d.rationale,
    date: d.date ?? today,
    status: 'active',
    timestamp: new Date().toISOString(),
  }));

  atomicWrite(decisionsPath, [...existing, ...appended].map(d => JSON.stringify(d)).join('\n') + '\n');
  return appended.length;
}

// ─── session-digest.md: prepend, keep 10 entries ─────────────────────────────

function prependSessionDigest(digestPath: string, entry: string): void {
  if (!entry?.trim()) return;
  fs.mkdirSync(path.dirname(digestPath), { recursive: true });

  const today = new Date().toISOString().split('T')[0];
  const newEntry = `### ${today}\n${entry.trim()}\n`;

  const existing = fs.existsSync(digestPath) ? fs.readFileSync(digestPath, 'utf-8') : '';
  const body = existing.replace(/^# Session Digest\n\n?/, '');
  const entries = body.split(/(?=### \d{4}-\d{2}-\d{2})/).map(e => e.trim()).filter(Boolean);

  atomicWrite(digestPath, '# Session Digest\n\n' + [newEntry.trim(), ...entries].slice(0, 10).join('\n\n') + '\n');
}

// ─── memory-log.jsonl (fine-grained audit trail) ─────────────────────────────

function appendMemoryLog(
  memDir: string,
  operation: string,
  details: Record<string, unknown>,
): void {
  try {
    const logPath = path.join(memDir, 'memory-log.jsonl');
    const line = JSON.stringify({ timestamp: new Date().toISOString(), operation, ...details });
    fs.appendFileSync(logPath, line + '\n');
  } catch { /* non-critical — never block consolidation */ }
}

// ─── consolidation-log.jsonl ──────────────────────────────────────────────────

function appendConsolidationLog(
  logPath: string,
  entry: Record<string, unknown>,
): void {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const existing = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf-8').trimEnd() : '';
  const line = JSON.stringify({ ...entry, timestamp: new Date().toISOString(), model: HAIKU_MODEL });
  fs.writeFileSync(logPath, (existing ? existing + '\n' : '') + line + '\n', 'utf-8');
}

// ─── Global concurrency limiter (max 3 simultaneous Haiku calls) ─────────────
// Prevents API rate-limit errors and resource spikes when many users consolidate at once.

const MAX_CONCURRENT_CONSOLIDATIONS = 3;
let _activeConsolidations = 0;
const _waitQueue: Array<() => void> = [];

function acquireConsolidationSlot(): Promise<void> {
  if (_activeConsolidations < MAX_CONCURRENT_CONSOLIDATIONS) {
    _activeConsolidations++;
    return Promise.resolve();
  }
  return new Promise(resolve => _waitQueue.push(resolve));
}

function releaseConsolidationSlot(): void {
  const next = _waitQueue.shift();
  if (next) {
    // Hand the slot directly to the next waiter — count stays the same
    next();
  } else {
    _activeConsolidations--;
  }
}

// ─── Main entry point ─────────────────────────────────────────────────────────

export async function runConsolidation(userId: string, trigger = 'idle_timeout'): Promise<void> {
  console.log(`[consolidation] Queued (trigger=${trigger}) for ${userId.slice(0, 8)}, active=${_activeConsolidations}/${MAX_CONCURRENT_CONSOLIDATIONS}`);

  // Wait for a global slot — caps concurrent Haiku API calls across all users
  await acquireConsolidationSlot();

  const startMs = Date.now();
  const memDir = getMemoryDir(userId);
  const lockPath = path.join(memDir, '.consolidation.lock');
  const logPath = path.join(memDir, 'consolidation-log.jsonl');

  try {
    console.log(`[consolidation] Starting (trigger=${trigger}) for ${userId.slice(0, 8)}...`);

    // Per-user file lock — prevent concurrent consolidations from corrupting facts.jsonl
    fs.mkdirSync(memDir, { recursive: true });
    if (fs.existsSync(lockPath)) {
      try {
        const lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
        if (lockAgeMs < 10 * 60 * 1000) {
          console.warn(`[consolidation] Lock exists and is ${Math.round(lockAgeMs / 1000)}s old — skipping for ${userId.slice(0, 8)}`);
          return;
        }
        // Stale lock (>10 min) — remove and proceed
        fs.unlinkSync(lockPath);
        console.warn(`[consolidation] Removed stale lock for ${userId.slice(0, 8)}`);
      } catch { /* ignore stat/unlink errors */ }
    }
    fs.writeFileSync(lockPath, String(Date.now()));

    try {
      await runConsolidationLocked(userId, trigger, startMs, memDir, logPath);
    } finally {
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  } finally {
    releaseConsolidationSlot();
  }
}

async function runConsolidationLocked(userId: string, trigger: string, startMs: number, memDir: string, logPath: string): Promise<void> {

  const transcript = getLatestTranscript(userId);
  if (!transcript || transcript.length < 20) {
    console.log(`[consolidation] Skipping — transcript too short for ${userId.slice(0, 8)}`);
    return;
  }

  const profilePath = path.join(memDir, 'profile.md');
  const correctionsPath = path.join(memDir, 'profile-corrections.md');
  const patternsPath = path.join(memDir, 'patterns.md');
  const factsPath = path.join(memDir, 'facts.jsonl');

  let existingProfile = fs.existsSync(profilePath) ? fs.readFileSync(profilePath, 'utf-8') : '';
  // Append any user-supplied corrections so Haiku incorporates them into the new profile
  if (fs.existsSync(correctionsPath)) {
    const corrections = fs.readFileSync(correctionsPath, 'utf-8').trim();
    if (corrections) {
      existingProfile += `\n\n## Corrections to apply\n${corrections}`;
    }
  }
  const existingPatterns = fs.existsSync(patternsPath) ? fs.readFileSync(patternsPath, 'utf-8') : '';

  // Load existing facts for deduplication and tag enrichment
  let existingFacts: FactEntry[] = [];
  if (fs.existsSync(factsPath)) {
    const raw = fs.readFileSync(factsPath, 'utf-8').trim();
    if (raw) {
      existingFacts = raw.split('\n')
        .map(l => { try { return JSON.parse(l) as FactEntry; } catch { return null; } })
        .filter((f): f is FactEntry => f !== null);
    }
  }

  // Find facts with empty/missing tags to enrich
  const untaggedFacts = existingFacts
    .filter(f => !f.tags || f.tags.length === 0)
    .map(f => ({ id: f.id, text: f.text, category: f.category }));

  let factsAdded = 0;
  let factsDecayed = 0;
  let tagsEnriched = 0;
  let decisionsAdded = 0;
  let profileUpdated = false;
  let tokensIn = 0;
  let tokensOut = 0;
  let error: string | undefined;

  try {
    const result = runConsolidationCall(transcript, existingProfile, existingPatterns, untaggedFacts);

    if (!result) {
      error = 'Haiku returned empty or unparseable output';
      console.warn(`[consolidation] ${error} for ${userId.slice(0, 8)}`);
    } else {
      const { output } = result;
      tokensIn = result.tokensIn;
      tokensOut = result.tokensOut;
      console.log(`[consolidation] Token usage: ~${tokensIn} in, ~${tokensOut} out for ${userId.slice(0, 8)}`);

      fs.mkdirSync(memDir, { recursive: true });

      // 1. profile.md
      if (output.profile?.trim()) {
        atomicWrite(profilePath, output.profile.trim() + '\n');
        profileUpdated = true;
        appendMemoryLog(memDir, 'profile_updated', { sizeChars: output.profile.length });
        // Clear corrections file — they've been incorporated into the new profile
        if (fs.existsSync(correctionsPath)) {
          fs.writeFileSync(correctionsPath, '');
        }
      }

      // 2. core.md Active Context
      const corePath = path.join(memDir, 'core.md');
      mergeCoreActiveContext(corePath, output.core_active_context);
      if (output.core_active_context?.trim()) {
        appendMemoryLog(memDir, 'core_merged', { sizeChars: output.core_active_context.length });
      }

      // 3. facts.jsonl — deduplicate new_facts against existing, then apply tag enrichment
      const dedupedNewFacts = (output.new_facts ?? []).filter(
        (f: { text: string; category: string; tags: string[] }) => !isDuplicateFact(f.text, existingFacts)
      );
      const skippedDups = (output.new_facts?.length ?? 0) - dedupedNewFacts.length;
      if (skippedDups > 0) {
        console.log(`[consolidation] Skipped ${skippedDups} duplicate fact(s) for ${userId.slice(0, 8)}`);
      }

      // Apply tag enrichment to existing facts before writing
      const tagEnrichMap = new Map<string, string[]>();
      for (const e of output.tag_enrichment ?? []) {
        if (e.id && Array.isArray(e.tags) && e.tags.length > 0) tagEnrichMap.set(e.id, e.tags);
      }
      if (tagEnrichMap.size > 0) {
        existingFacts = existingFacts.map(f =>
          tagEnrichMap.has(f.id) ? { ...f, tags: tagEnrichMap.get(f.id)! } : f
        );
        tagsEnriched = tagEnrichMap.size;
      }

      const factsResult = applyFactsUpdate(
        factsPath,
        dedupedNewFacts,
        output.decayed_fact_ids ?? [],
        existingFacts,
      );
      factsAdded = factsResult.added;
      factsDecayed = factsResult.decayed;
      if (factsAdded > 0 || factsDecayed > 0) {
        appendMemoryLog(memDir, 'facts_updated', { added: factsAdded, decayed: factsDecayed, tagsEnriched });
      }

      // 4. decisions.jsonl
      decisionsAdded = applyDecisionsUpdate(
        path.join(memDir, 'decisions.jsonl'),
        output.new_decisions ?? [],
        output.superseded_decision_ids ?? [],
      );
      if (decisionsAdded > 0) {
        appendMemoryLog(memDir, 'decisions_added', { count: decisionsAdded });
      }

      // 5. patterns.md
      if (output.patterns?.trim()) {
        atomicWrite(patternsPath, `# Behavioral Patterns\n\n${output.patterns.trim()}\n`);
        appendMemoryLog(memDir, 'patterns_updated', { sizeChars: output.patterns.length });
      }

      // 6. session-digest.md
      prependSessionDigest(path.join(memDir, 'session-digest.md'), output.session_digest_entry);
      if (output.session_digest_entry?.trim()) {
        appendMemoryLog(memDir, 'session_digest_written', { sizeChars: output.session_digest_entry.length });
      }

      // 7. Re-render CLAUDE.md
      const claudeMdPath = path.join(DATA_DIR, 'users', userId, 'group', 'CLAUDE.md');
      if (fs.existsSync(claudeMdPath)) {
        const content = fs.readFileSync(claudeMdPath, 'utf-8');
        if (!content.includes('# Onboarding')) {
          atomicWrite(claudeMdPath, renderReturningUserClaudeMd(userId));
          console.log(`[consolidation] CLAUDE.md re-rendered for ${userId.slice(0, 8)}`);
        }
      }

      console.log(`[consolidation] +${factsAdded} facts, +${decisionsAdded} decisions, ${factsDecayed} decayed, ${tagsEnriched} tags enriched for ${userId.slice(0, 8)}`);
    }
  } catch (e) {
    error = String(e);
    console.error(`[consolidation] Error for ${userId.slice(0, 8)}: ${e}`);
  }

  const durationMs = Date.now() - startMs;

  appendConsolidationLog(logPath, {
    userId: userId.slice(0, 8),
    trigger,
    durationMs,
    factsAdded,
    factsDecayed,
    decisionsAdded,
    profileUpdated,
    ...(error ? { error } : {}),
  });

  addTraceEvent(null, null, 'consolidation_run', error ? 'error' : 'info', JSON.stringify({
    userId: userId.slice(0, 8),
    trigger,
    durationMs,
    model: HAIKU_MODEL,
    profileUpdated,
    factsAdded,
    factsDecayed,
    decisionsAdded,
    tagsEnriched,
    tokensIn,
    tokensOut,
    ...(error ? { error } : {}),
  }));

  // Snapshot memory health stats after consolidation
  if (!error) {
    try {
      const factsPath = path.join(memDir, 'facts.jsonl');
      let factsTotal = 0;
      let factsAboveThreshold = 0;
      if (fs.existsSync(factsPath)) {
        const lines = fs.readFileSync(factsPath, 'utf-8').trim().split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const f = JSON.parse(line) as { confidence?: number };
            factsTotal++;
            if ((f.confidence ?? 1) >= 0.3) factsAboveThreshold++;
          } catch { /* skip */ }
        }
      }

      const profilePath = path.join(memDir, 'profile.md');
      let profileAgeHours: number | null = null;
      if (fs.existsSync(profilePath)) {
        const mtime = fs.statSync(profilePath).mtimeMs;
        profileAgeHours = (Date.now() - mtime) / 3600000;
      }

      addTraceEvent(null, null, 'memory_stats', 'info', JSON.stringify({
        userId: userId.slice(0, 8),
        factsTotal,
        factsAboveThreshold,
        profileAgeHours,
        lastConsolidation: new Date().toISOString(),
      }));
    } catch (statsErr) {
      console.warn(`[consolidation] insertMemoryStats failed: ${statsErr}`);
    }
  }

  console.log(`[consolidation] Done for ${userId.slice(0, 8)} (${Date.now() - startMs}ms)`);
}

// ─── Helper: last consolidation timestamp (for periodic trigger) ──────────────

export function getLastConsolidationTime(userId: string): number {
  const logPath = path.join(getMemoryDir(userId), 'consolidation-log.jsonl');
  try {
    if (!fs.existsSync(logPath)) return 0;
    const lines = fs.readFileSync(logPath, 'utf-8').trim().split('\n').filter(Boolean);
    if (lines.length === 0) return 0;
    const last = JSON.parse(lines[lines.length - 1]);
    return last.timestamp ? new Date(last.timestamp).getTime() : 0;
  } catch { return 0; }
}

// ─── Periodic consolidation (extracted from observability-batch.ts) ────────────

const SIX_HOURS_MS = 6 * 3600_000;
const PERIODIC_CHECK_INTERVAL_MS = 60_000;
let periodicTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Start a periodic check that triggers consolidation for users who had
 * a session since their last consolidation and haven't consolidated in 6+ hours.
 */
export function startPeriodicConsolidation(): void {
  if (periodicTimer) return;
  console.log('[consolidation] Periodic consolidation check started (60s interval)');
  periodicTimer = setInterval(checkPeriodicConsolidation, PERIODIC_CHECK_INTERVAL_MS);
}

function checkPeriodicConsolidation(): void {
  const usersDir = path.join(DATA_DIR, 'users');
  if (!fs.existsSync(usersDir)) return;

  let userDirs: string[];
  try {
    userDirs = fs.readdirSync(usersDir);
  } catch { return; }

  const now = Date.now();
  for (const userId of userDirs) {
    try {
      const lastConsolidation = getLastConsolidationTime(userId);
      if (now - lastConsolidation < SIX_HOURS_MS) continue;

      const sessionsDir = path.join(DATA_DIR, 'users', userId, '.claude', 'projects', '-workspace-group');
      if (!fs.existsSync(sessionsDir)) continue;

      const latestSessionFile = fs.readdirSync(sessionsDir)
        .filter(f => f.endsWith('.jsonl'))
        .sort()
        .reverse()[0];

      if (!latestSessionFile) continue;

      const sessionMtime = fs.statSync(path.join(sessionsDir, latestSessionFile)).mtimeMs;
      if (sessionMtime > lastConsolidation) {
        console.log(`[consolidation] Periodic trigger for ${userId.slice(0, 8)} (last: ${lastConsolidation ? new Date(lastConsolidation).toISOString() : 'never'})`);
        runConsolidation(userId, 'periodic').catch(e =>
          console.error(`[consolidation] Periodic failed for ${userId.slice(0, 8)}: ${e}`)
        );
      }
    } catch { /* skip user on error */ }
  }
}
