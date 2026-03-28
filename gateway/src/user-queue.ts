import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { CONTAINER_TIMEOUT_MS, CONTAINER_IDLE_TIMEOUT_MS } from './config.js';
import {
  spawnContainer,
  saveLastSessionId,
  transitionFromOnboarding,
  drainIpcOutput,
  DATA_DIR,
  OUTPUT_START_MARKER,
  OUTPUT_END_MARKER,
  type ContainerOutput,
} from './containers.js';
import { handleTask } from './google-tasks.js';
import {
  createTrace,
  endTrace,
  startSpan,
  endSpan,
  addTraceEvent,
} from './trace.js';
import { ENABLE_APPROVAL_MANAGER } from './config.js';
import { handleSchedulerIpc, writeTasksSnapshot } from './task-scheduler.js';
import { updateUserTimezone, getAdminInstructionByTraceId, updateAdminInstruction } from './db.js';
import { getTraceDb } from './trace.js';
import { runConsolidation } from './memory/consolidation.js';

type SandboxManagerLike = {
  createProject(name: string, description: string): Promise<any>;
  buildProject(name: string, prompt: string): Promise<any>;
  previewProject(name: string): Promise<any>;
  stopProject(name: string): Promise<void>;
  deployProject(name: string, userId: string): Promise<any>;
  wakeProject(name: string, userId: string): Promise<any>;
  undeployProject(name: string, userId: string): Promise<any>;
};

type OutputCallback = (
  userId: string,
  output: ContainerOutput,
) => Promise<void>;
type IpcMessageCallback = (
  userId: string,
  text: string,
  filePath?: string,
  fileType?: string,
) => Promise<void>;
type ApprovalCallback = (
  userId: string,
  requestId: string,
  tool: string,
  command: string,
  description: string,
) => void;
type StreamCallback = (userId: string, chunk: string) => void;
type CanvasCallback = (
  userId: string,
  component: string,
  data: unknown,
  title?: string,
) => void;

interface IpcMessage {
  type: string;
  chatJid?: string;
  text: string;
  sender?: string;
  groupFolder?: string;
  timestamp?: string;
  filePath?: string;
  fileType?: 'photo' | 'document';
}

interface UserState {
  active: boolean;
  idleWaiting: boolean;
  process: ChildProcess | null;
  containerName: string | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  hardTimer: ReturnType<typeof setTimeout> | null;
  ipcPollTimer: ReturnType<typeof setInterval> | null;
  parseBuffer: string;
  channelType: string;
  traceId: string | null;
  containerSpanId: string | null;
}

const IPC_POLL_MS = 500;

export class UserQueue {
  private users = new Map<string, UserState>();
  private onOutput: OutputCallback;
  private onIpcMessage: IpcMessageCallback | null = null;
  private onApproval: ApprovalCallback | null = null;
  private onStream: StreamCallback | null = null;
  private onCanvas: CanvasCallback | null = null;
  private sandboxManager: SandboxManagerLike | null = null;

  constructor(onOutput: OutputCallback) {
    this.onOutput = onOutput;
  }

  /**
   * Set the SandboxManager/BuilderClient instance for handling sandbox IPC tasks.
   */
  setSandboxManager(manager: SandboxManagerLike): void {
    this.sandboxManager = manager;
    console.log('SandboxManager wired into UserQueue');
  }

  /**
   * Set callback for IPC messages from container's send_message tool.
   */
  setIpcMessageCallback(cb: IpcMessageCallback): void {
    this.onIpcMessage = cb;
  }

  /**
   * Set callback for approval requests from container.
   */
  setApprovalCallback(cb: ApprovalCallback): void {
    this.onApproval = cb;
  }

  /**
   * Set callback for stream chunks from container.
   */
  setStreamCallback(cb: StreamCallback): void {
    this.onStream = cb;
  }

  /**
   * Set callback for canvas updates from container.
   */
  setCanvasCallback(cb: CanvasCallback): void {
    this.onCanvas = cb;
  }

  private getUser(userId: string): UserState {
    let state = this.users.get(userId);
    if (!state) {
      state = {
        active: false,
        idleWaiting: false,
        process: null,
        containerName: null,
        idleTimer: null,
        hardTimer: null,
        ipcPollTimer: null,
        parseBuffer: '',
        channelType: 'telegram',
        traceId: null,
        containerSpanId: null,
      };
      this.users.set(userId, state);
    }
    return state;
  }

  /**
   * Send a message to the user's agent. Spawns a new container if needed,
   * or forwards via IPC if one is already running.
   */
  sendMessage(
    userId: string,
    text: string,
    channelType?: string,
    isScheduledTask?: boolean,
    triggerType?: string,
    externalTraceId?: string,
  ): void {
    const state = this.getUser(userId);
    if (channelType) state.channelType = channelType;

    // Create or use externally-provided trace
    if (externalTraceId) {
      state.traceId = externalTraceId;
    } else {
      const derivedTrigger = triggerType || (isScheduledTask ? 'scheduled_task' : 'user_message');
      const traceId = createTrace(userId, derivedTrigger, text);
      if (traceId) state.traceId = traceId;
    }

    if (state.active) {
      // Container is running — forward via IPC
      const containerSpanId = startSpan(state.traceId, null, 'gateway', 'container_forward');
      if (containerSpanId) state.containerSpanId = containerSpanId;

      const ipcText = isScheduledTask
        ? `[SCHEDULED TASK — EXECUTE NOW]\nYou are running as a scheduled background task. The scheduling is already handled — do NOT suggest scheduling tools, Make.com, cron, or any external automation. Your ONLY job is to execute the task below using your available tools, then report the result.\n\nIf you have nothing meaningful to report, wrap your entire response in <internal>...</internal> tags so it is NOT sent to the user. Only send a visible message if there is actionable information worth reporting.\n\nTASK TO EXECUTE:\n${text}`
        : text;
      this.writeIpcMessage(userId, ipcText);
      state.idleWaiting = false;
      this.resetIdleTimer(userId);
      return;
    }

    // No active container — spawn one
    this.spawnForUser(userId, text, isScheduledTask);
  }

  /**
   * Get the channel type for a user's current session.
   */
  getChannelType(userId: string): string {
    return this.getUser(userId).channelType;
  }

  /**
   * Get the current trace ID for a user's active session.
   * Used by admin instruction interception to check trigger type.
   */
  getTraceId(userId: string): string | null {
    return this.getUser(userId).traceId;
  }

  /**
   * Check if a trace is an admin instruction. Returns the instruction ID if so.
   */
  private checkAdminInstruction(traceId: string | null): { isAdmin: boolean; instructionId?: string } {
    if (!traceId) return { isAdmin: false };
    const traceDb = getTraceDb();
    if (!traceDb) return { isAdmin: false };
    try {
      const trace = traceDb.prepare('SELECT trigger_type FROM traces WHERE trace_id = ?').get(traceId) as { trigger_type: string } | undefined;
      if (trace?.trigger_type === 'admin_instruction') {
        const instr = getAdminInstructionByTraceId(traceId);
        return { isAdmin: true, instructionId: instr?.id };
      }
    } catch { /* ignore */ }
    return { isAdmin: false };
  }

  private spawnForUser(
    userId: string,
    text: string,
    isScheduledTask?: boolean,
  ): void {
    const state = this.getUser(userId);
    // Write tasks snapshot so the container's list_tasks tool has current data
    writeTasksSnapshot(userId);

    // Start container_forward span
    const containerSpanId = startSpan(state.traceId, null, 'gateway', 'container_forward');
    if (containerSpanId) state.containerSpanId = containerSpanId;

    // Start spawn sub-span
    const spawnSpanId = startSpan(state.traceId, containerSpanId, 'gateway', 'container_spawn');

    const result = spawnContainer(userId, text, {
      isScheduledTask,
      traceId: state.traceId ?? undefined,
      containerSpanId: state.containerSpanId ?? undefined,
    });
    if (!result) {
      console.error(`Failed to spawn container for user ${userId.slice(0, 8)}`);
      endSpan(spawnSpanId, 'error', undefined, 'Failed to spawn container');
      endSpan(containerSpanId, 'error', undefined, 'Failed to spawn container');
      endTrace(state.traceId, 'error', { error: 'Failed to spawn container' });
      this.onOutput(userId, {
        status: 'error',
        result: null,
        error: 'Failed to spawn container',
      }).catch((err) => console.error('onOutput error:', err));
      return;
    }

    state.active = true;
    state.idleWaiting = false;
    state.process = result.process;
    state.containerName = result.containerName;
    state.parseBuffer = '';
    endSpan(spawnSpanId, 'success');

    // Attach stdout parser for streaming output
    result.process.stdout!.on('data', (data) => {
      this.handleStdout(userId, data.toString());
    });

    result.process.stderr!.on('data', (data) => {
      // Log stderr for debugging but don't treat as output
      const lines = data.toString().trim().split('\n');
      for (const line of lines) {
        if (line) console.log(`[container:${userId.slice(0, 8)}] ${line}`);
      }
    });

    // Hard timeout — safety net, resets on each output
    this.resetHardTimer(userId);

    // Start polling IPC messages directory for send_message outputs
    this.startIpcPoller(userId);

    // Handle container exit
    result.process.on('close', (code) => {
      console.log(`Container ${state.containerName} exited with code ${code}`);
      // Only end trace if still open (not already ended by handleStdout)
      if (state.traceId) {
        // If admin instruction and container failed, mark as error
        if (code !== 0) {
          const adminCheck = this.checkAdminInstruction(state.traceId);
          if (adminCheck.isAdmin && adminCheck.instructionId) {
            updateAdminInstruction(adminCheck.instructionId, {
              status: 'error',
              error_message: `Container exited with code ${code}`,
              completed_at: new Date().toISOString(),
              resolved_at: new Date().toISOString(),
            });
          }
        }
        endSpan(state.containerSpanId, code === 0 ? 'success' : 'error',
          undefined, code !== 0 ? `exit code ${code}` : undefined);
        endTrace(state.traceId, code === 0 ? 'success' : 'error',
          code !== 0 ? { error: `Container exited with code ${code}` } : undefined);
      }
      addTraceEvent(state.traceId, state.containerSpanId, 'container_done', 'info', userId);

      // Drain any pending IPC messages/tasks before stopping the poller.
      // The container may have written files just before exiting.
      this.drainIpcOnce(userId);

      this.clearTimers(userId);

      // Transition from onboarding CLAUDE.md after first successful conversation
      transitionFromOnboarding(userId);

      // Run memory consolidation in background (don't block exit handling)
      runConsolidation(userId).catch(e =>
        console.error(`[consolidation] Failed for ${userId.slice(0, 8)}: ${e}`)
      );

      state.active = false;
      state.idleWaiting = false;
      state.process = null;
      state.containerName = null;
      state.parseBuffer = '';
      state.traceId = null;
      state.containerSpanId = null;
    });
  }

  private handleStdout(userId: string, chunk: string): void {
    const state = this.getUser(userId);
    state.parseBuffer += chunk;

    let startIdx: number;
    while ((startIdx = state.parseBuffer.indexOf(OUTPUT_START_MARKER)) !== -1) {
      const endIdx = state.parseBuffer.indexOf(OUTPUT_END_MARKER, startIdx);
      if (endIdx === -1) break;

      const jsonStr = state.parseBuffer
        .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
        .trim();
      state.parseBuffer = state.parseBuffer.slice(
        endIdx + OUTPUT_END_MARKER.length,
      );

      try {
        const output: ContainerOutput = JSON.parse(jsonStr);

        // Persist session ID so the next container can resume
        if (output.newSessionId) {
          saveLastSessionId(userId, output.newSessionId);
          // Transition CLAUDE.md eagerly on first successful output,
          // not just on close — close handlers die if the process is killed.
          transitionFromOnboarding(userId);
        }

        // Reset hard timeout on any output (activity detected)
        this.resetHardTimer(userId);

        if (output.result) {
          // Check if this is an admin-triggered trace — hold output for review
          const adminCheck = this.checkAdminInstruction(state.traceId);
          if (adminCheck.isAdmin && adminCheck.instructionId) {
            console.log(`[admin-instruct] Holding output for review: ${adminCheck.instructionId}`);
            updateAdminInstruction(adminCheck.instructionId, {
              status: 'pending_review',
              result: output.result,
              completed_at: new Date().toISOString(),
            });
            // End trace but do NOT call onOutput (skip Telegram delivery)
            this.drainTraceIpcFiles(userId);
            endSpan(state.containerSpanId, 'success');
            endTrace(state.traceId, 'success', {
              finalOutput: output.result?.slice(0, 5000),
            });
            state.traceId = null;
            state.containerSpanId = null;
          } else {
            // Normal flow — send to user
            addTraceEvent(state.traceId, state.containerSpanId, 'output_delivered',
              'info', output.result?.slice(0, 500));
            this.onOutput(userId, output).catch((err) =>
              console.error('onOutput error:', err),
            );
            this.drainTraceIpcFiles(userId);
            endSpan(state.containerSpanId, 'success');
            endTrace(state.traceId, 'success', {
              finalOutput: output.result?.slice(0, 5000),
            });
            state.traceId = null;
            state.containerSpanId = null;
          }
        } else {
          // Null result = agent finished a query, now idle-waiting for IPC
          this.drainTraceIpcFiles(userId);
          endSpan(state.containerSpanId, 'success');
          endTrace(state.traceId, 'success');
          state.traceId = null;
          state.containerSpanId = null;
          state.idleWaiting = true;
          this.startIdleTimer(userId);
        }
      } catch {
        console.warn(
          `Failed to parse container output for ${userId.slice(0, 8)}:`,
          jsonStr.slice(0, 200),
        );
      }
    }
  }

  /**
   * Synchronously drain all trace IPC files for a user. Called before endTrace()
   * to ensure tool span_end data is captured before the trace closes.
   */
  private drainTraceIpcFiles(userId: string): void {
    const tracesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'traces');
    let traceFiles: string[];
    try {
      traceFiles = fs
        .readdirSync(tracesDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      return;
    }
    for (const file of traceFiles) {
      const filepath = path.join(tracesDir, file);
      try {
        const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
        fs.unlinkSync(filepath);
        if (data.type === 'trace_span_start') {
          startSpan(data.traceId, data.parentSpanId, data.spanType, data.name, data.input);
        } else if (data.type === 'trace_span_end') {
          endSpan(data.spanId, data.status, data.output, data.error);
        } else if (data.type === 'trace_event') {
          addTraceEvent(data.traceId, data.spanId, data.eventType, data.level || 'info', data.message, data.data);
        }
      } catch (err) {
        console.warn(`Trace drain error: ${file}`, err);
        try { fs.unlinkSync(filepath); } catch { /* ignore */ }
      }
    }
  }

  private writeIpcMessage(userId: string, text: string): void {
    const state = this.getUser(userId);
    const inputDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'input');
    fs.mkdirSync(inputDir, { recursive: true });
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`;
    const filepath = path.join(inputDir, filename);
    const tempPath = `${filepath}.tmp`;
    // On macOS Docker (VirtioFS), we can hit a transient state where the
    // container sees the filename in readdir() but open() returns ENOENT.
    // fsync the temp file + directory around rename to make the write durable.
    fs.writeFileSync(
      tempPath,
      JSON.stringify({
        type: 'message',
        text,
        traceId: state.traceId,
        containerSpanId: state.containerSpanId,
      }),
    );
    try {
      const fd = fs.openSync(tempPath, 'r');
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      /* best-effort */
    }
    fs.renameSync(tempPath, filepath);
    try {
      const dfd = fs.openSync(inputDir, 'r');
      try {
        fs.fsyncSync(dfd);
      } finally {
        fs.closeSync(dfd);
      }
    } catch {
      /* best-effort */
    }
    console.log(`IPC message written for user ${userId.slice(0, 8)}`);
  }

  private writeCloseSentinel(userId: string): void {
    const inputDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'input');
    fs.mkdirSync(inputDir, { recursive: true });
    fs.writeFileSync(path.join(inputDir, '_close'), '');
    try {
      const dfd = fs.openSync(inputDir, 'r');
      try {
        fs.fsyncSync(dfd);
      } finally {
        fs.closeSync(dfd);
      }
    } catch {
      /* best-effort */
    }
    console.log(`Close sentinel written for user ${userId.slice(0, 8)}`);
  }

  private startIdleTimer(userId: string): void {
    const state = this.getUser(userId);
    if (state.idleTimer) clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (state.active && state.idleWaiting) {
        console.log(
          `User ${userId.slice(0, 8)} container idle for ${CONTAINER_IDLE_TIMEOUT_MS}ms, sending close`,
        );
        // Mark inactive immediately so any concurrent scheduler/user messages
        // spawn a new container instead of writing IPC into a closing one.
        state.active = false;
        state.idleWaiting = false;
        this.writeCloseSentinel(userId);
      }
    }, CONTAINER_IDLE_TIMEOUT_MS);
  }

  private resetIdleTimer(userId: string): void {
    const state = this.getUser(userId);
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
  }

  private resetHardTimer(userId: string): void {
    const state = this.getUser(userId);
    if (state.hardTimer) clearTimeout(state.hardTimer);
    state.hardTimer = setTimeout(() => {
      if (state.active && state.containerName) {
        console.warn(
          `Container ${state.containerName} hard timeout after ${CONTAINER_TIMEOUT_MS}ms, killing`,
        );
        endSpan(state.containerSpanId, 'error', undefined, 'hard timeout');
        endTrace(state.traceId, 'timeout', { error: `Hard timeout after ${CONTAINER_TIMEOUT_MS}ms` });
        state.traceId = null;
        state.containerSpanId = null;
        spawn('docker', ['kill', state.containerName], { stdio: 'ignore' });
      }
    }, CONTAINER_TIMEOUT_MS);
  }

  /**
   * Poll the IPC messages directory for files written by the container's
   * send_message MCP tool. Each file is read, forwarded, then deleted.
   */
  private startIpcPoller(userId: string): void {
    const state = this.getUser(userId);
    if (state.ipcPollTimer) return;

    const messagesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'messages');
    const tasksDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'tasks');
    const tracesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'traces');

    state.ipcPollTimer = setInterval(() => {
      if (!state.active) return;

      // Poll IPC messages (send_message from container)
      if (this.onIpcMessage) {
        let msgFiles: string[];
        try {
          msgFiles = fs
            .readdirSync(messagesDir)
            .filter((f) => f.endsWith('.json'))
            .sort();
        } catch {
          msgFiles = [];
        }
        for (const file of msgFiles) {
          const filepath = path.join(messagesDir, file);
          try {
            const data: IpcMessage = JSON.parse(
              fs.readFileSync(filepath, 'utf-8'),
            );
            fs.unlinkSync(filepath);
            if (data.type === 'message' && data.text) {
              console.log(
                `IPC send_message for user ${userId.slice(0, 8)}: ${data.text.slice(0, 80)}`,
              );
              this.resetHardTimer(userId);
              const sendSpanId = startSpan(state.traceId, state.containerSpanId, 'gateway', 'telegram_send',
                data.text?.slice(0, 200));
              this.onIpcMessage(
                userId,
                data.text,
                data.filePath,
                data.fileType,
              ).then(() => {
                endSpan(sendSpanId, 'success');
              }).catch((err) => {
                endSpan(sendSpanId, 'error', undefined, err?.message);
                console.error('IPC message callback error:', err);
              });
            } else if (data.type === 'consolidate_now') {
              console.log(`[consolidation] IPC trigger (mid-session) for ${userId.slice(0, 8)}`);
              runConsolidation(userId, 'on_demand').catch((e) =>
                console.error(`[consolidation] on_demand failed for ${userId.slice(0, 8)}: ${e}`),
              );
            }
          } catch (err) {
            console.warn(`Failed to process IPC message ${file}:`, err);
            try {
              fs.unlinkSync(filepath);
            } catch {
              /* ignore */
            }
          }
        }
      }

      // Drain IPC output files (session IDs written by container independently of stdout)
      drainIpcOutput(userId);

      // Poll IPC tasks (gw_*, discovery_scan_* from container)
      let taskFiles: string[];
      try {
        taskFiles = fs
          .readdirSync(tasksDir)
          .filter((f) => f.endsWith('.json'))
          .sort();
      } catch {
        taskFiles = [];
      }
      for (const file of taskFiles) {
        const filepath = path.join(tasksDir, file);
        try {
          const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
          fs.unlinkSync(filepath);
          this.resetHardTimer(userId);
          this.processTask(userId, data).catch((err) =>
            console.error(
              `Task processing error for ${userId.slice(0, 8)}:`,
              err,
            ),
          );
        } catch (err) {
          console.warn(`Failed to read IPC task ${file}:`, err);
          try {
            fs.unlinkSync(filepath);
          } catch {
            /* ignore */
          }
        }
      }

      // Drain trace IPC files from container
      let traceFiles: string[];
      try {
        traceFiles = fs
          .readdirSync(tracesDir)
          .filter((f) => f.endsWith('.json'))
          .sort();
      } catch {
        traceFiles = [];
      }
      for (const file of traceFiles) {
        const filepath = path.join(tracesDir, file);
        try {
          const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
          fs.unlinkSync(filepath);
          if (data.type === 'trace_span_start') {
            startSpan(
              data.traceId,
              data.parentSpanId,
              data.spanType,
              data.name,
              data.input,
            );
          } else if (data.type === 'trace_span_end') {
            endSpan(data.spanId, data.status, data.output, data.error);
          } else if (data.type === 'trace_event') {
            addTraceEvent(
              data.traceId,
              data.spanId,
              data.eventType,
              data.level || 'info',
              data.message,
              data.data,
            );
          }
        } catch (err) {
          console.warn(`Trace file error: ${file}`, err);
          try {
            fs.unlinkSync(filepath);
          } catch {
            /* ignore */
          }
        }
      }
    }, IPC_POLL_MS);
  }

  private async processTask(
    userId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const type = data.type as string;
    console.log(`Processing IPC task for ${userId.slice(0, 8)}: ${type}`);

    // Handle approval requests
    if (
      type === 'approval_request' &&
      ENABLE_APPROVAL_MANAGER &&
      this.onApproval
    ) {
      this.onApproval(
        userId,
        data.requestId as string,
        data.tool as string,
        data.command as string,
        data.description as string,
      );
      return;
    }

    // Handle stream chunks
    if (type === 'stream_chunk' && this.onStream) {
      this.onStream(userId, data.text as string);
      return;
    }

    // Handle canvas updates
    if (type === 'canvas_update' && this.onCanvas) {
      this.onCanvas(
        userId,
        data.component as string,
        data.data,
        data.title as string | undefined,
      );
      return;
    }

    // Handle usage reports
    if (type === 'usage_report') {
      // Will be handled by cost tracker in index.ts
      return;
    }

    // Handle timezone setting
    if (type === 'set_timezone') {
      const tz = data.timezone as string;
      if (!tz) return;
      try {
        Intl.DateTimeFormat(undefined, { timeZone: tz });
      } catch {
        console.warn(`[ipc] Invalid timezone for ${userId.slice(0, 8)}: ${tz}`);
        return;
      }
      updateUserTimezone(userId, tz);
      console.log(`[ipc] Set timezone for ${userId.slice(0, 8)}: ${tz}`);
      return;
    }

    // Handle scheduler IPC (schedule_task, pause_task, resume_task, cancel_task)
    if (handleSchedulerIpc(userId, data)) {
      console.log(
        `Scheduler IPC handled for ${userId.slice(0, 8)}: ${type}`,
      );
      return;
    }

    // ─── Sandbox tasks (create_project, build_project, preview_project, stop_project) ───
    if (this.sandboxManager && ['create_project', 'build_project', 'preview_project', 'stop_project', 'deploy_project', 'wake_project', 'undeploy_project'].includes(type)) {
      const sandboxRequestId = data.requestId as string;
      try {
        let sandboxResult: unknown;
        if (type === 'create_project') {
          sandboxResult = await this.sandboxManager.createProject(
            data.project_name as string,
            (data.description as string) || '',
          );
        } else if (type === 'build_project') {
          sandboxResult = await this.sandboxManager.buildProject(
            data.project_name as string,
            data.prompt as string,
          );
        } else if (type === 'preview_project') {
          const previewResult = await this.sandboxManager.previewProject(
            data.project_name as string,
          ) as { screenshotPath?: string };
          // Copy screenshot into user's group dir so send_message path mapping works
          if (previewResult.screenshotPath && fs.existsSync(previewResult.screenshotPath)) {
            const userGroupDir = path.join(DATA_DIR, 'users', userId, 'group');
            fs.mkdirSync(userGroupDir, { recursive: true });
            const destPath = path.join(userGroupDir, 'preview.png');
            fs.copyFileSync(previewResult.screenshotPath, destPath);
            previewResult.screenshotPath = '/workspace/group/preview.png';
          }
          sandboxResult = previewResult;
        } else if (type === 'stop_project') {
          await this.sandboxManager.stopProject(data.project_name as string);
          sandboxResult = { success: true };
        } else if (type === 'deploy_project') {
          sandboxResult = await this.sandboxManager.deployProject(
            data.project_name as string,
            userId,
          );
        } else if (type === 'wake_project') {
          sandboxResult = await this.sandboxManager.wakeProject(
            data.project_name as string,
            userId,
          );
        } else if (type === 'undeploy_project') {
          sandboxResult = await this.sandboxManager.undeployProject(
            data.project_name as string,
            userId,
          );
        }
        this.writeTaskResponse(userId, sandboxRequestId, sandboxResult);
        console.log(`Sandbox task ${type} completed for ${userId.slice(0, 8)}`);
      } catch (err: any) {
        console.error(`Sandbox task ${type} failed for ${userId.slice(0, 8)}:`, err.message);
        this.writeTaskResponse(userId, sandboxRequestId, { error: err.message });
      }
      return;
    }

    const { handled, result, requestId, resultDir } = await handleTask(
      userId,
      data,
    );
    if (!handled) {
      console.log(`Unhandled IPC task type: ${type}`);
      return;
    }

    if (requestId && result) {
      const dir = path.join(
        DATA_DIR,
        'users',
        userId,
        'ipc',
        resultDir || 'gw_results',
      );
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, `${requestId}.json`),
        JSON.stringify(result),
      );
      console.log(
        `Task result written for ${userId.slice(0, 8)}: ${type} → ${result.success ? 'ok' : 'failed'}`,
      );
    }
  }

  private writeTaskResponse(userId: string, requestId: string, data: unknown): void {
    const dir = path.join(DATA_DIR, 'users', userId, 'ipc', 'tasks');
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `response-${requestId}.json`);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data));
    fs.renameSync(tmpPath, filePath);
  }

  /**
   * Synchronously drain any pending IPC message/task files once.
   * Called on container exit to avoid the race where the poller is
   * stopped before it reads the last batch of files.
   */
  private drainIpcOnce(userId: string): void {
    const messagesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'messages');
    const tasksDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'tasks');

    // Drain messages
    if (this.onIpcMessage) {
      let msgFiles: string[];
      try {
        msgFiles = fs
          .readdirSync(messagesDir)
          .filter((f) => f.endsWith('.json'))
          .sort();
      } catch {
        msgFiles = [];
      }
      for (const file of msgFiles) {
        const filepath = path.join(messagesDir, file);
        try {
          const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
          fs.unlinkSync(filepath);
          if (data.type === 'message' && data.text) {
            console.log(
              `IPC drain send_message for ${userId.slice(0, 8)}: ${data.text.slice(0, 80)}`,
            );
            this.onIpcMessage(
              userId,
              data.text,
              data.filePath,
              data.fileType,
            ).catch((err) =>
              console.error('IPC drain message callback error:', err),
            );
          } else if (data.type === 'consolidate_now') {
            console.log(`[consolidation] IPC trigger for ${userId.slice(0, 8)}`);
            runConsolidation(userId, 'on_demand').catch((e) =>
              console.error(`[consolidation] on_demand failed for ${userId.slice(0, 8)}: ${e}`),
            );
          }
        } catch (err) {
          console.warn(`Failed to drain IPC message ${file}:`, err);
          try { fs.unlinkSync(filepath); } catch { /* ignore */ }
        }
      }
    }

    // Drain tasks
    let taskFiles: string[];
    try {
      taskFiles = fs
        .readdirSync(tasksDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    } catch {
      taskFiles = [];
    }
    for (const file of taskFiles) {
      const filepath = path.join(tasksDir, file);
      try {
        const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
        fs.unlinkSync(filepath);
        this.processTask(userId, data).catch((err) =>
          console.error(`Drain task error for ${userId.slice(0, 8)}:`, err),
        );
      } catch (err) {
        console.warn(`Failed to drain IPC task ${file}:`, err);
        try { fs.unlinkSync(filepath); } catch { /* ignore */ }
      }
    }

    // Drain IPC output (session IDs)
    drainIpcOutput(userId);
  }

  private stopIpcPoller(userId: string): void {
    const state = this.getUser(userId);
    if (state.ipcPollTimer) {
      clearInterval(state.ipcPollTimer);
      state.ipcPollTimer = null;
    }
  }

  private clearTimers(userId: string): void {
    const state = this.getUser(userId);
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
    if (state.hardTimer) {
      clearTimeout(state.hardTimer);
      state.hardTimer = null;
    }
    this.stopIpcPoller(userId);
  }

  isActive(userId: string): boolean {
    return this.getUser(userId).active;
  }
}
