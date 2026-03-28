/**
 * AWS Bedrock Agent Loop
 *
 * Uses the Bedrock Converse API with bearer token authentication.
 * Default model: amazon.nova-lite-v1:0
 *
 * Capabilities:
 *  - bash_exec tool for file/shell operations
 *  - All MCP tools from ipc-mcp-stdio (send_message, schedule_task, memory_*, nag_*, etc.)
 *  - Skill injection from SKILL.md files
 *  - Multi-turn conversations via IPC message loop
 *  - Close sentinel detection
 *  - Trace IPC for observability
 */

import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { ContainerInput, ContainerOutput } from './index.js';
import { writeOutput, log } from './index.js';

/** Thrown when Bedrock returns 401/403 so index.ts can fall through to Claude. */
export class BedrockAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BedrockAuthError';
  }
}

const IPC_INPUT_DIR = '/workspace/ipc/input';
const IPC_INPUT_CLOSE_SENTINEL = path.join(IPC_INPUT_DIR, '_close');
const IPC_POLL_MS = 500;
const DEFAULT_MODEL = 'amazon.nova-lite-v1:0';
const BEDROCK_REGION = 'us-east-1';
const MAX_TOOL_ROUNDS = 60;

// ─── Model Aliases ────────────────────────────────────────────────────────────
// Set BEDROCK_MODEL in .env to either a full model ID or a friendly alias below.
//
// Available aliases:
//   nova-lite   → amazon.nova-lite-v1:0   (fast, cheap — default)
//   nova-pro    → amazon.nova-pro-v1:0    (more capable, higher cost)
//   nova-micro  → amazon.nova-micro-v1:0  (ultra-fast, minimal cost)
//   glm-flash   → zai.glm-4.7-flash       (GLM 4.7 Flash — fast)
//   glm         → zai.glm-4.7             (GLM 4.7 — standard)
//   llama-3     → meta.llama3-70b-instruct-v1:0
//   mistral     → mistral.mistral-large-2402-v1:0
//
const MODEL_ALIASES: Record<string, string> = {
  'nova-lite':  'amazon.nova-lite-v1:0',
  'nova-pro':   'amazon.nova-pro-v1:0',
  'nova-micro': 'amazon.nova-micro-v1:0',
  'glm-flash':  'zai.glm-4.7-flash',
  'glm':        'zai.glm-4.7',
  'glm-5':      'zai.glm-5',
  'llama-3':    'meta.llama3-70b-instruct-v1:0',
  'mistral':    'mistral.mistral-large-2402-v1:0',
};

function resolveModel(modelEnv: string): string {
  return MODEL_ALIASES[modelEnv.toLowerCase()] ?? modelEnv;
}

// ─── Bedrock Converse API Types ───────────────────────────────────────────────

interface BedrockTextBlock {
  text: string;
}

interface BedrockToolUseBlock {
  toolUse: {
    toolUseId: string;
    name: string;
    input: Record<string, unknown>;
  };
}

interface BedrockToolResultBlock {
  toolResult: {
    toolUseId: string;
    content: Array<{ text: string }>;
    status: 'success' | 'error';
  };
}

type BedrockContentBlock = BedrockTextBlock | BedrockToolUseBlock | BedrockToolResultBlock;

interface BedrockMessage {
  role: 'user' | 'assistant';
  content: BedrockContentBlock[];
}

interface BedrockToolSpec {
  toolSpec: {
    name: string;
    description: string;
    inputSchema: { json: Record<string, unknown> };
  };
}

interface BedrockConverseRequest {
  messages: BedrockMessage[];
  system?: Array<{ text: string }>;
  toolConfig?: { tools: BedrockToolSpec[] };
  inferenceConfig?: { maxTokens?: number };
}

interface BedrockConverseResponse {
  output: { message: BedrockMessage };
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence';
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
}

// ─── Bedrock API Call ─────────────────────────────────────────────────────────

const RETRYABLE_STATUS = [429, 500, 502, 503];
const MAX_RETRIES = 3;

async function bedrockConverse(
  apiKey: string,
  modelId: string,
  body: BedrockConverseRequest,
): Promise<BedrockConverseResponse> {
  const encodedModelId = encodeURIComponent(modelId);
  const url = `https://bedrock-runtime.${BEDROCK_REGION}.amazonaws.com/model/${encodedModelId}/converse`;

  let lastError: Error = new Error('unreachable');

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.ok) {
      return response.json() as Promise<BedrockConverseResponse>;
    }

    const errorText = await response.text().catch(() => response.statusText);
    lastError = new Error(`Bedrock API ${response.status}: ${errorText}`);

    if (attempt < MAX_RETRIES && RETRYABLE_STATUS.includes(response.status)) {
      const delay = Math.min(1000 * 2 ** attempt, 10000);
      log(`Bedrock API ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await new Promise((r) => setTimeout(r, delay));
      continue;
    }

    break;
  }

  throw lastError;
}

// ─── Skill Injection ──────────────────────────────────────────────────────────

interface SkillDef {
  name: string;
  description: string;
  body: string;
}

function parseSkillMd(content: string): SkillDef | null {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return null;
  const frontmatter = match[1];
  const body = match[2].trim();
  const nameMatch = frontmatter.match(/^name:\s*(.+)$/m);
  const descMatch = frontmatter.match(/^description:\s*[>|]?\s*\n?([\s\S]*?)(?=\n\w|\n*$)/m);
  return {
    name: nameMatch?.[1]?.trim() || '',
    description: descMatch?.[1]?.replace(/\s+/g, ' ').trim() || '',
    body,
  };
}

function loadRelevantSkills(prompt: string): string {
  const skillsDirs = ['/home/node/.claude/skills', '/workspace/skills'];
  const skills: SkillDef[] = [];

  for (const dir of skillsDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      const skillMd = path.join(dir, entry, 'SKILL.md');
      if (!fs.existsSync(skillMd)) continue;
      try {
        const skill = parseSkillMd(fs.readFileSync(skillMd, 'utf-8'));
        if (skill?.name) skills.push(skill);
      } catch { /* skip */ }
    }
  }

  if (skills.length === 0) return '';
  const promptLower = prompt.toLowerCase();
  const injected: string[] = [];

  for (const skill of skills) {
    const alwaysInject = skill.name === 'agent-browser';
    const descWords = skill.description.toLowerCase().split(/\W+/).filter((w) => w.length > 4);
    const matches = descWords.some((w) => promptLower.includes(w));
    if (alwaysInject || matches) {
      injected.push(`\n\n---\n## Available Skill: ${skill.name}\n\n${skill.body}`);
      log(`Injecting skill: ${skill.name}`);
    }
  }

  return injected.join('\n');
}

function buildSystemPrompt(prompt: string): string {
  const parts: string[] = [];
  const claudeMdPaths = ['/workspace/global/CLAUDE.md', '/workspace/group/CLAUDE.md'];
  for (const p of claudeMdPaths) {
    if (fs.existsSync(p)) parts.push(fs.readFileSync(p, 'utf-8'));
  }
  const skills = loadRelevantSkills(prompt);
  if (skills) parts.push(skills);
  return parts.join('\n\n').trim();
}

// ─── Bash Tool ────────────────────────────────────────────────────────────────

function executeBash(command: string): string {
  try {
    const safeEnv = { ...process.env };
    delete safeEnv['AWS_BEDROCK_API_KEY'];
    delete safeEnv['ANTHROPIC_API_KEY'];
    delete safeEnv['CLAUDE_CODE_OAUTH_TOKEN'];
    const result = execSync(command, {
      encoding: 'utf-8',
      timeout: 60_000,
      env: safeEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return result || '(no output)';
  } catch (err: unknown) {
    const e = err as { message?: string; stderr?: string; stdout?: string; status?: number };
    const combined = [e.stdout, e.stderr].filter(Boolean).join('\n');
    return `Exit ${e.status ?? 1}: ${e.message || ''}\n${combined}`.trim();
  }
}

// ─── IPC Helpers ──────────────────────────────────────────────────────────────

function drainIpcInput(): string[] {
  const messages: string[] = [];
  try {
    fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });
    const files = fs.readdirSync(IPC_INPUT_DIR).filter((f) => f.endsWith('.json')).sort();
    for (const file of files) {
      const fp = path.join(IPC_INPUT_DIR, file);
      try {
        const data = JSON.parse(fs.readFileSync(fp, 'utf-8'));
        fs.unlinkSync(fp);
        if (data.type === 'message' && data.text) messages.push(data.text);
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e.code !== 'ENOENT' && !(err instanceof SyntaxError)) {
          try { fs.unlinkSync(fp); } catch { /* ignore */ }
        }
      }
    }
  } catch (err) {
    log(`IPC drain error: ${err instanceof Error ? err.message : String(err)}`);
  }
  return messages;
}

function checkCloseSentinel(): boolean {
  try {
    if (fs.existsSync(IPC_INPUT_CLOSE_SENTINEL)) {
      fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

const IPC_WAIT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

function waitForIpcMessage(): Promise<string | null> {
  return new Promise((resolve) => {
    const deadline = Date.now() + IPC_WAIT_TIMEOUT_MS;
    const poll = () => {
      if (checkCloseSentinel()) { resolve(null); return; }
      const messages = drainIpcInput();
      if (messages.length > 0) { resolve(messages.join('\n')); return; }
      if (Date.now() >= deadline) {
        log('IPC wait timeout (30 min), closing session');
        resolve(null);
        return;
      }
      setTimeout(poll, IPC_POLL_MS);
    };
    poll();
  });
}

// ─── Trace IPC ────────────────────────────────────────────────────────────────

function writeTraceIpc(data: object): void {
  const dir = '/workspace/ipc/traces';
  try {
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
    const tempPath = path.join(dir, `${filename}.tmp`);
    fs.writeFileSync(tempPath, JSON.stringify(data));
    fs.renameSync(tempPath, path.join(dir, filename));
  } catch { /* best-effort */ }
}

// ─── MCP Tool → Bedrock ToolSpec ─────────────────────────────────────────────

function toBedrockToolSpec(name: string, description: string, inputSchema: Record<string, unknown>): BedrockToolSpec {
  return {
    toolSpec: {
      name,
      description: description || name,
      inputSchema: { json: inputSchema },
    },
  };
}

// ─── Main Export ──────────────────────────────────────────────────────────────

export async function runBedrockLoop(
  initialPrompt: string,
  containerInput: ContainerInput,
  env: Record<string, string | undefined>,
  mcpServerPath: string,
): Promise<void> {
  const apiKey = env['AWS_BEDROCK_API_KEY'];
  if (!apiKey) {
    writeOutput({ status: 'error', result: null, error: 'AWS_BEDROCK_API_KEY not set in container secrets' });
    return;
  }

  const model = resolveModel(env['BEDROCK_MODEL'] ?? DEFAULT_MODEL);
  log(`Starting Bedrock loop — model: ${model}`);

  // ── Spawn MCP server ──
  const mcpEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) mcpEnv[k] = v;
  }
  mcpEnv['NANOCLAW_CHAT_JID'] = containerInput.chatJid;
  mcpEnv['NANOCLAW_GROUP_FOLDER'] = containerInput.groupFolder;
  mcpEnv['NANOCLAW_IS_MAIN'] = containerInput.isMain ? '1' : '0';

  const transport = new StdioClientTransport({
    command: 'node',
    args: [mcpServerPath],
    env: mcpEnv,
  });

  const mcpClient = new McpClient({ name: 'nanoclaw-bedrock', version: '1.0.0' }, {});
  let mcpConnected = false;

  try {
    await mcpClient.connect(transport);
    mcpConnected = true;
    log('MCP client connected');
  } catch (err) {
    log(`MCP connect failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── Discover MCP tools → Bedrock ToolSpec ──
  const bedrockTools: BedrockToolSpec[] = [
    toBedrockToolSpec(
      'bash_exec',
      'Execute a bash command in the container. Use for reading files (cat, ls, grep), writing files, running scripts, or any shell operation.',
      { type: 'object', properties: { command: { type: 'string', description: 'The bash command to execute' } }, required: ['command'] },
    ),
  ];

  if (mcpConnected) {
    try {
      const result = await mcpClient.listTools();
      for (const t of result.tools) {
        bedrockTools.push(
          toBedrockToolSpec(
            t.name,
            t.description ?? '',
            (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
          ),
        );
      }
      log(`Discovered ${result.tools.length} MCP tools`);
    } catch (err) {
      log(`Failed to list MCP tools: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── Build system prompt ──
  const systemText = buildSystemPrompt(initialPrompt);

  // Token accumulator
  let totalTokensIn = 0;
  let totalTokensOut = 0;

  // ── Conversation history persistence ──
  const HISTORY_FILE = '/workspace/group/conversation-history.json';
  const MAX_HISTORY_MESSAGES = 40; // 20 user+assistant pairs

  function loadHistory(): BedrockMessage[] {
    try {
      const raw = fs.readFileSync(HISTORY_FILE, 'utf-8');
      // Reject oversized files (> 2 MB) to prevent token overflow attacks
      if (raw.length > 2 * 1024 * 1024) {
        log('History file too large (> 2 MB), ignoring');
        return [];
      }
      const history = JSON.parse(raw) as unknown;
      if (
        Array.isArray(history) &&
        history.every(
          (m) =>
            m !== null &&
            typeof m === 'object' &&
            (m.role === 'user' || m.role === 'assistant') &&
            Array.isArray(m.content),
        )
      ) {
        // Sanitize history: Bedrock rejects conversations with unbalanced
        // tool_use/toolResult pairs (can happen when container is killed mid-turn
        // or when history is sliced at a tool boundary).
        let sanitized = history as BedrockMessage[];

        // 1. Trim trailing assistant turn with unmatched toolUse
        if (sanitized.length > 0) {
          const last = sanitized[sanitized.length - 1];
          const hasToolUse =
            last.role === 'assistant' &&
            last.content.some(
              (b: unknown) =>
                typeof b === 'object' && b !== null && 'toolUse' in b,
            );
          if (hasToolUse) {
            sanitized = sanitized.slice(0, -1);
            log('Trimmed dangling tool_use turn from history tail');
          }
        }

        // 2. Trim leading user turn with toolResult (orphaned by history slice)
        while (sanitized.length > 0) {
          const first = sanitized[0];
          const isOrphanedToolResult =
            first.role === 'user' &&
            first.content.some(
              (b: unknown) =>
                typeof b === 'object' && b !== null && 'toolResult' in b,
            );
          if (!isOrphanedToolResult) break;
          sanitized = sanitized.slice(1);
          log('Trimmed orphaned toolResult turn from history head');
        }

        log(`Loaded ${sanitized.length} messages from conversation history`);
        return sanitized;
      }
      log('History file failed schema validation, ignoring');
    } catch { /* no history yet */ }
    return [];
  }

  function saveHistory(messages: BedrockMessage[]): void {
    try {
      // Keep only the last MAX_HISTORY_MESSAGES to avoid token overflow
      const trimmed =
        messages.length > MAX_HISTORY_MESSAGES
          ? messages.slice(messages.length - MAX_HISTORY_MESSAGES)
          : messages;
      const tmpPath = HISTORY_FILE + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(trimmed));
      fs.renameSync(tmpPath, HISTORY_FILE);
    } catch (err) {
      log(`Failed to save history: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Load history from previous session, then append current prompt
  const messages: BedrockMessage[] = loadHistory();

  // Drain pending IPC messages
  const pending = drainIpcInput();
  let currentPrompt = initialPrompt;
  if (pending.length > 0) {
    log(`Draining ${pending.length} pending IPC messages`);
    currentPrompt += '\n' + pending.join('\n');
  }

  // Prepend current UTC time to every user prompt so the model always
  // has fresh time context regardless of whether it reads the system prompt.
  const utcPrefix = `[Current UTC time: ${new Date().toISOString()}]\n`;
  currentPrompt = utcPrefix + currentPrompt;

  // ── Outer loop: one iteration per user turn ──
  while (true) {
    // Append current user message to ongoing history
    messages.push({ role: 'user', content: [{ text: currentPrompt }] });

    let lastResult = '';

    // ── Inner loop: tool calls until end_turn ──
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (checkCloseSentinel()) {
        log('Close sentinel detected, exiting');
        await mcpClient.close().catch(() => {});
        return;
      }

      let response: BedrockConverseResponse;
      try {
        const currentUtc = new Date().toISOString();
        const systemWithTime = systemText
          ? `${systemText}\n\nCurrent UTC time: ${currentUtc}`
          : `Current UTC time: ${currentUtc}`;
        const requestBody: BedrockConverseRequest = {
          messages,
          inferenceConfig: { maxTokens: 8192 },
          toolConfig: { tools: bedrockTools },
          system: [{ text: systemWithTime }],
        };
        response = await bedrockConverse(apiKey, model, requestBody);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`Bedrock API error: ${msg}`);
        await mcpClient.close().catch(() => {});
        if (/Bedrock API (401|403):/.test(msg)) {
          throw new BedrockAuthError(msg);
        }
        writeOutput({ status: 'error', result: null, error: msg });
        return;
      }

      totalTokensIn += response.usage?.inputTokens ?? 0;
      totalTokensOut += response.usage?.outputTokens ?? 0;

      // Add assistant response to history
      messages.push(response.output.message);

      if (response.stopReason === 'tool_use') {
        // Collect all tool use blocks from the response
        const toolUseBlocks = response.output.message.content.filter(
          (b): b is BedrockToolUseBlock => 'toolUse' in b,
        );

        // Execute each tool and collect results
        const toolResults: BedrockToolResultBlock[] = [];

        for (const block of toolUseBlocks) {
          const { toolUseId, name, input } = block.toolUse;
          log(`Tool call: ${name}`);

          // Trace span start
          const spanId = `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          if (containerInput.traceId) {
            writeTraceIpc({
              type: 'trace_span_start',
              spanId,
              traceId: containerInput.traceId,
              parentSpanId: containerInput.containerSpanId,
              spanType: 'tool_call',
              name,
              input: JSON.stringify(input).slice(0, 2000),
              startedAt: new Date().toISOString(),
            });
          }

          let toolOutput: string;
          let toolStatus: 'success' | 'error' = 'success';

          if (name === 'bash_exec') {
            toolOutput = executeBash(String(input['command'] ?? ''));
          } else if (mcpConnected) {
            try {
              const mcpResult = await mcpClient.callTool({ name, arguments: input });
              toolOutput = (mcpResult.content as Array<{ type: string; text?: string }>)
                .filter((c) => c.type === 'text')
                .map((c) => c.text || '')
                .join('\n') || '(empty result)';
            } catch (err) {
              toolOutput = `Error: ${err instanceof Error ? err.message : String(err)}`;
              toolStatus = 'error';
            }
          } else {
            toolOutput = `Tool ${name} unavailable (MCP not connected)`;
            toolStatus = 'error';
          }

          // Trace span end
          if (containerInput.traceId) {
            writeTraceIpc({
              type: 'trace_span_end',
              spanId,
              traceId: containerInput.traceId,
              output: toolOutput.slice(0, 2000),
              endedAt: new Date().toISOString(),
            });
          }

          toolResults.push({
            toolResult: {
              toolUseId,
              content: [{ text: toolOutput }],
              status: toolStatus,
            },
          });
        }

        // All tool results go back in a single user message
        messages.push({ role: 'user', content: toolResults });

      } else {
        // end_turn — extract text from response
        const textBlocks = response.output.message.content.filter(
          (b): b is BedrockTextBlock => 'text' in b,
        );
        lastResult = textBlocks.map((b) => b.text).join('');
        // Strip <thinking>...</thinking> blocks (Nova Lite chain-of-thought)
        lastResult = lastResult.replace(/<thinking>[\s\S]*?<\/thinking>/g, '').trim();
        break;
      }
    }

    // Persist conversation history for next session
    saveHistory(messages);

    // Emit result for this turn
    const turnSessionId = `bedrock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeOutput({
      status: 'success',
      result: lastResult,
      newSessionId: turnSessionId,
      tokensIn: totalTokensIn || undefined,
      tokensOut: totalTokensOut || undefined,
      model,
    });

    log(`Turn complete: ${totalTokensIn} tokens in, ${totalTokensOut} tokens out`);
    // Reset per-turn accumulators so each turn reports its own token usage
    totalTokensIn = 0;
    totalTokensOut = 0;

    log('Waiting for next IPC message...');

    const nextMessage = await waitForIpcMessage();
    if (nextMessage === null) {
      log('Close sentinel received, session done');
      break;
    }

    log(`Got follow-up message (${nextMessage.length} chars)`);
    currentPrompt = `[Current UTC time: ${new Date().toISOString()}]\n` + nextMessage;
  }

  try { await mcpClient.close(); } catch { /* ignore */ }
  log('Bedrock loop finished');
}
