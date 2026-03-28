/**
 * Groq Agent Loop
 *
 * Uses Groq's OpenAI-compatible API for inference.
 * Default model: llama-3.3-70b-versatile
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
import type { ContainerInput } from './index.js';
import { writeOutput, log } from './index.js';

const IPC_INPUT_DIR = '/workspace/ipc/input';
const IPC_INPUT_CLOSE_SENTINEL = path.join(IPC_INPUT_DIR, '_close');
const IPC_POLL_MS = 500;
const DEFAULT_MODEL = 'llama-3.3-70b-versatile';
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const MAX_TOOL_ROUNDS = 60;
const IPC_WAIT_TIMEOUT_MS = 30 * 60 * 1000;

// ─── Model Aliases ────────────────────────────────────────────────────────────
const MODEL_ALIASES: Record<string, string> = {
  'llama':        'llama-3.3-70b-versatile',
  'llama-70b':    'llama-3.3-70b-versatile',
  'llama-8b':     'llama3-8b-8192',
  'deepseek':     'deepseek-r1-distill-llama-70b',
  'deepseek-r1':  'deepseek-r1-distill-llama-70b',
  'qwen':         'qwen-qwq-32b',
  'qwen-32b':     'qwen-qwq-32b',
  'gemma':        'gemma2-9b-it',
  'mistral':      'mixtral-8x7b-32768',
};

function resolveModel(modelEnv: string): string {
  return MODEL_ALIASES[modelEnv.toLowerCase()] ?? modelEnv;
}

// ─── OpenAI-compatible Types ──────────────────────────────────────────────────

interface OAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OAIToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface OAIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

interface OAIResponse {
  choices: Array<{
    message: OAIMessage;
    finish_reason: 'stop' | 'tool_calls' | 'length' | 'content_filter';
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  model: string;
}

// ─── Groq API Call ────────────────────────────────────────────────────────────

const RETRYABLE_STATUS = [429, 500, 502, 503];
const MAX_RETRIES = 3;

async function groqChat(
  apiKey: string,
  model: string,
  messages: OAIMessage[],
  tools: OAITool[],
): Promise<OAIResponse> {
  const url = `${GROQ_BASE_URL}/chat/completions`;

  let lastError: Error = new Error('unreachable');

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const body: Record<string, unknown> = {
      model,
      messages,
      max_tokens: 8192,
    };
    if (tools.length > 0) {
      body['tools'] = tools;
      body['tool_choice'] = 'auto';
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (response.ok) {
      return response.json() as Promise<OAIResponse>;
    }

    const errorText = await response.text().catch(() => response.statusText);
    lastError = new Error(`Groq API ${response.status}: ${errorText}`);

    if (attempt < MAX_RETRIES && RETRYABLE_STATUS.includes(response.status)) {
      const delay = Math.min(1000 * 2 ** attempt, 10000);
      log(`Groq API ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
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
    delete safeEnv['GROQ_API_KEY'];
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

function waitForIpcMessage(): Promise<string | null> {
  return new Promise((resolve) => {
    const deadline = Date.now() + IPC_WAIT_TIMEOUT_MS;
    const poll = () => {
      if (checkCloseSentinel()) { resolve(null); return; }
      const msgs = drainIpcInput();
      if (msgs.length > 0) { resolve(msgs.join('\n')); return; }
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

// ─── Conversation History ─────────────────────────────────────────────────────

const HISTORY_FILE = '/workspace/group/conversation-history-groq.json';
const MAX_HISTORY_MESSAGES = 40;

function loadHistory(): OAIMessage[] {
  try {
    const raw = fs.readFileSync(HISTORY_FILE, 'utf-8');
    if (raw.length > 2 * 1024 * 1024) {
      log('History file too large (> 2 MB), ignoring');
      return [];
    }
    const history = JSON.parse(raw) as unknown;
    if (Array.isArray(history)) {
      log(`Loaded ${history.length} messages from Groq conversation history`);
      return history as OAIMessage[];
    }
  } catch { /* no history yet */ }
  return [];
}

function saveHistory(messages: OAIMessage[]): void {
  try {
    const trimmed = messages.length > MAX_HISTORY_MESSAGES
      ? messages.slice(messages.length - MAX_HISTORY_MESSAGES)
      : messages;
    const tmpPath = HISTORY_FILE + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(trimmed));
    fs.renameSync(tmpPath, HISTORY_FILE);
  } catch (err) {
    log(`Failed to save Groq history: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── Main Export ──────────────────────────────────────────────────────────────

export async function runGroqLoop(
  initialPrompt: string,
  containerInput: ContainerInput,
  env: Record<string, string | undefined>,
  mcpServerPath: string,
): Promise<void> {
  const apiKey = env['GROQ_API_KEY'];
  if (!apiKey) {
    writeOutput({ status: 'error', result: null, error: 'GROQ_API_KEY not set in container secrets' });
    return;
  }

  const model = resolveModel(env['GROQ_MODEL'] ?? DEFAULT_MODEL);
  log(`Starting Groq loop — model: ${model}`);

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

  const mcpClient = new McpClient({ name: 'nanoclaw-groq', version: '1.0.0' }, {});
  let mcpConnected = false;

  try {
    await mcpClient.connect(transport);
    mcpConnected = true;
    log('MCP client connected');
  } catch (err) {
    log(`MCP connect failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── Discover MCP tools → OAI Tools ──
  const oaiTools: OAITool[] = [
    {
      type: 'function',
      function: {
        name: 'bash_exec',
        description: 'Execute a bash command in the container. Use for reading files, writing files, running scripts, or any shell operation.',
        parameters: {
          type: 'object',
          properties: { command: { type: 'string', description: 'The bash command to execute' } },
          required: ['command'],
        },
      },
    },
  ];

  if (mcpConnected) {
    try {
      const result = await mcpClient.listTools();
      for (const t of result.tools) {
        oaiTools.push({
          type: 'function',
          function: {
            name: t.name,
            description: t.description ?? t.name,
            parameters: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
          },
        });
      }
      log(`Discovered ${result.tools.length} MCP tools`);
    } catch (err) {
      log(`Failed to list MCP tools: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // ── System prompt ──
  const systemText = buildSystemPrompt(initialPrompt);
  const currentUtc = new Date().toISOString();
  const fullSystem = systemText
    ? `${systemText}\n\nCurrent UTC time: ${currentUtc}`
    : `Current UTC time: ${currentUtc}`;

  // ── Load history ──
  const history: OAIMessage[] = loadHistory();

  // ── Drain pending IPC ──
  const pending = drainIpcInput();
  let currentPrompt = initialPrompt;
  if (pending.length > 0) {
    log(`Draining ${pending.length} pending IPC messages`);
    currentPrompt += '\n' + pending.join('\n');
  }
  currentPrompt = `[Current UTC time: ${new Date().toISOString()}]\n` + currentPrompt;

  let totalTokensIn = 0;
  let totalTokensOut = 0;

  // ── Outer loop: one iteration per user turn ──
  while (true) {
    history.push({ role: 'user', content: currentPrompt });

    // Build messages array: system + history
    const messages: OAIMessage[] = [
      { role: 'system', content: fullSystem },
      ...history,
    ];

    let lastResult = '';

    // ── Inner loop: tool calls until stop ──
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (checkCloseSentinel()) {
        log('Close sentinel detected, exiting');
        await mcpClient.close().catch(() => {});
        return;
      }

      let response: OAIResponse;
      try {
        response = await groqChat(apiKey, model, messages, oaiTools);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log(`Groq API error: ${msg}`);
        await mcpClient.close().catch(() => {});
        writeOutput({ status: 'error', result: null, error: msg });
        return;
      }

      totalTokensIn += response.usage?.prompt_tokens ?? 0;
      totalTokensOut += response.usage?.completion_tokens ?? 0;

      const assistantMsg = response.choices[0].message;
      messages.push(assistantMsg);
      history.push(assistantMsg);

      const finishReason = response.choices[0].finish_reason;

      if (finishReason === 'tool_calls' && assistantMsg.tool_calls?.length) {
        const toolResults: OAIMessage[] = [];

        for (const toolCall of assistantMsg.tool_calls) {
          const name = toolCall.function.name;
          let input: Record<string, unknown> = {};
          try {
            input = JSON.parse(toolCall.function.arguments) as Record<string, unknown>;
          } catch { /* ignore parse errors */ }

          log(`Tool call: ${name}`);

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
            }
          } else {
            toolOutput = `Tool ${name} unavailable (MCP not connected)`;
          }

          if (containerInput.traceId) {
            writeTraceIpc({
              type: 'trace_span_end',
              spanId,
              traceId: containerInput.traceId,
              output: toolOutput.slice(0, 2000),
              endedAt: new Date().toISOString(),
            });
          }

          const toolResultMsg: OAIMessage = {
            role: 'tool',
            tool_call_id: toolCall.id,
            content: toolOutput,
          };
          toolResults.push(toolResultMsg);
        }

        for (const r of toolResults) {
          messages.push(r);
          history.push(r);
        }

      } else {
        // stop — extract final text
        lastResult = assistantMsg.content ?? '';
        break;
      }
    }

    saveHistory(history);

    const turnSessionId = `groq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    writeOutput({
      status: 'success',
      result: lastResult,
      newSessionId: turnSessionId,
      tokensIn: totalTokensIn || undefined,
      tokensOut: totalTokensOut || undefined,
      model,
    });

    log(`Turn complete: ${totalTokensIn} tokens in, ${totalTokensOut} tokens out`);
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
  log('Groq loop finished');
}
