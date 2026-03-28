import fs from 'fs';
import path from 'path';
import { CONTAINER_TIMEOUT_MS } from './config.js';
import {
  spawnContainer,
  OUTPUT_START_MARKER,
  OUTPUT_END_MARKER,
  DATA_DIR,
  drainIpcOutput,
  type ContainerOutput,
} from './containers.js';
import {
  claimTask,
  setTaskRunning,
  completeTask,
  failTask,
  getScheduledTaskById,
  getStaleDispatchedTasks,
  getUserById,
  logScheduledTaskRun,
  resetAllDispatchedTasks,
  type GatewayScheduledTask,
} from './db.js';
import { computeNextRun, writeTasksSnapshot } from './task-scheduler.js';
import { createTrace, endTrace, startSpan, endSpan, addTraceEvent } from './trace.js';

interface TaskExecutorOptions {
  maxConcurrent: number;
  maxAttempts: number;
  onSendResult: (userId: string, text: string) => Promise<void>;
  onIpcMessage?: (userId: string, text: string, filePath?: string, fileType?: string) => Promise<void>;
  onTaskIpc?: (userId: string, data: Record<string, unknown>) => Promise<void>;
}

interface InFlightTask {
  taskId: string;
  userId: string;
  containerName: string;
  startTime: number;
  traceId: string | null;
  spanId: string | null;
  ipcPollTimer: ReturnType<typeof setInterval> | null;
}

const WATCHDOG_INTERVAL_MS = 5 * 60 * 1000;
const CLOSE_DELAY_MS = 10_000;

export class TaskExecutor {
  private inFlight = new Map<string, InFlightTask>();
  private queue: GatewayScheduledTask[] = [];
  private maxConcurrent: number;
  private maxAttempts: number;
  private onSendResult: (userId: string, text: string) => Promise<void>;
  private onIpcMessage?: (userId: string, text: string, filePath?: string, fileType?: string) => Promise<void>;
  private onTaskIpc?: (userId: string, data: Record<string, unknown>) => Promise<void>;

  constructor(options: TaskExecutorOptions) {
    this.maxConcurrent = options.maxConcurrent;
    this.maxAttempts = options.maxAttempts;
    this.onSendResult = options.onSendResult;
    this.onIpcMessage = options.onIpcMessage;
    this.onTaskIpc = options.onTaskIpc;
  }

  dispatch(task: GatewayScheduledTask): void {
    if (!claimTask(task.id)) {
      console.warn(`[executor] Task ${task.id.slice(0, 8)} already claimed, skipping`);
      return;
    }
    this.queue.push(task);
    this.executeNext();
  }

  recoverOnStartup(): void {
    const count = resetAllDispatchedTasks();
    if (count > 0) console.log(`[executor] Reset ${count} dispatched task(s) on startup`);
    this.inFlight.clear();
    this.queue = [];
  }

  startWatchdog(): void {
    console.log(
      `[executor] Watchdog started (interval=${WATCHDOG_INTERVAL_MS}ms, timeout=${CONTAINER_TIMEOUT_MS}ms)`,
    );
    setInterval(() => {
      const cutoff = new Date(Date.now() - CONTAINER_TIMEOUT_MS).toISOString();
      const stale = getStaleDispatchedTasks(cutoff);
      for (const task of stale) {
        const flight = this.inFlight.get(task.id);
        if (flight) {
          endSpan(flight.spanId, 'error', undefined, 'Watchdog timeout');
          endTrace(flight.traceId, 'timeout', { error: 'Watchdog timeout' });
          this.inFlight.delete(task.id);
        }
        try {
          logScheduledTaskRun({
            task_id: task.id,
            run_at: new Date().toISOString(),
            duration_ms: CONTAINER_TIMEOUT_MS,
            status: 'error',
            result: null,
            error: 'Watchdog timeout',
          });
        } catch (err) {
          console.warn(`[executor] Failed to log watchdog timeout for task ${task.id.slice(0, 8)}:`, err);
        }
        failTask(task.id, 'Watchdog timeout', this.maxAttempts);
        console.warn(`[executor] Watchdog timed out task ${task.id.slice(0, 8)}`);
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  private executeNext(): void {
    if (this.inFlight.size >= this.maxConcurrent) return;
    const task = this.queue.shift();
    if (!task) return;

    // Re-check: task may have been paused while queued
    const current = getScheduledTaskById(task.id);
    if (!current || current.status !== 'active') {
      console.log(`[executor] Task ${task.id.slice(0, 8)} no longer active, skipping`);
      this.executeNext();
      return;
    }

    setTaskRunning(task.id);
    writeTasksSnapshot(task.user_id);

    const traceId = createTrace(task.user_id, 'scheduled_task', task.prompt);
    const spanId = startSpan(traceId, null, 'gateway', 'task_execution');

    const result = spawnContainer(task.user_id, task.prompt, {
      isScheduledTask: true,
      traceId: traceId ?? undefined,
      containerSpanId: spanId ?? undefined,
    });

    if (!result) {
      console.error(`[executor] Failed to spawn container for task ${task.id.slice(0, 8)}`);
      endSpan(spanId, 'error', undefined, 'Failed to spawn container');
      endTrace(traceId, 'error', { error: 'Failed to spawn container' });
      logScheduledTaskRun({
        task_id: task.id,
        run_at: new Date().toISOString(),
        duration_ms: 0,
        status: 'error',
        result: null,
        error: 'Failed to spawn container',
      });
      failTask(task.id, 'Failed to spawn container', this.maxAttempts);
      this.executeNext();
      return;
    }

    this.inFlight.set(task.id, {
      taskId: task.id,
      userId: task.user_id,
      containerName: result.containerName,
      startTime: Date.now(),
      traceId,
      spanId,
      ipcPollTimer: null,
    });

    this.startIpcPoller(task.id, task.user_id);

    let parseBuffer = '';
    let resultText = '';
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    result.process.stdout!.on('data', (data: Buffer) => {
      parseBuffer += data.toString();

      let startIdx: number;
      while ((startIdx = parseBuffer.indexOf(OUTPUT_START_MARKER)) !== -1) {
        const endIdx = parseBuffer.indexOf(OUTPUT_END_MARKER, startIdx);
        if (endIdx === -1) break;

        const jsonStr = parseBuffer
          .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
          .trim();
        parseBuffer = parseBuffer.slice(endIdx + OUTPUT_END_MARKER.length);

        try {
          const output: ContainerOutput = JSON.parse(jsonStr);
          if (output.result) {
            const cleaned = output.result.replace(/<internal>[\s\S]*?<\/internal>/g, '').trim();
            if (cleaned) {
              resultText = cleaned;
              this.onSendResult(task.user_id, cleaned).catch((err) =>
                console.error(`[executor] onSendResult error:`, err),
              );
            }
            // Schedule close on ANY result (even internal-only with no visible output).
            // Tasks are single-turn — once the agent produces a result, we're done.
            if (!closeTimer) {
              closeTimer = setTimeout(() => {
                result.process.stdin?.end();
              }, CLOSE_DELAY_MS);
            }
          }
        } catch {
          console.warn(
            `[executor] Failed to parse output for task ${task.id.slice(0, 8)}:`,
            jsonStr.slice(0, 200),
          );
        }
      }
    });

    result.process.stderr!.on('data', (data: Buffer) => {
      const lines = data.toString().trim().split('\n');
      for (const line of lines) {
        if (line) console.log(`[executor:${task.user_id.slice(0, 8)}] ${line}`);
      }
    });

    result.process.on('close', (code) => {
      if (closeTimer) clearTimeout(closeTimer);
      this.onContainerExit(task, code ?? 1, resultText);
    });

    result.process.on('error', (err) => {
      if (closeTimer) clearTimeout(closeTimer);
      console.error(`[executor] Container error for task ${task.id.slice(0, 8)}:`, err);
      this.onContainerExit(task, 1, resultText);
    });
  }

  private onContainerExit(
    task: GatewayScheduledTask,
    code: number,
    resultText: string,
  ): void {
    this.stopIpcPoller(task.id);
    const flight = this.inFlight.get(task.id);
    const durationMs = flight ? Date.now() - flight.startTime : 0;
    const outcome = code === 0 ? 'success' : 'error';

    if (flight) {
      endSpan(flight.spanId, outcome, undefined, code !== 0 ? `exit code ${code}` : undefined);
      endTrace(flight.traceId, code === 0 ? 'success' : 'error',
        code !== 0 ? { error: `Container exited with code ${code}` } : undefined);
      this.inFlight.delete(task.id);
    }

    const user = getUserById(task.user_id);
    const tz = user?.timezone || 'UTC';
    const nextRun = computeNextRun(task.schedule_type, task.schedule_value, tz);

    if (code === 0) {
      completeTask(task.id, nextRun, resultText || 'completed');
      console.log(
        `[executor] Task ${task.id.slice(0, 8)} completed (${durationMs}ms), next_run=${nextRun ?? 'none'}`,
      );
    } else {
      failTask(task.id, `Container exited with code ${code}`, this.maxAttempts, nextRun);
      console.warn(
        `[executor] Task ${task.id.slice(0, 8)} failed (code=${code}, ${durationMs}ms), next_run=${nextRun ?? 'none'}`,
      );
    }

    try {
      logScheduledTaskRun({
        task_id: task.id,
        run_at: new Date().toISOString(),
        duration_ms: durationMs,
        status: outcome,
        result: resultText || null,
        error: code !== 0 ? `exit code ${code}` : null,
      });
    } catch (err) {
      // Task may have been cancelled (deleted) while container was running —
      // FOREIGN KEY constraint on task_id would fail. Log and continue.
      console.warn(`[executor] Failed to log run for task ${task.id.slice(0, 8)}:`, err);
    }

    this.executeNext();
  }

  private startIpcPoller(taskId: string, userId: string): void {
    const flight = this.inFlight.get(taskId);
    if (!flight || flight.ipcPollTimer) return;

    const messagesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'messages');
    const tasksDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'tasks');
    const tracesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'traces');

    console.log(`[executor] Starting IPC poller for task ${taskId.slice(0, 8)} (user ${userId.slice(0, 8)})`);

    flight.ipcPollTimer = setInterval(() => {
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
            const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
            fs.unlinkSync(filepath);
            if (data.type === 'message' && data.text) {
              console.log(
                `[executor] IPC send_message for user ${userId.slice(0, 8)}: ${data.text.slice(0, 80)}`,
              );
              this.onIpcMessage(userId, data.text, data.filePath, data.fileType).catch((err) =>
                console.error(`[executor] IPC message callback error:`, err),
              );
            }
          } catch (err) {
            console.warn(`[executor] Failed to process IPC message ${file}:`, err);
            try {
              fs.unlinkSync(filepath);
            } catch {
              /* ignore */
            }
          }
        }
      }

      // Drain IPC output files (session IDs written by container)
      drainIpcOutput(userId);

      // Poll IPC tasks (schedule_task, set_timezone, etc.)
      if (this.onTaskIpc) {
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
            this.onTaskIpc(userId, data).catch((err) =>
              console.error(`[executor] Task IPC processing error for ${userId.slice(0, 8)}:`, err),
            );
          } catch (err) {
            console.warn(`[executor] Failed to read IPC task ${file}:`, err);
            try {
              fs.unlinkSync(filepath);
            } catch {
              /* ignore */
            }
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
          console.warn(`[executor] Trace file error: ${file}`, err);
          try {
            fs.unlinkSync(filepath);
          } catch {
            /* ignore */
          }
        }
      }
    }, 500);
  }

  private stopIpcPoller(taskId: string): void {
    const flight = this.inFlight.get(taskId);
    if (!flight || !flight.ipcPollTimer) return;

    clearInterval(flight.ipcPollTimer);
    flight.ipcPollTimer = null;

    const userId = flight.userId;
    console.log(`[executor] Stopping IPC poller for task ${taskId.slice(0, 8)} (user ${userId.slice(0, 8)})`);

    // Final drain of all IPC dirs — files may have been written between the last poll and container exit
    const messagesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'messages');
    const tasksDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'tasks');
    const tracesDir = path.join(DATA_DIR, 'users', userId, 'ipc', 'traces');

    // Drain messages
    if (this.onIpcMessage) {
      let msgFiles: string[];
      try {
        msgFiles = fs.readdirSync(messagesDir).filter((f) => f.endsWith('.json')).sort();
      } catch {
        msgFiles = [];
      }
      for (const file of msgFiles) {
        const filepath = path.join(messagesDir, file);
        try {
          const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
          fs.unlinkSync(filepath);
          if (data.type === 'message' && data.text) {
            this.onIpcMessage(userId, data.text, data.filePath, data.fileType).catch((err) =>
              console.error(`[executor] IPC message callback error (drain):`, err),
            );
          }
        } catch {
          try { fs.unlinkSync(filepath); } catch { /* ignore */ }
        }
      }
    }

    // Drain IPC output
    drainIpcOutput(userId);

    // Drain tasks
    if (this.onTaskIpc) {
      let taskFiles: string[];
      try {
        taskFiles = fs.readdirSync(tasksDir).filter((f) => f.endsWith('.json')).sort();
      } catch {
        taskFiles = [];
      }
      for (const file of taskFiles) {
        const filepath = path.join(tasksDir, file);
        try {
          const data = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
          fs.unlinkSync(filepath);
          this.onTaskIpc(userId, data).catch((err) =>
            console.error(`[executor] Task IPC processing error (drain):`, err),
          );
        } catch {
          try { fs.unlinkSync(filepath); } catch { /* ignore */ }
        }
      }
    }

    // Drain traces
    let traceFiles: string[];
    try {
      traceFiles = fs.readdirSync(tracesDir).filter((f) => f.endsWith('.json')).sort();
    } catch {
      traceFiles = [];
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
      } catch {
        try { fs.unlinkSync(filepath); } catch { /* ignore */ }
      }
    }
  }

}
