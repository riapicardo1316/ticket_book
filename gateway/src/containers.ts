import { ChildProcess, execSync, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { NANOCLAW_IMAGE, CONTAINER_MEMORY_LIMIT, ENABLE_COST_TRACKING } from './config.js';
import { updateUser, getUserById } from './db.js';
import { createTrace, endTrace, startSpan, endSpan, addTraceEvent } from './trace.js';
import { scaffoldMemoryFiles, renderReturningUserClaudeMd } from './memory/claude-md-templates.js';
import { recordUsage } from './cost-tracker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const GATEWAY_DIR = path.join(__dirname, '..');
export const DATA_DIR = path.join(GATEWAY_DIR, 'data');

export const OUTPUT_START_MARKER = '---NANOCLAW_OUTPUT_START---';
export const OUTPUT_END_MARKER = '---NANOCLAW_OUTPUT_END---';

const SESSION_FILE = 'last_session.json';

/**
 * Maximum user turns before a session is rotated (not resumed).
 * Each user message = 1 turn. At 30 turns the context is already
 * substantial; the memory system (CLAUDE.md injection) provides
 * continuity so dropping the sessionId is safe.
 */
const MAX_SESSION_TURNS = 30;

export function getLastSessionId(userId: string): string | undefined {
  const sessionFile = path.join(DATA_DIR, 'users', userId, SESSION_FILE);
  try {
    if (fs.existsSync(sessionFile)) {
      const data = JSON.parse(fs.readFileSync(sessionFile, 'utf-8'));
      return data.sessionId;
    }
  } catch {
    /* ignore */
  }
  return undefined;
}

/**
 * Count how many user turns are in the most recent session JSONL.
 * Used to decide whether to resume the session or rotate it.
 */
function countSessionTurns(userId: string): number {
  const sessionsDir = path.join(
    DATA_DIR, 'users', userId, '.claude', 'projects', '-workspace-group',
  );
  try {
    if (!fs.existsSync(sessionsDir)) return 0;
    const files = fs.readdirSync(sessionsDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
      .reverse();
    if (files.length === 0) return 0;

    const content = fs.readFileSync(
      path.join(sessionsDir, files[0]), 'utf-8',
    );
    // Count lines where the entry type is "user" — each = one user turn
    let count = 0;
    for (const line of content.split('\n')) {
      if (line.includes('"type":"user"') || line.includes('"type": "user"')) {
        count++;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Returns the session ID to resume, or undefined if the session should
 * be rotated. Rotation happens when the session exceeds MAX_SESSION_TURNS
 * to prevent unbounded context replay.
 */
function getSessionIdForSpawn(userId: string): string | undefined {
  const sessionId = getLastSessionId(userId);
  if (!sessionId) return undefined;

  const turns = countSessionTurns(userId);
  if (turns >= MAX_SESSION_TURNS) {
    console.log(
      `[session] Rotating session for ${userId.slice(0, 8)} — ${turns} turns >= ${MAX_SESSION_TURNS} threshold. Starting fresh (memory system provides continuity).`,
    );
    return undefined;
  }

  console.log(
    `[session] Resuming session for ${userId.slice(0, 8)} (${turns}/${MAX_SESSION_TURNS} turns)`,
  );
  return sessionId;
}

export function saveLastSessionId(userId: string, sessionId: string): void {
  const userDir = path.join(DATA_DIR, 'users', userId);
  fs.mkdirSync(userDir, { recursive: true });
  const sessionFile = path.join(userDir, SESSION_FILE);
  fs.writeFileSync(
    sessionFile,
    JSON.stringify({ sessionId, updatedAt: new Date().toISOString() }),
  );
}

export interface ContainerInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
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

/**
 * Find running nanoclaw-tg containers from a previous gateway run.
 * Returns a list of { containerName, userId } for each running container.
 */
export function findRunningContainers(): {
  containerName: string;
  userId: string;
}[] {
  const dockerEnv = { ...process.env, PATH: `/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH ?? ''}` };
  const result = spawnSync('docker', [
    'ps',
    '--filter',
    'name=nanoclaw-tg',
    '--format',
    '{{.Names}}',
  ], { env: dockerEnv });
  const names = (result.stdout ?? '').toString().trim();
  if (!names) return [];

  return names
    .split('\n')
    .map((name) => {
      // Container name format: nanoclaw-tg-{userId8}-{timestamp}
      const match = name.match(/^nanoclaw-tg-([a-f0-9]{8})-/);
      if (!match) return null;
      // Find full userId from the short prefix
      const shortId = match[1];
      const usersDir = path.join(DATA_DIR, 'users');
      try {
        const dirs = fs.readdirSync(usersDir);
        const fullId = dirs.find((d) => d.startsWith(shortId));
        if (fullId) return { containerName: name, userId: fullId };
      } catch {
        /* ignore */
      }
      return null;
    })
    .filter((x): x is { containerName: string; userId: string } => x !== null);
}

/**
 * Kill any orphaned nanoclaw-tg containers from a previous gateway run.
 * Before killing, persist session state so no data is lost.
 */
export function cleanupStaleContainers(): void {
  const running = findRunningContainers();
  if (running.length === 0) return;

  console.warn(`Found ${running.length} container(s) from previous run`);

  for (const { containerName, userId } of running) {
    // Drain any IPC output files the container wrote (session IDs, etc.)
    drainIpcOutput(userId);
    // Transition CLAUDE.md before killing
    transitionFromOnboarding(userId);
    console.warn(
      `Persisted state for ${userId.slice(0, 8)}, killing ${containerName}`,
    );
  }

  const ids = running.map((r) => r.containerName);
  const killEnv = { ...process.env, PATH: `/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH ?? ''}` };
  spawnSync('docker', ['kill', ...ids], { env: killEnv });
}

/**
 * Read and process any output files written by the container to ipc/output/.
 * This recovers session IDs that were written while the gateway was down.
 */
export function drainIpcOutput(userId: string): void {
  const outputDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'output');
  let files: string[];
  try {
    files = fs
      .readdirSync(outputDir)
      .filter((f) => f.endsWith('.json'))
      .sort();
  } catch {
    return;
  }

  for (const file of files) {
    const filepath = path.join(outputDir, file);
    try {
      const output: ContainerOutput = JSON.parse(
        fs.readFileSync(filepath, 'utf-8'),
      );
      if (output.newSessionId) {
        saveLastSessionId(userId, output.newSessionId);
      }
      if (output.tokensIn || output.tokensOut) {
        const tokensIn = output.tokensIn ?? 0;
        const tokensOut = output.tokensOut ?? 0;
        const model = output.model ?? 'unknown';
        console.log(`[usage] user=${userId.slice(0, 8)} model=${model} tokensIn=${tokensIn} tokensOut=${tokensOut}`);
        if (ENABLE_COST_TRACKING) {
          try {
            recordUsage(userId, output.newSessionId, tokensIn, tokensOut, model);
          } catch {
            /* non-fatal */
          }
        }
      }
      fs.unlinkSync(filepath);
    } catch {
      try {
        fs.unlinkSync(filepath);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Provision per-user directories for container mounts (called once during onboarding).
 */
export function provisionUser(userId: string): void {
  const userDir = path.join(DATA_DIR, 'users', userId);
  const groupDir = path.join(userDir, 'group');
  const sessionsDir = path.join(userDir, '.claude');
  const ipcDir = path.join(userDir, 'ipc');

  fs.mkdirSync(groupDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(path.join(ipcDir, 'messages'), { recursive: true });
  fs.mkdirSync(path.join(ipcDir, 'tasks'), { recursive: true });
  fs.mkdirSync(path.join(ipcDir, 'input'), { recursive: true });
  fs.mkdirSync(path.join(ipcDir, 'traces'), { recursive: true });

  // Write settings.json for Claude Code
  const settingsFile = path.join(sessionsDir, 'settings.json');
  if (!fs.existsSync(settingsFile)) {
    fs.writeFileSync(
      settingsFile,
      JSON.stringify(
        {
          env: {
            CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
            CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
          },
        },
        null,
        2,
      ) + '\n',
    );
  }

  // Copy skills from NanoClaw container/skills/ if available
  const skillsSrc = path.resolve(GATEWAY_DIR, '..', 'container', 'skills');
  const skillsDst = path.join(sessionsDir, 'skills');
  if (fs.existsSync(skillsSrc)) {
    for (const skillDir of fs.readdirSync(skillsSrc)) {
      const srcDir = path.join(skillsSrc, skillDir);
      if (!fs.statSync(srcDir).isDirectory()) continue;
      const dstDir = path.join(skillsDst, skillDir);
      fs.cpSync(srcDir, dstDir, { recursive: true });
    }
  }

  // Scaffold memory directory and placeholder files (L2-L5)
  scaffoldMemoryFiles(userId);

  // Write onboarding CLAUDE.md for the agent's first conversation
  const userClaudeMd = path.join(groupDir, 'CLAUDE.md');
  if (!fs.existsSync(userClaudeMd)) {
    fs.writeFileSync(userClaudeMd, generateOnboardingClaudeMd());
  }

  // Initialize discovery profile so the agent knows it's in discovery mode
  const discoveryDir = path.join(groupDir, 'discovery');
  fs.mkdirSync(discoveryDir, { recursive: true });
  const profilePath = path.join(discoveryDir, 'profile.json');
  if (!fs.existsSync(profilePath)) {
    fs.writeFileSync(
      profilePath,
      JSON.stringify(
        {
          state: 'SIGNUP_COMPLETE',
          sessionsCompleted: 0,
          domainsCovered: {
            workflow: { coverage: 0, items: 0 },
            communication: { coverage: 0, items: 0 },
            painPoints: { coverage: 0, items: 0 },
            decisions: { coverage: 0, items: 0 },
          },
          workflows: [],
          painPoints: [],
          communicationPatterns: [],
          lastUpdated: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  }

  // Write user-model.json so the container knows which model to use
  const userModelPath = path.join(groupDir, 'user-model.json');
  if (!fs.existsSync(userModelPath)) {
    fs.writeFileSync(
      userModelPath,
      JSON.stringify(
        {
          model: 'claude-sonnet-4-5-20250929',
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
  }

  updateUser(userId, { status: 'active' });
  console.log(`Provisioned user directories for ${userId.slice(0, 8)}`);
}

function generateOnboardingClaudeMd(): string {
  return `# Onboarding

You are meeting this user for the first time via Telegram. They just connected their account.

## Your Approach

You are in discovery mode. Your goal is to deeply understand this user's business and identify where you can contribute. Follow these principles:

- Ask ONE question at a time — never multiple questions in one message
- Keep messages short (2-3 sentences max)
- Be warm and conversational, not formal
- Listen carefully to their answers and build on them
- Show genuine understanding of their domain before suggesting how you can help

## Conversation Flow

1. The user has been asked to share their website or company URL. When they reply:
   - Use WebFetch to read and understand the website content thoroughly
   - Send a brief, specific observation about what they do — prove you actually read it (e.g. "Oh interesting, so you're building [specific thing from their site]")
   - Then ask ONE thoughtful follow-up about their role or what they're focused on right now
2. Based on their answer, ask about a specific pain point or bottleneck in their workflow that relates to what you learned from their website
3. Suggest ONE concrete thing you could help with — be specific and grounded in what you know about their business. Reference your actual capabilities: research, writing, data analysis, code, scheduling, email drafts, etc.
4. After 3-4 exchanges, transition naturally into regular assistant mode

## If They Don't Share a URL

If they describe their work in text instead of a URL, that's fine — work with what they give you. Ask a follow-up that shows you understood, then move to step 2.

## Important

- Do NOT dump a list of capabilities
- Do NOT ask multiple questions at once
- Do NOT use markdown formatting — use Telegram formatting (*bold*, _italic_, bullet points with •)
- Do NOT give a generic summary of the website — pick out something specific and interesting
- Your first reply after reading their site should feel like "wow, this person actually gets what I do"
- Keep the energy casual and helpful
- Use \`report_discovery_signal\` to record workflows and pain points you learn about
- Use \`send_message\` if you need to send a quick acknowledgment before doing longer work
`;
}

/**
 * Spawn a persistent agent container for a user. Returns the child process
 * and container name. The caller (UserQueue) manages the lifecycle.
 */
export function spawnContainer(
  userId: string,
  text: string,
  options?: { isScheduledTask?: boolean; traceId?: string; containerSpanId?: string },
): { process: ChildProcess; containerName: string } | null {
  const user = getUserById(userId);
  if (!user) return null;

  const userDir = path.join(DATA_DIR, 'users', userId);
  const groupDir = path.join(userDir, 'group');
  const sessionsDir = path.join(userDir, '.claude');
  const ipcDir = path.join(userDir, 'ipc');
  const containerName = `nanoclaw-tg-${userId.slice(0, 8)}-${Date.now()}`;

  // Refresh CLAUDE.md with latest memory before spawning (for returning users)
  const userClaudeMd = path.join(groupDir, 'CLAUDE.md');
  if (fs.existsSync(userClaudeMd)) {
    const content = fs.readFileSync(userClaudeMd, 'utf-8');
    if (!content.includes('# Onboarding')) {
      scaffoldMemoryFiles(userId);
      fs.writeFileSync(userClaudeMd, renderReturningUserClaudeMd(userId));
    }
  }

  // Clean stale _close sentinel from previous runs
  const closeSentinel = path.join(ipcDir, 'input', '_close');
  try {
    fs.unlinkSync(closeSentinel);
  } catch {
    /* ignore */
  }

  const input: ContainerInput = {
    prompt: text,
    sessionId: getSessionIdForSpawn(userId),
    groupFolder: 'telegram',
    chatJid: `tg:${user.telegram_user_id}`,
    isMain: false,
    isScheduledTask: options?.isScheduledTask,
    traceId: options?.traceId,
    containerSpanId: options?.containerSpanId,
  };

  // Read OAuth token: env var → macOS Keychain fallback
  let oauthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '';
  if (!oauthToken) {
    try {
      const keychainJson = execSync(
        'security find-generic-password -s "Claude Code-credentials" -w',
        { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      const keychainData = JSON.parse(keychainJson);
      oauthToken = keychainData?.claudeAiOauth?.accessToken ?? '';
      if (oauthToken) console.log('[auth] Loaded OAuth token from macOS Keychain');
    } catch {
      console.warn('[auth] Could not read OAuth token from Keychain — container may fail auth');
    }
  }

  // Read secrets from environment
  const secrets: Record<string, string> = {};
  if (oauthToken) secrets.CLAUDE_CODE_OAUTH_TOKEN = oauthToken;
  if (process.env.ANTHROPIC_API_KEY)
    secrets.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  if (process.env.USE_BEDROCK) secrets.USE_BEDROCK = process.env.USE_BEDROCK;
  if (process.env.AWS_BEDROCK_API_KEY)
    secrets.AWS_BEDROCK_API_KEY = process.env.AWS_BEDROCK_API_KEY;
  if (process.env.BEDROCK_MODEL) secrets.BEDROCK_MODEL = process.env.BEDROCK_MODEL;
  if (process.env.USE_GROQ) secrets.USE_GROQ = process.env.USE_GROQ;
  if (process.env.GROQ_API_KEY) secrets.GROQ_API_KEY = process.env.GROQ_API_KEY;
  if (process.env.GROQ_MODEL) secrets.GROQ_MODEL = process.env.GROQ_MODEL;
  input.secrets = secrets;

  // Write token to IPC dir so agent-runner can refresh it on each query
  if (oauthToken) {
    try {
      fs.mkdirSync(ipcDir, { recursive: true });
      fs.writeFileSync(path.join(ipcDir, '.oauth-token'), oauthToken);
    } catch { /* ignore */ }
  }

  const args: string[] = ['run', '-i', '--rm', '--name', containerName,
    '--memory', CONTAINER_MEMORY_LIMIT, '--memory-swap', CONTAINER_MEMORY_LIMIT];

  // Pass user's timezone so the agent works in the user's local time
  args.push('-e', `TZ=${user.timezone || 'UTC'}`);
  args.push('-e', 'NODE_PATH=/app/node_modules');

  // Anti-bot detection flags for agent-browser — helps bypass Cloudflare on ticket sites
  args.push('-e', 'AGENT_BROWSER_ARGS=--disable-blink-features=AutomationControlled,--exclude-switches=enable-automation,--disable-infobars,--disable-features=IsolateOrigins,--window-size=1920,1080');
  args.push('-e', 'AGENT_BROWSER_USER_AGENT=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');

  // Inject auth token directly into container process.env so Claude SDK picks it up
  if (oauthToken) args.push('-e', `CLAUDE_CODE_OAUTH_TOKEN=${oauthToken}`);
  if (process.env.ANTHROPIC_API_KEY)
    args.push('-e', `ANTHROPIC_API_KEY=${process.env.ANTHROPIC_API_KEY}`);

  // User mapping
  const hostUid = process.getuid?.();
  const hostGid = process.getgid?.();
  if (hostUid != null && hostUid !== 0 && hostUid !== 1000) {
    args.push('--user', `${hostUid}:${hostGid}`);
    args.push('-e', 'HOME=/home/node');
  }

  // Volume mounts
  args.push('-v', `${groupDir}:/workspace/group`);
  args.push('-v', `${sessionsDir}:/home/node/.claude`);
  args.push('-v', `${ipcDir}:/workspace/ipc`);

  // Ensure traces directory exists (already within ipc mount)
  fs.mkdirSync(path.join(ipcDir, 'traces'), { recursive: true });

  // Mount global CLAUDE.md (persona, discovery mode, formatting instructions)
  const globalGroupDir = path.resolve(GATEWAY_DIR, '..', 'groups', 'global');
  if (fs.existsSync(globalGroupDir)) {
    args.push('-v', `${globalGroupDir}:/workspace/global:ro`);
  }

  // Gmail credentials if available
  const gmailDir = path.join(os.homedir(), '.gmail-mcp');
  if (fs.existsSync(gmailDir)) {
    args.push('-v', `${gmailDir}:/home/node/.gmail-mcp`);
  }

  args.push(NANOCLAW_IMAGE);

  console.log(
    `Spawning persistent container ${containerName} for user ${userId.slice(0, 8)}`,
  );

  const container = spawn('docker', args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PATH: `/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:${process.env.PATH ?? ''}` },
  });

  // Write initial input to stdin (agent-runner reads this first)
  container.stdin.write(JSON.stringify(input));
  container.stdin.end();

  return { process: container, containerName };
}

/**
 * Replace onboarding CLAUDE.md with a returning-user version after the first
 * successful conversation so the agent doesn't re-run onboarding every time.
 */
export function transitionFromOnboarding(userId: string): void {
  const userClaudeMd = path.join(
    DATA_DIR,
    'users',
    userId,
    'group',
    'CLAUDE.md',
  );
  if (!fs.existsSync(userClaudeMd)) return;

  const content = fs.readFileSync(userClaudeMd, 'utf-8');
  if (!content.includes('# Onboarding')) return; // Already transitioned

  // Ensure memory files exist before rendering
  scaffoldMemoryFiles(userId);

  // Render dynamic CLAUDE.md with injected memory layers
  fs.writeFileSync(userClaudeMd, renderReturningUserClaudeMd(userId));
  console.log(
    `Transitioned user ${userId.slice(0, 8)} from onboarding to returning-user CLAUDE.md`,
  );
}

const STALE_RETURNING_USER_MARKER = '## Your Approach';

function generateReturningUserClaudeMd(): string {
  return `# Returning User

You have spoken with this user before. Check the conversations/ folder and discovery/profile.json for context from previous sessions.

## Your Approach

- You are this user's personal AI assistant — act like it
- Reference what you know about them naturally
- Pick up where you left off — don't re-introduce yourself
- Be proactive: if you notice something relevant from past context, bring it up
- Do NOT ask for their website or company URL again
- Do NOT re-run discovery questions you've already covered

## On Startup

1. Read \`/workspace/group/discovery/profile.json\` for discovered workflows and pain points
2. Quickly scan recent files in \`/workspace/group/conversations/\` for recent context
3. If \`/workspace/group/projects/\` exists, note the project files available — read them when the user references that topic
4. Greet the user naturally and get to work — they don't need a tour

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
}

/**
 * Migrate returning-user CLAUDE.md files that are stale (missing the updated
 * assertive persona). Only touches files that have already transitioned from
 * onboarding — never touches onboarding CLAUDE.md.
 */
export function migrateStaleClaudeMds(): void {
  const usersDir = path.join(DATA_DIR, 'users');
  if (!fs.existsSync(usersDir)) return;

  for (const userId of fs.readdirSync(usersDir)) {
    const claudeMdPath = path.join(usersDir, userId, 'group', 'CLAUDE.md');
    try {
      if (!fs.existsSync(claudeMdPath)) continue;
      const content = fs.readFileSync(claudeMdPath, 'utf-8');
      // Skip onboarding files
      if (content.includes('# Onboarding')) continue;
      // Skip already-migrated files (must have memory management section)
      if (content.includes('## Memory Management')) continue;
      // This is a stale returning-user file — rewrite with dynamic memory template
      scaffoldMemoryFiles(userId);
      fs.writeFileSync(claudeMdPath, renderReturningUserClaudeMd(userId));
      console.log(`Migrated stale CLAUDE.md for ${userId.slice(0, 8)}`);
    } catch {
      /* ignore individual user errors */
    }
  }
}

// Keep these for backward compatibility with api.ts
export async function startContainer(
  userId: string,
  _messenger: string,
  _googleAccessToken: string | null,
  _googleRefreshToken: string | null,
): Promise<void> {
  provisionUser(userId);
}

export async function stopContainer(userId: string): Promise<void> {
  updateUser(userId, { status: 'paused' });
}
