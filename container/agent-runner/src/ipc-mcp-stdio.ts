/**
 * Stdio MCP Server for NanoClaw
 * Standalone process that agent teams subagents can inherit.
 * Reads context from environment variables, writes IPC files for the host.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { CronExpressionParser } from 'cron-parser';
import { registerBrowserTools, closeBrowser } from './browser-tool.js';
import { registerMemoryTools } from './memory-tool.js';
import { registerTtsTools } from './tts-tool.js';
import { registerMediaTools } from './media-tools.js';
import { registerAcpTools } from './acp-tool.js';

const IPC_DIR = '/workspace/ipc';
const MESSAGES_DIR = path.join(IPC_DIR, 'messages');
const TASKS_DIR = path.join(IPC_DIR, 'tasks');

// Context from environment variables (set by the agent runner)
const chatJid = process.env.NANOCLAW_CHAT_JID!;
const groupFolder = process.env.NANOCLAW_GROUP_FOLDER!;
const isMain = process.env.NANOCLAW_IS_MAIN === '1';

const GW_RESULTS_DIR = path.join(IPC_DIR, 'gw_results');

async function waitForGwResult(
  requestId: string,
  maxWait = 120000,
): Promise<{ success: boolean; message: string; data?: unknown }> {
  const resultFile = path.join(GW_RESULTS_DIR, `${requestId}.json`);
  const pollInterval = 1000;
  let elapsed = 0;

  while (elapsed < maxWait) {
    if (fs.existsSync(resultFile)) {
      try {
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf-8'));
        fs.unlinkSync(resultFile);
        return result;
      } catch (err) {
        return { success: false, message: `Failed to read result: ${err}` };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
    elapsed += pollInterval;
  }

  return { success: false, message: 'Request timed out (120s)' };
}

function generateRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function writeIpcFile(dir: string, data: object): string {
  fs.mkdirSync(dir, { recursive: true });

  const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  const filepath = path.join(dir, filename);

  // Atomic write: temp file then rename
  const tempPath = `${filepath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2));
  fs.renameSync(tempPath, filepath);

  return filename;
}

const server = new McpServer({
  name: 'nanoclaw',
  version: '1.0.0',
});

server.tool(
  'send_message',
  "Send a message to the user or group immediately while you're still running. Use this for progress updates or to send multiple messages. You can call this multiple times. You can also attach files (screenshots, documents, etc.) to send them directly to the user. Note: when running as a scheduled task, your final output is NOT sent to the user — use this tool if you need to communicate with the user or group.",
  {
    text: z.string().describe('The message text to send'),
    sender: z.string().optional().describe('Your role/identity name (e.g. "Researcher"). When set, messages appear from a dedicated bot in Telegram.'),
    file_path: z.string().optional().describe('Absolute path to a file to attach (e.g. /workspace/group/report.pdf). The file will be sent directly to the user.'),
    file_type: z.enum(['photo', 'document']).optional().describe('How to send the file: "photo" for images (png/jpg), "document" for everything else. Defaults to "document".'),
  },
  async (args) => {
    const data: Record<string, unknown> = {
      type: 'message',
      chatJid,
      text: args.text,
      sender: args.sender || undefined,
      groupFolder,
      timestamp: new Date().toISOString(),
    };

    if (args.file_path) {
      data.filePath = args.file_path;
      data.fileType = args.file_type || 'document';
    }

    writeIpcFile(MESSAGES_DIR, data);

    return { content: [{ type: 'text' as const, text: args.file_path ? 'Message with file sent.' : 'Message sent.' }] };
  },
);

server.tool(
  'schedule_task',
  `Schedule a recurring or one-time task. The task will run as a full agent with access to all tools.

CONTEXT MODE - Choose based on task type:
\u2022 "group": Task runs in the group's conversation context, with access to chat history. Use for tasks that need context about ongoing discussions, user preferences, or recent interactions.
\u2022 "isolated": Task runs in a fresh session with no conversation history. Use for independent tasks that don't need prior context. When using isolated mode, include all necessary context in the prompt itself.

If unsure which mode to use, you can ask the user. Examples:
- "Remind me about our discussion" \u2192 group (needs conversation context)
- "Check the weather every morning" \u2192 isolated (self-contained task)
- "Follow up on my request" \u2192 group (needs to know what was requested)
- "Generate a daily report" \u2192 isolated (just needs instructions in prompt)

MESSAGING BEHAVIOR - The task agent's output is sent to the user or group. It can also use send_message for immediate delivery, or wrap output in <internal> tags to suppress it. Include guidance in the prompt about whether the agent should:
\u2022 Always send a message (e.g., reminders, daily briefings)
\u2022 Only send a message when there's something to report (e.g., "notify me if...")
\u2022 Never send a message (background maintenance tasks)

SCHEDULE VALUE FORMAT (all times are LOCAL timezone):
\u2022 cron: Standard cron expression (e.g., "*/5 * * * *" for every 5 minutes, "0 9 * * *" for daily at 9am LOCAL time)
\u2022 interval: Milliseconds between runs (e.g., "300000" for 5 minutes, "3600000" for 1 hour)
\u2022 once: ABSOLUTE local time WITHOUT "Z" suffix (e.g., "2026-02-01T15:30:00"). Do NOT use UTC/Z suffix.

IMPORTANT for "once" tasks: You MUST compute an ABSOLUTE future timestamp using the "Current UTC time" from the system prompt. For example, if the current UTC time is 2026-03-11T13:25:00Z and the user says "in 2 minutes", use "2026-03-11T13:27:00" — NOT "00:02:00".`,
  {
    prompt: z.string().describe('What the agent should do when the task runs. For isolated mode, include all necessary context here.'),
    schedule_type: z.enum(['cron', 'interval', 'once']).describe('cron=recurring at specific times, interval=recurring every N ms, once=run once at specific time'),
    schedule_value: z.string().describe('cron: "*/5 * * * *" | interval: milliseconds like "300000" | once: local timestamp like "2026-02-01T15:30:00" (no Z suffix!)'),
    context_mode: z.enum(['group', 'isolated']).default('group').describe('group=runs with chat history and memory, isolated=fresh session (include context in prompt)'),
    trust_level: z.enum(['dry_run', 'supervised', 'autonomous', 'silent']).default('dry_run').describe('Trust level: dry_run=preview only, supervised=ask before acting, autonomous=execute and notify, silent=execute silently'),
    target_group_jid: z.string().optional().describe('(Main group only) JID of the group to schedule the task for. Defaults to the current group.'),
  },
  async (args) => {
    // Validate schedule_value before writing IPC
    if (args.schedule_type === 'cron') {
      try {
        CronExpressionParser.parse(args.schedule_value);
      } catch {
        return {
          content: [{ type: 'text' as const, text: `Invalid cron: "${args.schedule_value}". Use format like "0 9 * * *" (daily 9am) or "*/5 * * * *" (every 5 min).` }],
          isError: true,
        };
      }
    } else if (args.schedule_type === 'interval') {
      const ms = parseInt(args.schedule_value, 10);
      if (isNaN(ms) || ms <= 0) {
        return {
          content: [{ type: 'text' as const, text: `Invalid interval: "${args.schedule_value}". Must be positive milliseconds (e.g., "300000" for 5 min).` }],
          isError: true,
        };
      }
    } else if (args.schedule_type === 'once') {
      if (/[Zz]$/.test(args.schedule_value) || /[+-]\d{2}:\d{2}$/.test(args.schedule_value)) {
        return {
          content: [{ type: 'text' as const, text: `Timestamp must be local time without timezone suffix. Got "${args.schedule_value}" — use format like "2026-02-01T15:30:00".` }],
          isError: true,
        };
      }
      const date = new Date(args.schedule_value);
      if (isNaN(date.getTime())) {
        return {
          content: [{ type: 'text' as const, text: `Invalid timestamp: "${args.schedule_value}". Use local time format like "2026-02-01T15:30:00".` }],
          isError: true,
        };
      }
    }

    // Non-main groups can only schedule for themselves
    const targetJid = isMain && args.target_group_jid ? args.target_group_jid : chatJid;

    const requestId = generateRequestId('sched');
    const data = {
      type: 'schedule_task',
      requestId,
      prompt: args.prompt,
      schedule_type: args.schedule_type,
      schedule_value: args.schedule_value,
      context_mode: args.context_mode || 'group',
      trust_level: args.trust_level || 'dry_run',
      targetJid,
      createdBy: groupFolder,
      timestamp: new Date().toISOString(),
    };

    writeIpcFile(TASKS_DIR, data);

    // Wait for the gateway to return the real task ID (up to 10s)
    const result = await waitForGwResult(requestId, 10000);
    if (result.success && result.data && typeof result.data === 'object' && 'taskId' in result.data) {
      const { taskId, nextRun } = result.data as { taskId: string; nextRun: string };
      return {
        content: [{ type: 'text' as const, text: `Task created. ID: ${taskId} | Schedule: ${args.schedule_type} - ${args.schedule_value} | Next run: ${nextRun}` }],
      };
    }

    return {
      content: [{ type: 'text' as const, text: `Task scheduled (${args.schedule_type} - ${args.schedule_value}) but could not confirm task ID. Use list_tasks to find it.` }],
    };
  },
);

server.tool(
  'set_timezone',
  `Set your timezone. Use this when a user tells you their location or timezone.
This affects all scheduled tasks — cron expressions and one-time timestamps
will be interpreted in this timezone. Use IANA timezone names.

Examples: "Asia/Kolkata", "America/New_York", "Europe/London", "US/Pacific"`,
  {
    timezone: z.string().describe('IANA timezone name (e.g., "Asia/Kolkata", "America/New_York")'),
  },
  async (args) => {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: args.timezone });
    } catch {
      return {
        content: [{ type: 'text' as const, text: `Invalid timezone: "${args.timezone}". Use IANA format like "Asia/Kolkata" or "America/New_York".` }],
        isError: true,
      };
    }

    const data = {
      type: 'set_timezone',
      timezone: args.timezone,
      timestamp: new Date().toISOString(),
    };

    const filename = writeIpcFile(TASKS_DIR, data);

    return {
      content: [{ type: 'text' as const, text: `Timezone set to ${args.timezone}. All scheduled tasks will now use this timezone.` }],
    };
  },
);

server.tool(
  'list_tasks',
  "List all scheduled tasks. From main: shows all tasks. From other groups: shows only that group's tasks.",
  {},
  async () => {
    // Wait for any pending IPC task files to be processed by the host
    const pendingDir = path.join(IPC_DIR, 'tasks');
    for (let i = 0; i < 4; i++) {
      try {
        const pending = fs.readdirSync(pendingDir).filter((f: string) => f.endsWith('.json'));
        if (pending.length === 0) break;
      } catch { break; } // dir doesn't exist = nothing pending
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    const tasksFile = path.join(IPC_DIR, 'current_tasks.json');

    try {
      if (!fs.existsSync(tasksFile)) {
        return { content: [{ type: 'text' as const, text: 'No scheduled tasks found.' }] };
      }

      const allTasks = JSON.parse(fs.readFileSync(tasksFile, 'utf-8'));

      // Gateway tasks lack groupFolder (each user has isolated IPC dir), so pass them through
      const tasks = isMain
        ? allTasks
        : allTasks.filter((t: any) => !t.groupFolder || t.groupFolder === groupFolder);

      if (tasks.length === 0) {
        return { content: [{ type: 'text' as const, text: 'No scheduled tasks found.' }] };
      }

      const formatted = tasks
        .map(
          (t: { id: string; prompt: string; schedule_type: string; schedule_value: string; status: string; next_run: string }) =>
            `- [${t.id}] ${t.prompt.slice(0, 50)}... (${t.schedule_type}: ${t.schedule_value}) - ${t.status}, next: ${t.next_run || 'N/A'}`,
        )
        .join('\n');

      return { content: [{ type: 'text' as const, text: `Scheduled tasks:\n${formatted}` }] };
    } catch (err) {
      return {
        content: [{ type: 'text' as const, text: `Error reading tasks: ${err instanceof Error ? err.message : String(err)}` }],
      };
    }
  },
);

server.tool(
  'pause_task',
  'Pause a scheduled task. It will not run until resumed.',
  { task_id: z.string().describe('The task ID to pause') },
  async (args) => {
    const data = {
      type: 'pause_task',
      taskId: args.task_id,
      groupFolder,
      isMain,
      timestamp: new Date().toISOString(),
    };

    writeIpcFile(TASKS_DIR, data);

    return { content: [{ type: 'text' as const, text: `Task ${args.task_id} pause requested.` }] };
  },
);

server.tool(
  'resume_task',
  'Resume a paused task.',
  { task_id: z.string().describe('The task ID to resume') },
  async (args) => {
    const data = {
      type: 'resume_task',
      taskId: args.task_id,
      groupFolder,
      isMain,
      timestamp: new Date().toISOString(),
    };

    writeIpcFile(TASKS_DIR, data);

    return { content: [{ type: 'text' as const, text: `Task ${args.task_id} resume requested.` }] };
  },
);

server.tool(
  'cancel_task',
  'Cancel and delete a scheduled task.',
  { task_id: z.string().describe('The task ID to cancel') },
  async (args) => {
    const data = {
      type: 'cancel_task',
      taskId: args.task_id,
      groupFolder,
      isMain,
      timestamp: new Date().toISOString(),
    };

    writeIpcFile(TASKS_DIR, data);

    return { content: [{ type: 'text' as const, text: `Task ${args.task_id} cancellation requested.` }] };
  },
);

server.tool(
  'register_group',
  `Register a new WhatsApp group so the agent can respond to messages there. Main group only.

Use available_groups.json to find the JID for a group. The folder name should be lowercase with hyphens (e.g., "family-chat").`,
  {
    jid: z.string().describe('The WhatsApp JID (e.g., "120363336345536173@g.us")'),
    name: z.string().describe('Display name for the group'),
    folder: z.string().describe('Folder name for group files (lowercase, hyphens, e.g., "family-chat")'),
    trigger: z.string().describe('Trigger word (e.g., "@Andy")'),
  },
  async (args) => {
    if (!isMain) {
      return {
        content: [{ type: 'text' as const, text: 'Only the main group can register new groups.' }],
        isError: true,
      };
    }

    const data = {
      type: 'register_group',
      jid: args.jid,
      name: args.name,
      folder: args.folder,
      trigger: args.trigger,
      timestamp: new Date().toISOString(),
    };

    writeIpcFile(TASKS_DIR, data);

    return {
      content: [{ type: 'text' as const, text: `Group "${args.name}" registered. It will start receiving messages immediately.` }],
    };
  },
);

// ─── Builder Sandbox Tools ──────────────────────────────────────

async function waitForSandboxResult(
  requestId: string,
  maxWait = 600000, // 10 minutes — builds can be slow
): Promise<Record<string, unknown>> {
  const resultFile = path.join(TASKS_DIR, `response-${requestId}.json`);
  const pollInterval = 2000;
  let elapsed = 0;

  while (elapsed < maxWait) {
    if (fs.existsSync(resultFile)) {
      try {
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf-8'));
        fs.unlinkSync(resultFile);
        return result;
      } catch (err) {
        return { error: `Failed to read result: ${err}` };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
    elapsed += pollInterval;
  }

  return { error: 'Build timed out (10 minutes)' };
}

server.tool(
  'create_project',
  `Create a new builder sandbox project. Spins up a Docker container with Next.js + Tailwind pre-installed.
Returns the project name and preview port. Use this before build_project.`,
  {
    project_name: z.string().describe('Name for the project (e.g., "my-landing-page"). Will be sanitized to lowercase with hyphens.'),
    description: z.string().describe('Brief description of what will be built'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-create');
    writeIpcFile(TASKS_DIR, {
      type: 'create_project',
      project_name: args.project_name,
      description: args.description,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Failed to create project: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Project "${result.projectName}" created. Preview will be available at http://localhost:${result.hostPort}\nStatus: ${result.status}` }],
    };
  },
);

server.tool(
  'build_project',
  `Send a build prompt to Claude Code running inside the builder sandbox. Claude Code will modify the project files based on your prompt.
The project must be created first with create_project. Builds can take several minutes.`,
  {
    project_name: z.string().describe('Name of the project (must already be created)'),
    prompt: z.string().describe('Detailed instructions for what to build or change. Be specific about UI, layout, colors, content.'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-build');
    writeIpcFile(TASKS_DIR, {
      type: 'build_project',
      project_name: args.project_name,
      prompt: args.prompt,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Build failed: ${result.error}` }], isError: true };
    }
    const br = result as Record<string, unknown>;
    const parts = [`Build ${br.success ? 'succeeded' : 'failed'}.`];
    if (br.summary) parts.push(`Summary: ${br.summary}`);
    if (Array.isArray(br.filesChanged) && br.filesChanged.length > 0) {
      parts.push(`Files changed: ${br.filesChanged.join(', ')}`);
    }
    if (br.error) parts.push(`Error: ${br.error}`);
    return {
      content: [{ type: 'text' as const, text: parts.join('\n') }],
      isError: !br.success,
    };
  },
);

server.tool(
  'preview_project',
  `Take a screenshot of the running project and return the file path. Starts the dev server if not already running.
The screenshot can then be sent to the user via send_message with file_path and file_type "photo".`,
  {
    project_name: z.string().describe('Name of the project to preview'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-preview');
    writeIpcFile(TASKS_DIR, {
      type: 'preview_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Preview failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Screenshot saved at: ${result.screenshotPath}\nUse send_message with file_path="${result.screenshotPath}" and file_type="photo" to send it to the user.` }],
    };
  },
);

server.tool(
  'stop_project',
  'Stop a running builder sandbox project and free its port. Project files are preserved and can be restarted with create_project.',
  {
    project_name: z.string().describe('Name of the project to stop'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-stop');
    writeIpcFile(TASKS_DIR, {
      type: 'stop_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Stop failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Project "${args.project_name}" stopped. Files preserved — use create_project to restart.` }],
    };
  },
);

server.tool(
  'deploy_project',
  'Deploy a built dashboard to a live public URL. The dashboard will be accessible at https://app.getsynth.io/d/{userId}/{slug}/. Requires the project to be built first with build_project. Each user can have max 3 deployed dashboards.',
  {
    project_name: z.string().describe('Name of the project to deploy'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-deploy');
    writeIpcFile(TASKS_DIR, {
      type: 'deploy_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Deploy failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard deployed!\n\nLive URL: ${result.url}\nStatus: ${result.status}\n\nShare this link with anyone — it works in any browser. The dashboard auto-sleeps after 7 days of no traffic and can be woken with wake_project.` }],
    };
  },
);

server.tool(
  'wake_project',
  'Wake a sleeping deployed dashboard. Dashboards auto-sleep after 7 days of no traffic. Waking takes ~5 seconds.',
  {
    project_name: z.string().describe('Name of the deployed project to wake'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-wake');
    writeIpcFile(TASKS_DIR, {
      type: 'wake_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Wake failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard is live again!\n\nURL: ${result.url}\nStatus: ${result.status}` }],
    };
  },
);

server.tool(
  'undeploy_project',
  'Permanently take a deployed dashboard offline. Removes it from the live URL. Data volume is preserved for potential re-deploy.',
  {
    project_name: z.string().describe('Name of the deployed project to undeploy'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-undeploy');
    writeIpcFile(TASKS_DIR, {
      type: 'undeploy_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Undeploy failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard "${args.project_name}" has been taken offline. Data preserved — you can re-deploy anytime.` }],
    };
  },
);

server.tool(
  'drive_list',
  'List files and folders in Google Drive. Returns file IDs needed for drive_download and drive_upload. Use query syntax like: "\'FOLDER_ID\' in parents" to list contents of a folder, "name = \'Invoices Engineering\'" to find by name, or "mimeType = \'application/vnd.google-apps.folder\'" to find folders.',
  {
    query: z.string().optional().describe('Google Drive search query (default: "trashed = false"). Examples: "name = \'folder name\'", "\'FOLDER_ID\' in parents", "mimeType = \'application/vnd.google-apps.folder\'"'),
    max_results: z.number().optional().describe('Max results to return (default: 20)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-drivelist');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_list',
      requestId,
      query: args.query || 'trashed = false',
      maxResults: args.max_results || 20,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'drive_upload',
  'Upload a file from the workspace to Google Drive. Creates parent folders automatically. File must exist in workspace first. Use drive_ensure_folder to create the target folder if needed.',
  {
    file_path: z.string().describe('Path to the file in the workspace (e.g., /workspace/group/report.xlsx)'),
    drive_folder_path: z.string().describe('Drive folder path (e.g., "2026-03/Reports")'),
    file_name: z.string().optional().describe('Override filename on Drive (defaults to source filename)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-upload');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_upload',
      requestId,
      filePath: args.file_path,
      driveFolderPath: args.drive_folder_path,
      fileName: args.file_name,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'drive_download',
  'Download a file from Google Drive to the workspace. Use drive_list first to find the file ID, then pass it here.',
  {
    file_id: z.string().describe('Google Drive file ID'),
    dest_path: z.string().describe('Destination path in workspace (e.g., /workspace/group/existing-report.xlsx)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-download');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_download',
      requestId,
      fileId: args.file_id,
      destPath: args.dest_path,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'drive_ensure_folder',
  'Create a folder path on Google Drive if it does not exist.',
  {
    folder_path: z.string().describe('Folder path to create (e.g., "2026-03/Reports")'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-folder');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_ensure_folder',
      requestId,
      folderPath: args.folder_path,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'calendar_check',
  'Check Google Calendar availability. Returns busy and free slots for a date range (9am-6pm workdays).',
  {
    start_date: z.string().describe('Start date as RFC 3339 datetime (e.g., "2026-03-01T00:00:00Z")'),
    end_date: z.string().describe('End date as RFC 3339 datetime (e.g., "2026-03-08T23:59:59Z")'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-cal-check');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_calendar_check',
      requestId,
      startDate: args.start_date,
      endDate: args.end_date,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'calendar_create',
  'Create a Google Calendar event.',
  {
    title: z.string().describe('Event title'),
    start: z.string().describe('Start time (ISO format)'),
    end: z.string().describe('End time (ISO format)'),
    attendees: z.array(z.string()).optional().describe('List of attendee email addresses'),
    description: z.string().optional().describe('Event description'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-cal-create');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_calendar_create',
      requestId,
      title: args.title,
      start: args.start,
      end: args.end,
      attendees: args.attendees,
      description: args.description,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_list',
  'List Gmail messages matching a query. Returns message IDs and thread IDs. Use gmail_get_message to read the full body, or gmail_get_thread for the full conversation. Use Gmail search syntax for the query (e.g., "from:someone@example.com", "is:unread", "subject:invoice", "newer_than:7d").',
  {
    query: z.string().optional().describe('Gmail search query (e.g., "is:unread", "from:someone@example.com", "newer_than:7d"). Defaults to inbox messages.'),
    max_results: z.number().optional().describe('Maximum messages to return (default: 20, max: 50)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-gmail-list');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_list',
      requestId,
      query: args.query || 'in:inbox',
      maxResults: Math.min(args.max_results || 20, 50),
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_search',
  'Search Gmail messages. Alias for gmail_list with a required query. Supports full Gmail search syntax.',
  {
    query: z.string().describe('Gmail search query (e.g., "from:someone@example.com subject:meeting newer_than:30d")'),
    max_results: z.number().optional().describe('Maximum messages to return (default: 20, max: 50)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-gmail-search');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_search',
      requestId,
      query: args.query,
      maxResults: Math.min(args.max_results || 20, 50),
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_get_thread',
  'Get all messages in a Gmail thread by thread ID. Returns the full conversation.',
  {
    thread_id: z.string().describe('Gmail thread ID'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-gmail-thread');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_get_thread',
      requestId,
      threadId: args.thread_id,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_send_reply',
  'Send a reply to a Gmail thread. Main group only.',
  {
    thread_id: z.string().describe('Gmail thread ID to reply to'),
    to: z.string().describe('Recipient email address'),
    subject: z.string().describe('Email subject (without Re: prefix)'),
    body: z.string().describe('Reply body text'),
  },
  async (args) => {
    if (!isMain) {
      return {
        content: [{ type: 'text' as const, text: 'Only the main group can send Gmail replies.' }],
        isError: true,
      };
    }

    const requestId = generateRequestId('gw-gmail-reply');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_send_reply',
      requestId,
      threadId: args.thread_id,
      to: args.to,
      subject: args.subject,
      body: args.body,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_get_message',
  'Get a single Gmail message with full body text and attachment metadata. Use this to read email content and discover what attachments are available for download.',
  {
    message_id: z.string().describe('Gmail message ID (from gmail_list or gmail_search results)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-gmail-msg');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_get_message',
      requestId,
      messageId: args.message_id,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'gmail_download_attachment',
  'Download an email attachment to the workspace. First use gmail_get_message to see available attachments, then use this to download specific ones. Returns the file path in the workspace.',
  {
    message_id: z.string().describe('Gmail message ID that contains the attachment'),
    attachment_id: z.string().describe('Attachment ID from gmail_get_message results'),
    filename: z.string().describe('Filename for the downloaded file (from gmail_get_message results)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-gmail-attach');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_download_attachment',
      requestId,
      messageId: args.message_id,
      attachmentId: args.attachment_id,
      filename: args.filename,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

// ─── Discovery Engine Tools ───

const DISCOVERY_DIR = '/workspace/discovery';

server.tool(
  'report_discovery_signal',
  `Report something you learned about the user's work life during conversation. Use this when the user describes:
• A workflow (e.g., "I send a weekly report every Monday")
• A pain point (e.g., "I spend hours copying data from sheets")
• A communication pattern (e.g., "I email the team every Friday")
• A decision or preference (e.g., "I prefer summaries over details")

This information helps build the user's profile so you can proactively help them.`,
  {
    signal_type: z.enum(['workflow', 'pain_point', 'communication', 'decision_input']).describe('Type of discovery'),
    data: z.record(z.string(), z.unknown()).describe('Signal data. For workflow: {name, frequency, sources, destinations, steps, estimatedTimeMinutes}. For pain_point: {area, severity, statedEvidence, automationPotential}. For communication: {recipients, frequency, type, format, subjectPattern}. For decision_input: {topic, preference}'),
  },
  async (args) => {
    writeIpcFile(TASKS_DIR, {
      type: 'discovery_signal',
      signalType: args.signal_type,
      data: args.data,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    return { content: [{ type: 'text' as const, text: `Discovery signal recorded: ${args.signal_type}` }] };
  },
);

server.tool(
  'report_behavioral_signal',
  `Report a behavioral observation about the user. Use this when you notice:
• The user edited your output in a consistent way (edit pattern)
• Response timing suggests priority level (response_time)
• A recurring pattern you detected (pattern_detected)
• A contradiction between what was stated and what you observe (contradiction)`,
  {
    signal_type: z.enum(['edit', 'response_time', 'pattern_detected', 'contradiction']).describe('Type of behavioral signal'),
    data: z.record(z.string(), z.unknown()).describe('Signal data. For edit: {automation, field, userPreference}. For response_time: {automation, medianResponseSeconds, priorityInference}. For pattern_detected: {type, resource, day, occurrences}. For contradiction: {stated, observed, observationPeriodDays}'),
  },
  async (args) => {
    writeIpcFile(TASKS_DIR, {
      type: 'behavioral_signal',
      signalType: args.signal_type,
      data: args.data,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    return { content: [{ type: 'text' as const, text: `Behavioral signal recorded: ${args.signal_type}` }] };
  },
);

server.tool(
  'get_discovery_profile',
  'Read the current discovery profile for this group. Shows discovered workflows, pain points, communication patterns, and domain coverage. Use this at the start of conversations to understand what you already know about the user.',
  {},
  async () => {
    const profilePath = path.join(DISCOVERY_DIR, 'profile.json');
    try {
      if (!fs.existsSync(profilePath)) {
        return { content: [{ type: 'text' as const, text: 'No discovery profile found yet. This is a new user.' }] };
      }
      const profile = JSON.parse(fs.readFileSync(profilePath, 'utf-8'));
      return { content: [{ type: 'text' as const, text: JSON.stringify(profile, null, 2) }] };
    } catch (err) {
      return {
        content: [{ type: 'text' as const, text: `Error reading profile: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      };
    }
  },
);

server.tool(
  'get_environment_scan',
  "Read the environment scan results. Shows the user's Google Sheets, Gmail contacts/patterns, and calendar events. Use this to understand the user's digital environment.",
  {},
  async () => {
    const scanPath = path.join(DISCOVERY_DIR, 'environment.json');
    try {
      if (!fs.existsSync(scanPath)) {
        return { content: [{ type: 'text' as const, text: 'No environment scan results yet. Scan may still be running.' }] };
      }
      const scan = JSON.parse(fs.readFileSync(scanPath, 'utf-8'));
      return { content: [{ type: 'text' as const, text: JSON.stringify(scan, null, 2) }] };
    } catch (err) {
      return {
        content: [{ type: 'text' as const, text: `Error reading scan: ${err instanceof Error ? err.message : String(err)}` }],
        isError: true,
      };
    }
  },
);

// ─── Google Sheets Tools ───

server.tool(
  'sheets_read_range',
  'Read cell values from a Google Sheets range. Returns a 2D array of values. Use sheets_get_metadata first to understand the sheet structure.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID (from the URL or from drive_list)'),
    range: z.string().describe('A1 notation range (e.g., "Sheet1!A1:D10", "Sheet1!A:A" for full column)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-read');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_read_range',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      range: args.range,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_get_metadata',
  'Get spreadsheet structure: tab names, row/column counts, frozen rows/cols, named ranges, and URL. Use this before reading or writing to understand the layout.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-meta');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_get_metadata',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data, null, 2)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_write_range',
  'Write values to a specific range in a Google Sheet (overwrites existing content). Values are interpreted as user-entered (formulas like =SUM() and number formats like $100 work).',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
    range: z.string().describe('A1 notation range to write to (e.g., "Sheet1!A1:C3")'),
    values: z.array(z.array(z.unknown())).describe('2D array of values to write. Each inner array is a row. Example: [["Name", "Age"], ["Alice", 30]]'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-write');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_write_range',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      range: args.range,
      values: args.values,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_append_rows',
  'Append rows after existing data in a Google Sheet tab. Automatically detects the last row and adds below it.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
    tab_name: z.string().describe('Name of the tab to append to (e.g., "Sheet1")'),
    values: z.array(z.array(z.unknown())).describe('2D array of rows to append. Each inner array is a row.'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-append');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_append_rows',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      tabName: args.tab_name,
      values: args.values,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_create',
  'Create a new Google Sheets spreadsheet. Returns the spreadsheet ID and URL.',
  {
    title: z.string().describe('Title for the new spreadsheet'),
    tab_names: z.array(z.string()).optional().describe('Optional list of tab names to create (defaults to ["Sheet1"])'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-create');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_create',
      requestId,
      title: args.title,
      tabNames: args.tab_names,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_add_tab',
  'Add a new tab (sheet) to an existing Google Sheets spreadsheet.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
    tab_name: z.string().describe('Name for the new tab'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-addtab');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_add_tab',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      tabName: args.tab_name,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_delete_tab',
  'Delete a tab (sheet) from a Google Sheets spreadsheet. Cannot delete the last remaining tab.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
    tab_name: z.string().describe('Name of the tab to delete'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-deltab');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_delete_tab',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      tabName: args.tab_name,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.message }],
      isError: !result.success,
    };
  },
);

server.tool(
  'sheets_format_range',
  'Apply formatting to a range in a Google Sheet. All format fields are optional — only specified fields are applied.',
  {
    spreadsheet_id: z.string().describe('Google Sheets spreadsheet ID'),
    range: z.string().describe('A1 notation range to format (e.g., "Sheet1!A1:D1")'),
    format: z.object({
      bold: z.boolean().optional().describe('Make text bold'),
      italic: z.boolean().optional().describe('Make text italic'),
      font_size: z.number().optional().describe('Font size in points'),
      bg_color: z.string().optional().describe('Background color as hex (e.g., "#4285F4")'),
      text_color: z.string().optional().describe('Text color as hex (e.g., "#FFFFFF")'),
      number_format: z.string().optional().describe('Number format pattern for numeric values (e.g., "#,##0.00", "$#,##0"). Note: uses NUMBER type — for dates, format cells as text or use Sheets formulas.'),
      horizontal_alignment: z.string().optional().describe('Horizontal alignment: "LEFT", "CENTER", or "RIGHT"'),
    }).describe('Formatting options to apply'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-sheets-format');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_sheets_format_range',
      requestId,
      spreadsheetId: args.spreadsheet_id,
      range: args.range,
      format: args.format,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.message }],
      isError: !result.success,
    };
  },
);

// ─── Nag System Tools ───

const NAG_FILE = '/workspace/group/nag_queue.json';

interface NagItem {
  id: string;
  category: string;
  summary: string;
  action: string;
  deadline?: string;
  created: string;
  last_nagged: string;
  nag_count: number;
  snoozed_until?: string;
  status: 'active' | 'snoozed' | 'resolved';
}

function readNags(): NagItem[] {
  try {
    if (fs.existsSync(NAG_FILE)) {
      return JSON.parse(fs.readFileSync(NAG_FILE, 'utf-8'));
    }
  } catch {}
  return [];
}

function writeNags(nags: NagItem[]): void {
  fs.mkdirSync(path.dirname(NAG_FILE), { recursive: true });
  fs.writeFileSync(NAG_FILE, JSON.stringify(nags, null, 2));
}

server.tool(
  'nag_add',
  'Create a tracked actionable item. Use this when you surface something that needs the user\'s response — commitments, deadlines, pending decisions. The item will persist across sessions until resolved.',
  {
    category: z.string().describe('Category: e.g., "email", "deal", "task", "compliance", "follow-up"'),
    summary: z.string().describe('One-line summary of what needs attention'),
    action: z.string().describe('Recommended action for the user'),
    deadline: z.string().optional().describe('Optional deadline (ISO format)'),
  },
  async (args) => {
    const nags = readNags();
    const item: NagItem = {
      id: `nag-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      category: args.category,
      summary: args.summary,
      action: args.action,
      deadline: args.deadline,
      created: new Date().toISOString(),
      last_nagged: new Date().toISOString(),
      nag_count: 1,
      status: 'active',
    };
    nags.push(item);
    writeNags(nags);
    return { content: [{ type: 'text' as const, text: `Nag created: [${item.id}] ${args.summary}` }] };
  },
);

server.tool(
  'nag_list',
  'List all active nag items. Returns overdue items first, then by creation date. Check this at the start of every session.',
  {},
  async () => {
    const nags = readNags();
    const now = new Date();
    const active = nags.filter(n => {
      if (n.status === 'resolved') return false;
      if (n.status === 'snoozed' && n.snoozed_until && new Date(n.snoozed_until) > now) return false;
      return true;
    });

    if (active.length === 0) {
      return { content: [{ type: 'text' as const, text: 'No active nag items.' }] };
    }

    // Sort: overdue first, then by creation
    active.sort((a, b) => {
      const aOverdue = a.deadline && new Date(a.deadline) < now ? 1 : 0;
      const bOverdue = b.deadline && new Date(b.deadline) < now ? 1 : 0;
      if (aOverdue !== bOverdue) return bOverdue - aOverdue;
      return new Date(a.created).getTime() - new Date(b.created).getTime();
    });

    const formatted = active.map(n => {
      const overdue = n.deadline && new Date(n.deadline) < now ? ' OVERDUE' : '';
      const days = Math.floor((now.getTime() - new Date(n.created).getTime()) / 86400000);
      return `[${n.id}] ${n.category.toUpperCase()}${overdue} (Day ${days + 1}, nagged ${n.nag_count}x): ${n.summary} → ${n.action}`;
    }).join('\n');

    return { content: [{ type: 'text' as const, text: `Active nag items (${active.length}):\n${formatted}` }] };
  },
);

server.tool(
  'nag_resolve',
  'Mark a nag item as resolved. Use when the user responds, acts on it, or explicitly dismisses it.',
  {
    nag_id: z.string().describe('The nag item ID to resolve'),
  },
  async (args) => {
    const nags = readNags();
    const item = nags.find(n => n.id === args.nag_id);
    if (!item) {
      return { content: [{ type: 'text' as const, text: `Nag item ${args.nag_id} not found.` }], isError: true };
    }
    item.status = 'resolved';
    writeNags(nags);
    return { content: [{ type: 'text' as const, text: `Nag resolved: ${item.summary}` }] };
  },
);

server.tool(
  'nag_snooze',
  'Snooze a nag item for a specified duration. It will reappear after the snooze period.',
  {
    nag_id: z.string().describe('The nag item ID to snooze'),
    hours: z.number().optional().describe('Hours to snooze (default: 24)'),
  },
  async (args) => {
    const nags = readNags();
    const item = nags.find(n => n.id === args.nag_id);
    if (!item) {
      return { content: [{ type: 'text' as const, text: `Nag item ${args.nag_id} not found.` }], isError: true };
    }
    const hours = args.hours || 24;
    const until = new Date(Date.now() + hours * 3600000);
    item.status = 'snoozed';
    item.snoozed_until = until.toISOString();
    writeNags(nags);
    return { content: [{ type: 'text' as const, text: `Nag snoozed until ${until.toISOString()}: ${item.summary}` }] };
  },
);

// ─── Self-Discovery Tool ───

server.tool(
  'list_my_tools',
  'List all tools available to you. Use this if you are unsure what tools you have or need to check your capabilities. This is especially useful after long conversations where you may have forgotten what tools are available.',
  {},
  async () => {
    const tools = [
      'drive_list — Search/list Google Drive files. Returns file IDs needed for download.',
      'drive_download — Download Drive file to workspace. Needs file_id from drive_list.',
      'drive_upload — Upload workspace file to Drive. Creates parent folders automatically.',
      'drive_ensure_folder — Create Drive folder path if it doesn\'t exist.',
      'gmail_list / gmail_search — Find emails. Returns message IDs and thread IDs.',
      'gmail_get_message — Read full email body + attachment list (IDs, filenames, sizes).',
      'gmail_download_attachment — Download email attachment.',
      'gmail_get_thread — Get full email conversation thread.',
      'gmail_send_reply — Reply to email thread (main group only).',
      'calendar_check — Check calendar availability for a date range.',
      'calendar_create — Create calendar event with optional attendees.',
      'sheets_read_range — Read cell values from a Google Sheets range.',
      'sheets_get_metadata — Get spreadsheet structure (tabs, dimensions, named ranges).',
      'sheets_write_range — Write values to a specific range (overwrites).',
      'sheets_append_rows — Append rows after existing data in a tab.',
      'sheets_create — Create a new Google Sheets spreadsheet.',
      'sheets_add_tab / sheets_delete_tab — Add or remove tabs.',
      'sheets_format_range — Apply formatting (bold, colors, alignment, number format).',
      'send_message — Send message to user immediately (with optional file_path attachment).',
      'schedule_task — Schedule recurring/one-time task.',
      'list_tasks / pause_task / resume_task / cancel_task — Manage scheduled tasks.',
      'nag_add — Create tracked actionable item (persists across sessions until resolved).',
      'nag_list — List active nag items (overdue first). Check at session start.',
      'nag_resolve — Mark nag item resolved.',
      'nag_snooze — Snooze nag item for N hours.',
      'report_discovery_signal — Record user workflow/pain point/communication pattern.',
      'report_behavioral_signal — Record behavioral observation.',
      'get_discovery_profile — Read user discovery profile.',
      'get_environment_scan — Read environment scan results.',
      'browser_navigate — Navigate headless browser to a URL.',
      'browser_screenshot — Take a screenshot of the current page.',
      'browser_click — Click an element by CSS selector or text.',
      'browser_type — Type text into a form field.',
      'browser_eval — Evaluate JavaScript in the page.',
      'browser_get_text — Extract text content from the page.',
      'memory_search — Search past conversations and stored memories.',
      'memory_store — Store a fact or preference for future recall.',
      'tts — Convert text to speech audio (OpenAI TTS).',
      'pdf_extract_text — Extract text from PDF files.',
      'video_extract_frame — Extract a frame from video at timestamp.',
      'video_extract_audio — Extract audio track from video.',
      'audio_transcribe — Transcribe audio to text (Whisper).',
      'image_describe — Get image metadata and path for analysis.',
      'spawn_agent — Spawn an external agent (claude/codex) subprocess.',
      'agent-browser — Browse web via Bash: "agent-browser open <url>", then "agent-browser snapshot -i".',
    ];
    return {
      content: [{ type: 'text' as const, text: tools.join('\n') }],
    };
  },
);

// ─── Register Tool Modules ───

registerBrowserTools(server);
registerMemoryTools(server);
registerTtsTools(server);
registerMediaTools(server);
registerAcpTools(server);

// Clean up browser on exit
process.on('exit', () => { closeBrowser().catch(() => {}); });

// Start the stdio transport
const transport = new StdioServerTransport();
await server.connect(transport);
