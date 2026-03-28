/**
 * NanoClaw Agent Runner
 * Runs inside a container, receives config via stdin, outputs result to stdout
 *
 * Input protocol:
 *   Stdin: Full ContainerInput JSON (read until EOF, like before)
 *   IPC:   Follow-up messages written as JSON files to /workspace/ipc/input/
 *          Files: {type:"message", text:"..."}.json — polled and consumed
 *          Sentinel: /workspace/ipc/input/_close — signals session end
 *
 * Stdout protocol:
 *   Each result is wrapped in OUTPUT_START_MARKER / OUTPUT_END_MARKER pairs.
 *   Multiple results may be emitted (one per agent teams result).
 *   Final marker after loop ends signals completion.
 */

import fs from 'fs';
import path from 'path';
import { runBedrockLoop, BedrockAuthError } from './bedrock-loop.js';
import { runGroqLoop } from './groq-loop.js';
import {
  query,
  HookCallback,
  PreCompactHookInput,
  PreToolUseHookInput,
  PostToolUseHookInput,
  PostToolUseFailureHookInput,
} from '@anthropic-ai/claude-agent-sdk';
import { fileURLToPath } from 'url';

export interface ContainerInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  secrets?: Record<string, string>;
  traceId?: string;
  containerSpanId?: string;
}

export interface ContainerOutput {
  status: 'success' | 'error';
  result: string | null;
  newSessionId?: string;
  error?: string;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
}

interface SessionEntry {
  sessionId: string;
  fullPath: string;
  summary: string;
  firstPrompt: string;
}

interface SessionsIndex {
  entries: SessionEntry[];
}

interface SDKUserMessage {
  type: 'user';
  message: { role: 'user'; content: string };
  parent_tool_use_id: null;
  session_id: string;
}

// ─── Trace Observability ───

let currentTraceId: string | undefined;
let currentContainerSpanId: string | undefined;

function generateSpanId(): string {
  return `sp-${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 6)}`;
}

function writeTraceIpc(data: object): void {
  const dir = '/workspace/ipc/traces';
  try {
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
    const tempPath = path.join(dir, `${filename}.tmp`);
    fs.writeFileSync(tempPath, JSON.stringify(data));
    fs.renameSync(tempPath, path.join(dir, filename));
  } catch {
    /* best-effort — trace failure never blocks agent */
  }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((c: { type?: string }) => c?.type === 'text')
      .map((c: { text?: string }) => c?.text || '')
      .join('');
  }
  return '';
}

const IPC_INPUT_DIR = '/workspace/ipc/input';
const IPC_INPUT_CLOSE_SENTINEL = path.join(IPC_INPUT_DIR, '_close');
const IPC_POLL_MS = 500;

/**
 * Push-based async iterable for streaming user messages to the SDK.
 * Keeps the iterable alive until end() is called, preventing isSingleUserTurn.
 */
class MessageStream {
  private queue: SDKUserMessage[] = [];
  private waiting: (() => void) | null = null;
  private done = false;

  push(text: string): void {
    this.queue.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: '',
    });
    this.waiting?.();
  }

  end(): void {
    this.done = true;
    this.waiting?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (this.queue.length > 0) {
        yield this.queue.shift()!;
      }
      if (this.done) return;
      await new Promise<void>((r) => {
        this.waiting = r;
      });
      this.waiting = null;
    }
  }
}

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

const OUTPUT_START_MARKER = '---NANOCLAW_OUTPUT_START---';
const OUTPUT_END_MARKER = '---NANOCLAW_OUTPUT_END---';

export function writeOutput(output: ContainerOutput): void {
  console.log(OUTPUT_START_MARKER);
  console.log(JSON.stringify(output));
  console.log(OUTPUT_END_MARKER);

  // Also write to IPC output dir so the gateway can pick it up
  // even if it restarts and loses the stdout pipe.
  const outputDir = '/workspace/ipc/output';
  try {
    fs.mkdirSync(outputDir, { recursive: true });
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
    const tempPath = path.join(outputDir, `${filename}.tmp`);
    fs.writeFileSync(tempPath, JSON.stringify(output));
    fs.renameSync(tempPath, path.join(outputDir, filename));
  } catch {
    /* best-effort — stdout is primary */
  }
}

export function log(message: string): void {
  console.error(`[agent-runner] ${message}`);
}

function getSessionSummary(
  sessionId: string,
  transcriptPath: string,
): string | null {
  const projectDir = path.dirname(transcriptPath);
  const indexPath = path.join(projectDir, 'sessions-index.json');

  if (!fs.existsSync(indexPath)) {
    log(`Sessions index not found at ${indexPath}`);
    return null;
  }

  try {
    const index: SessionsIndex = JSON.parse(
      fs.readFileSync(indexPath, 'utf-8'),
    );
    const entry = index.entries.find((e) => e.sessionId === sessionId);
    if (entry?.summary) {
      return entry.summary;
    }
  } catch (err) {
    log(
      `Failed to read sessions index: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return null;
}

/**
 * Archive the full transcript to conversations/ before compaction.
 */
function createPreCompactHook(assistantName?: string): HookCallback {
  return async (input, _toolUseId, _context) => {
    const preCompact = input as PreCompactHookInput;
    const transcriptPath = preCompact.transcript_path;
    const sessionId = preCompact.session_id;

    if (!transcriptPath || !fs.existsSync(transcriptPath)) {
      log('No transcript found for archiving');
      return {};
    }

    try {
      const content = fs.readFileSync(transcriptPath, 'utf-8');
      const messages = parseTranscript(content);

      if (messages.length === 0) {
        log('No messages to archive');
        return {};
      }

      if (!sessionId) {
        log('No sessionId found for transcript, skipping summary lookup');
        return {};
      }

      const summary = getSessionSummary(sessionId, transcriptPath);
      const name = summary ? sanitizeFilename(summary) : generateFallbackName();

      const conversationsDir = '/workspace/group/conversations';
      fs.mkdirSync(conversationsDir, { recursive: true });

      const date = new Date().toISOString().split('T')[0];
      const filename = `${date}-${name}.md`;
      const filePath = path.join(conversationsDir, filename);

      const markdown = formatTranscriptMarkdown(
        messages,
        summary,
        assistantName,
      );
      fs.writeFileSync(filePath, markdown);

      log(`Archived conversation to ${filePath}`);
    } catch (err) {
      log(
        `Failed to archive transcript: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {};
  };
}

// Secrets to strip from Bash tool subprocess environments.
// These are needed by claude-code for API auth but should never
// be visible to commands Kit runs.
const SECRET_ENV_VARS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'AWS_BEDROCK_API_KEY', 'GROQ_API_KEY'];

function createSanitizeBashHook(): HookCallback {
  return async (input, _toolUseId, _context) => {
    const preInput = input as PreToolUseHookInput;
    const command = (preInput.tool_input as { command?: string })?.command;
    if (!command) return {};

    const unsetPrefix = `unset ${SECRET_ENV_VARS.join(' ')} 2>/dev/null; `;
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: {
          ...(preInput.tool_input as Record<string, unknown>),
          command: unsetPrefix + command,
        },
      },
    };
  };
}

// ─── Trace Hooks (Plan A) ───

function createTracePreToolUseHook(): HookCallback {
  return async (input, toolUseId) => {
    if (!currentTraceId || !toolUseId) return {};
    const preInput = input as PreToolUseHookInput;
    const spanId = generateSpanId();
    activeToolSpans.set(toolUseId, spanId);
    writeTraceIpc({
      type: 'trace_span_start',
      spanId,
      traceId: currentTraceId,
      parentSpanId: currentContainerSpanId,
      spanType: 'tool_call',
      name: preInput.tool_name,
      input: JSON.stringify(preInput.tool_input).slice(0, 2000),
      startedAt: new Date().toISOString(),
    });
    return {};
  };
}

function createTracePostToolUseHook(): HookCallback {
  return async (input, toolUseId) => {
    if (!toolUseId) return {};
    const spanId = activeToolSpans.get(toolUseId);
    activeToolSpans.delete(toolUseId);
    if (!spanId) return {};
    const postInput = input as PostToolUseHookInput;
    writeTraceIpc({
      type: 'trace_span_end',
      spanId,
      status: 'success',
      output: JSON.stringify(postInput.tool_response).slice(0, 2000),
      endedAt: new Date().toISOString(),
    });
    return {};
  };
}

function createTracePostToolUseFailureHook(): HookCallback {
  return async (input, toolUseId) => {
    if (!toolUseId) return {};
    const spanId = activeToolSpans.get(toolUseId);
    activeToolSpans.delete(toolUseId);
    if (!spanId) return {};
    const failInput = input as PostToolUseFailureHookInput;
    writeTraceIpc({
      type: 'trace_span_end',
      spanId,
      status: 'error',
      error: failInput.error?.slice(0, 2000),
      endedAt: new Date().toISOString(),
    });
    return {};
  };
}

// toolUseId → spanId mapping for linking Pre/Post hooks
const activeToolSpans = new Map<string, string>();

function sanitizeFilename(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

function generateFallbackName(): string {
  const time = new Date();
  return `conversation-${time.getHours().toString().padStart(2, '0')}${time.getMinutes().toString().padStart(2, '0')}`;
}

interface ParsedMessage {
  role: 'user' | 'assistant';
  content: string;
}

function parseTranscript(content: string): ParsedMessage[] {
  const messages: ParsedMessage[] = [];

  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'user' && entry.message?.content) {
        const text =
          typeof entry.message.content === 'string'
            ? entry.message.content
            : entry.message.content
                .map((c: { text?: string }) => c.text || '')
                .join('');
        if (text) messages.push({ role: 'user', content: text });
      } else if (entry.type === 'assistant' && entry.message?.content) {
        const textParts = entry.message.content
          .filter((c: { type: string }) => c.type === 'text')
          .map((c: { text: string }) => c.text);
        const text = textParts.join('');
        if (text) messages.push({ role: 'assistant', content: text });
      }
    } catch {}
  }

  return messages;
}

function formatTranscriptMarkdown(
  messages: ParsedMessage[],
  title?: string | null,
  assistantName?: string,
): string {
  const now = new Date();
  const formatDateTime = (d: Date) =>
    d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

  const lines: string[] = [];
  lines.push(`# ${title || 'Conversation'}`);
  lines.push('');
  lines.push(`Archived: ${formatDateTime(now)}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of messages) {
    const sender = msg.role === 'user' ? 'User' : assistantName || 'Assistant';
    const content =
      msg.content.length > 2000
        ? msg.content.slice(0, 2000) + '...'
        : msg.content;
    lines.push(`**${sender}**: ${content}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Check for _close sentinel.
 */
function shouldClose(): boolean {
  if (fs.existsSync(IPC_INPUT_CLOSE_SENTINEL)) {
    try {
      fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
    } catch {
      /* ignore */
    }
    return true;
  }
  return false;
}

/**
 * Drain all pending IPC input messages.
 * Returns messages found, or empty array.
 */
function drainIpcInput(): string[] {
  try {
    fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });
    const files = fs
      .readdirSync(IPC_INPUT_DIR)
      .filter((f) => f.endsWith('.json'))
      .sort();

    const messages: string[] = [];
    for (const file of files) {
      const filePath = path.join(IPC_INPUT_DIR, file);
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        fs.unlinkSync(filePath);
        if (data.type === 'message' && data.text) {
          // Extract trace context from IPC messages
          if (data.traceId) {
            currentTraceId = data.traceId;
            currentContainerSpanId = data.containerSpanId;
          }
          messages.push(data.text);
        }
      } catch (err) {
        const errno = err as NodeJS.ErrnoException;
        const isEnoent = err instanceof Error && errno.code === 'ENOENT';
        const isJsonSyntaxError =
          err instanceof SyntaxError ||
          (err instanceof Error &&
            (err.message.includes('Unexpected end of JSON input') ||
              err.message.includes('Unexpected token')));
        log(
          `Failed to process input file ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
        if (!isEnoent && !isJsonSyntaxError) {
          // Non-ENOENT, non-parse error (e.g. permissions) — delete to unblock
          try {
            fs.unlinkSync(filePath);
          } catch {
            /* ignore */
          }
        }
        // ENOENT: VirtioFS hasn't synced the file yet — leave it, next poll will retry
        // SyntaxError: file may be temporarily empty/partial on VirtioFS — leave it, next poll will retry
      }
    }
    return messages;
  } catch (err) {
    log(`IPC drain error: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

/**
 * Wait for a new IPC message or _close sentinel.
 * Returns the messages as a single string, or null if _close.
 */
function waitForIpcMessage(): Promise<string | null> {
  return new Promise((resolve) => {
    const poll = () => {
      if (shouldClose()) {
        resolve(null);
        return;
      }
      const messages = drainIpcInput();
      if (messages.length > 0) {
        resolve(messages.join('\n'));
        return;
      }
      setTimeout(poll, IPC_POLL_MS);
    };
    poll();
  });
}

/**
 * Run a single query and stream results via writeOutput.
 * Uses MessageStream (AsyncIterable) to keep isSingleUserTurn=false,
 * allowing agent teams subagents to run to completion.
 * Also pipes IPC messages into the stream during the query.
 */
async function runQuery(
  prompt: string,
  sessionId: string | undefined,
  mcpServerPath: string,
  containerInput: ContainerInput,
  sdkEnv: Record<string, string | undefined>,
  resumeAt?: string,
): Promise<{
  newSessionId?: string;
  lastAssistantUuid?: string;
  closedDuringQuery: boolean;
}> {
  const stream = new MessageStream();
  stream.push(prompt);

  // Poll IPC for follow-up messages and _close sentinel during the query
  let ipcPolling = true;
  let closedDuringQuery = false;
  let pendingPollTimeout: NodeJS.Timeout | null = null;
  const pollIpcDuringQuery = () => {
    if (!ipcPolling) return;
    if (shouldClose()) {
      log('Close sentinel detected during query, ending stream');
      closedDuringQuery = true;
      // Drain any remaining messages before ending
      const finalMessages = drainIpcInput();
      for (const text of finalMessages) {
        log(`Piping final IPC message into active query (${text.length} chars)`);
        stream.push(text);
      }
      ipcPolling = false;
      stream.end();
      return;
    }
    const messages = drainIpcInput();
    for (const text of messages) {
      log(`Piping IPC message into active query (${text.length} chars)`);
      stream.push(text);
    }
    if (ipcPolling) {
      pendingPollTimeout = setTimeout(pollIpcDuringQuery, IPC_POLL_MS);
    }
  };
  pendingPollTimeout = setTimeout(pollIpcDuringQuery, IPC_POLL_MS);

  let newSessionId: string | undefined;
  let lastAssistantUuid: string | undefined;
  let messageCount = 0;
  let resultCount = 0;

  // Load global CLAUDE.md as additional system context (shared across all groups)
  const globalClaudeMdPath = '/workspace/global/CLAUDE.md';
  let globalClaudeMd: string | undefined;
  if (!containerInput.isMain && fs.existsSync(globalClaudeMdPath)) {
    globalClaudeMd = fs.readFileSync(globalClaudeMdPath, 'utf-8');
  }

  // Discover additional directories mounted at /workspace/extra/*
  // These are passed to the SDK so their CLAUDE.md files are loaded automatically
  const extraDirs: string[] = [];
  const extraBase = '/workspace/extra';
  if (fs.existsSync(extraBase)) {
    for (const entry of fs.readdirSync(extraBase)) {
      const fullPath = path.join(extraBase, entry);
      if (fs.statSync(fullPath).isDirectory()) {
        extraDirs.push(fullPath);
      }
    }
  }
  if (extraDirs.length > 0) {
    log(`Additional directories: ${extraDirs.join(', ')}`);
  }

  for await (const message of query({
    prompt: stream,
    options: {
      cwd: '/workspace/group',
      additionalDirectories: extraDirs.length > 0 ? extraDirs : undefined,
      resume: sessionId,
      resumeSessionAt: resumeAt,
      systemPrompt: globalClaudeMd
        ? {
            type: 'preset' as const,
            preset: 'claude_code' as const,
            append: globalClaudeMd,
          }
        : undefined,
      allowedTools: [
        'Bash',
        'Read',
        'Write',
        'Edit',
        'Glob',
        'Grep',
        'WebSearch',
        'WebFetch',
        'Task',
        'TaskOutput',
        'TaskStop',
        'TeamCreate',
        'TeamDelete',
        'SendMessage',
        'TodoWrite',
        'ToolSearch',
        'Skill',
        'NotebookEdit',
        'mcp__nanoclaw__*',
        'mcp__gmail__*',
      ],
      disallowedTools: [
        // Block session-bound Claude Code cron tools — agents must use the
        // persistent mcp__nanoclaw__schedule_task tool instead.
        'CronCreate',
        'CronList',
        'CronDelete',
      ],
      env: sdkEnv,
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      settingSources: ['project', 'user'],
      mcpServers: {
        nanoclaw: {
          command: 'node',
          args: [mcpServerPath],
          env: {
            NANOCLAW_CHAT_JID: containerInput.chatJid,
            NANOCLAW_GROUP_FOLDER: containerInput.groupFolder,
            NANOCLAW_IS_MAIN: containerInput.isMain ? '1' : '0',
          },
        },
        gmail: {
          command: 'npx',
          args: ['-y', '@gongrzhe/server-gmail-autoauth-mcp'],
        },
      },
      hooks: {
        PreCompact: [
          { hooks: [createPreCompactHook(containerInput.assistantName)] },
        ],
        PreToolUse: [
          { matcher: 'Bash', hooks: [createSanitizeBashHook()] },
          { hooks: [createTracePreToolUseHook()] },
        ],
        PostToolUse: [
          { hooks: [createTracePostToolUseHook()] },
        ],
        PostToolUseFailure: [
          { hooks: [createTracePostToolUseFailureHook()] },
        ],
      },
    },
  })) {
    messageCount++;
    const msgType =
      message.type === 'system'
        ? `system/${(message as { subtype?: string }).subtype}`
        : message.type;
    log(`[msg #${messageCount}] type=${msgType}`);

    if (message.type === 'assistant' && 'uuid' in message) {
      lastAssistantUuid = (message as { uuid: string }).uuid;

      // Capture assistant messages as trace events
      const assistantMsg = message as { message?: { content?: unknown; model?: string; usage?: { input_tokens?: number; output_tokens?: number } } };
      if (currentTraceId && assistantMsg.message?.content) {
        const textContent = extractTextContent(assistantMsg.message.content);
        if (textContent) {
          writeTraceIpc({
            type: 'trace_event',
            traceId: currentTraceId,
            spanId: currentContainerSpanId,
            eventType: 'assistant_message',
            level: 'info',
            message: textContent.slice(0, 5000),
            data: JSON.stringify({
              model: assistantMsg.message.model,
              tokens_in: assistantMsg.message.usage?.input_tokens,
              tokens_out: assistantMsg.message.usage?.output_tokens,
            }),
          });
        }
      }
    }

    if (message.type === 'system' && message.subtype === 'init') {
      newSessionId = message.session_id;
      log(`Session initialized: ${newSessionId}`);
    }

    if (
      message.type === 'system' &&
      (message as { subtype?: string }).subtype === 'task_notification'
    ) {
      const tn = message as {
        task_id: string;
        status: string;
        summary: string;
      };
      log(
        `Task notification: task=${tn.task_id} status=${tn.status} summary=${tn.summary}`,
      );
    }

    if (message.type === 'result') {
      resultCount++;
      const textResult =
        'result' in message ? (message as { result?: string }).result : null;
      log(
        `Result #${resultCount}: subtype=${message.subtype}${textResult ? ` text=${textResult.slice(0, 200)}` : ''}`,
      );

      writeOutput({
        status: 'success',
        result: textResult || null,
        newSessionId,
      });
      // Stop polling and drain any remaining messages before ending stream
      // This ensures no messages are lost between stopping polling and stream end
      ipcPolling = false;
      if (pendingPollTimeout) {
        clearTimeout(pendingPollTimeout);
        pendingPollTimeout = null;
      }
      // Final drain to catch any messages that arrived between last poll and now
      const finalMessages = drainIpcInput();
      for (const text of finalMessages) {
        log(`Piping final IPC message before stream end (${text.length} chars)`);
        stream.push(text);
      }
      stream.end();
    }
  }

  // Clean up polling
  ipcPolling = false;
  if (pendingPollTimeout) {
    clearTimeout(pendingPollTimeout);
    pendingPollTimeout = null;
  }
  log(
    `Query done. Messages: ${messageCount}, results: ${resultCount}, lastAssistantUuid: ${lastAssistantUuid || 'none'}, closedDuringQuery: ${closedDuringQuery}`,
  );
  return { newSessionId, lastAssistantUuid, closedDuringQuery };
}

async function main(): Promise<void> {
  let containerInput: ContainerInput;

  try {
    const stdinData = await readStdin();
    containerInput = JSON.parse(stdinData);
    // Delete the temp file the entrypoint wrote — it contains secrets
    try {
      fs.unlinkSync('/tmp/input.json');
    } catch {
      /* may not exist */
    }
    log(`Received input for group: ${containerInput.groupFolder}`);
  } catch (err) {
    writeOutput({
      status: 'error',
      result: null,
      error: `Failed to parse input: ${err instanceof Error ? err.message : String(err)}`,
    });
    process.exit(1);
  }

  // Build SDK env: merge secrets into process.env for the SDK only.
  // Secrets never touch process.env itself, so Bash subprocesses can't see them.
  const sdkEnv: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(containerInput.secrets || {})) {
    sdkEnv[key] = value;
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const mcpServerPath = path.join(__dirname, 'ipc-mcp-stdio.js');

  // Initialize trace context from container input
  currentTraceId = containerInput.traceId;
  currentContainerSpanId = containerInput.containerSpanId;

  let sessionId = containerInput.sessionId;
  fs.mkdirSync(IPC_INPUT_DIR, { recursive: true });

  // Clean up stale _close sentinel from previous container runs
  try {
    fs.unlinkSync(IPC_INPUT_CLOSE_SENTINEL);
  } catch {
    /* ignore */
  }

  // Build initial prompt (drain any pending IPC messages too)
  let prompt = containerInput.prompt;
  if (containerInput.isScheduledTask) {
    prompt = `[SCHEDULED TASK — EXECUTE NOW]\nYou are running as a scheduled background task. The scheduling is already handled — do NOT suggest scheduling tools, Make.com, cron, or any external automation. Your ONLY job is to execute the task below using your available tools, then report the result.\n\nIf you have nothing meaningful to report, wrap your entire response in <internal>...</internal> tags so it is NOT sent to the user. Only send a visible message if there is actionable information worth reporting.\n\nTASK TO EXECUTE:\n${prompt}`;
  }
  const pending = drainIpcInput();
  if (pending.length > 0) {
    log(`Draining ${pending.length} pending IPC messages into initial prompt`);
    prompt += '\n' + pending.join('\n');
  }

  // Route to Groq if USE_GROQ=true
  const useGroqFlag = sdkEnv['USE_GROQ'] === 'true';
  if (useGroqFlag && sdkEnv['GROQ_API_KEY']) {
    log('USE_GROQ=true — routing to Groq');
    await runGroqLoop(prompt, containerInput, sdkEnv, mcpServerPath);
    return;
  } else if (useGroqFlag && !sdkEnv['GROQ_API_KEY']) {
    log('USE_GROQ=true but GROQ_API_KEY is not set — falling back to Bedrock/Claude');
  }

  // Route to Bedrock or Claude SDK based on feature flag + credentials
  const useBedrockFlag = sdkEnv['USE_BEDROCK'] === 'true';
  if (useBedrockFlag && sdkEnv['AWS_BEDROCK_API_KEY']) {
    log('USE_BEDROCK=true — routing to Bedrock');
    try {
      await runBedrockLoop(prompt, containerInput, sdkEnv, mcpServerPath);
      return;
    } catch (err) {
      if (err instanceof BedrockAuthError) {
        log('Bedrock auth failed (401/403), falling back to Claude SDK...');
        // fall through to Claude loop below
      } else {
        throw err;
      }
    }
  } else if (useBedrockFlag && !sdkEnv['AWS_BEDROCK_API_KEY']) {
    log('USE_BEDROCK=true but AWS_BEDROCK_API_KEY is not set — falling back to Claude SDK');
  }

  if (!sdkEnv['CLAUDE_CODE_OAUTH_TOKEN'] && !sdkEnv['ANTHROPIC_API_KEY']) {
    writeOutput({
      status: 'error',
      result: null,
      error:
        'No AI provider configured. Set USE_BEDROCK=true with AWS_BEDROCK_API_KEY, or set CLAUDE_CODE_OAUTH_TOKEN.',
    });
    process.exit(1);
  }

  // Query loop: run query → wait for IPC message → run new query → repeat
  let resumeAt: string | undefined;
  try {
    while (true) {
      // Refresh OAuth token from file if gateway has written a newer one
      const tokenFile = '/workspace/ipc/.oauth-token';
      try {
        if (fs.existsSync(tokenFile)) {
          const freshToken = fs.readFileSync(tokenFile, 'utf-8').trim();
          if (freshToken) sdkEnv['CLAUDE_CODE_OAUTH_TOKEN'] = freshToken;
        }
      } catch { /* ignore */ }

      log(
        `Starting query (session: ${sessionId || 'new'}, resumeAt: ${resumeAt || 'latest'})...`,
      );

      const queryResult = await runQuery(
        prompt,
        sessionId,
        mcpServerPath,
        containerInput,
        sdkEnv,
        resumeAt,
      );
      if (queryResult.newSessionId) {
        sessionId = queryResult.newSessionId;
      }
      if (queryResult.lastAssistantUuid) {
        resumeAt = queryResult.lastAssistantUuid;
      }

      // If _close was consumed during the query, exit immediately.
      // Don't emit a session-update marker (it would reset the host's
      // idle timer and cause a 30-min delay before the next _close).
      if (queryResult.closedDuringQuery) {
        log('Close sentinel consumed during query, exiting');
        break;
      }

      // Emit session update so host can track it
      writeOutput({ status: 'success', result: null, newSessionId: sessionId });

      log('Query ended, waiting for next IPC message...');

      // Wait for the next message or _close sentinel
      const nextMessage = await waitForIpcMessage();
      if (nextMessage === null) {
        log('Close sentinel received, exiting');
        break;
      }

      log(`Got new message (${nextMessage.length} chars), starting new query`);
      prompt = nextMessage;
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    log(`Agent error: ${errorMessage}`);
    writeOutput({
      status: 'error',
      result: null,
      newSessionId: sessionId,
      error: errorMessage,
    });
    process.exit(1);
  }
}

main();
