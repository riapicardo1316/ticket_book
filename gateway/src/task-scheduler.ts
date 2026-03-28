import { CronExpressionParser } from 'cron-parser';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';

import { SCHEDULER_POLL_INTERVAL_MS, TIMEZONE } from './config.js';
import { DATA_DIR } from './containers.js';
import {
  createScheduledTask,
  deleteScheduledTask,
  getDueScheduledTasks,
  getScheduledTaskById,
  getScheduledTasksForUser,
  getUserById,
  updateScheduledTask,
} from './db.js';
import type { TaskExecutor } from './task-executor.js';

// ─── Helpers ───

/**
 * Convert a local timestamp from the given IANA timezone to UTC ISO string.
 * Uses built-in Intl.DateTimeFormat — no external dependencies.
 */
function localTimeToUtc(localIso: string, timezone: string): string | null {
  const asUtc = new Date(localIso + 'Z');
  if (isNaN(asUtc.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hour12: false,
  }).formatToParts(asUtc);

  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value || '0';
  const tzTime = new Date(
    Date.UTC(
      +get('year'),
      +get('month') - 1,
      +get('day'),
      +get('hour') === 24 ? 0 : +get('hour'),
      +get('minute'),
      +get('second'),
    ),
  );

  const offsetMs = asUtc.getTime() - tzTime.getTime();
  return new Date(asUtc.getTime() + offsetMs).toISOString();
}

export function computeNextRun(
  scheduleType: string,
  scheduleValue: string,
  timezone?: string,
): string | null {
  const tz = timezone || TIMEZONE;
  const now = new Date();

  if (scheduleType === 'cron') {
    try {
      const cron = CronExpressionParser.parse(scheduleValue, {
        tz,
        currentDate: now,
      });
      return cron.next().toISOString();
    } catch {
      return null;
    }
  }

  if (scheduleType === 'interval') {
    const ms = parseInt(scheduleValue, 10);
    if (isNaN(ms) || ms <= 0) return null;
    return new Date(now.getTime() + ms).toISOString();
  }

  if (scheduleType === 'once') {
    // If timestamp already has a timezone indicator (Z or ±HH:MM), treat as absolute UTC
    const hasTimezone = scheduleValue.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(scheduleValue);
    if (hasTimezone) {
      const date = new Date(scheduleValue);
      if (isNaN(date.getTime())) return null;
      if (date.getTime() <= now.getTime()) {
        console.warn(
          `[scheduler] Rejecting "once" task with past timestamp: ${scheduleValue} (now=${now.toISOString()})`,
        );
        return null;
      }
      return date.toISOString();
    }

    // No timezone indicator — try as local (IST) first, fall back to bare UTC if result is past.
    // This handles models that send UTC without Z (e.g. "13:49:00" meant as UTC, not IST).
    if (tz && tz !== 'UTC') {
      const asLocal = localTimeToUtc(scheduleValue, tz);
      if (asLocal) {
        const localDate = new Date(asLocal);
        if (localDate.getTime() > now.getTime()) {
          return asLocal;
        }
        // Local (IST) interpretation is in the past — retry as bare UTC
        const utcDate = new Date(scheduleValue + 'Z');
        if (!isNaN(utcDate.getTime()) && utcDate.getTime() > now.getTime()) {
          console.warn(
            `[scheduler] Local interpretation of "${scheduleValue}" was past; treating as UTC`,
          );
          return utcDate.toISOString();
        }
      }
    } else {
      const date = new Date(scheduleValue + 'Z');
      if (!isNaN(date.getTime()) && date.getTime() > now.getTime()) {
        return date.toISOString();
      }
    }

    console.warn(
      `[scheduler] Rejecting "once" task with past timestamp: ${scheduleValue} (now=${now.toISOString()})`,
    );
    return null;
  }

  return null;
}

// ─── IPC Handler ───

/**
 * Handle scheduler-related IPC messages from the container.
 * Returns true if the message was consumed (even if invalid), false if not a scheduler type.
 */
export function handleSchedulerIpc(
  userId: string,
  data: Record<string, unknown>,
): boolean {
  const type = data.type as string;

  switch (type) {
    case 'schedule_task': {
      const id = uuidv4();
      const scheduleType = data.schedule_type as string;
      const scheduleValue = data.schedule_value as string;
      const prompt = data.prompt as string;
      const contextMode = (data.context_mode as string) || 'isolated';

      const user = getUserById(userId);
      const tz = user?.timezone || 'UTC';
      const nextRun = computeNextRun(scheduleType, scheduleValue, tz);
      if (!nextRun) {
        console.warn(
          `[scheduler] Invalid schedule for user ${userId.slice(0, 8)}: ${scheduleType} / ${scheduleValue}`,
        );
        // Write failure back so the container doesn't hang waiting
        const requestId = data.requestId as string | undefined;
        if (requestId) {
          const resultsDir = path.join(
            DATA_DIR,
            'users',
            userId,
            'ipc',
            'gw_results',
          );
          fs.mkdirSync(resultsDir, { recursive: true });
          fs.writeFileSync(
            path.join(resultsDir, `${requestId}.json`),
            JSON.stringify({
              success: false,
              message: `Invalid schedule: ${scheduleType} / ${scheduleValue}`,
            }),
          );
        }
        return true; // consumed but invalid
      }

      // Prevent duplicate tasks: reject if user already has an active task
      // with the same schedule_type + schedule_value
      const existingTasks = getScheduledTasksForUser(userId);
      const isDuplicate = existingTasks.some(
        (t) =>
          t.status === 'active' &&
          t.schedule_type === scheduleType &&
          t.schedule_value === scheduleValue,
      );
      if (isDuplicate) {
        console.warn(
          `[scheduler] Rejected duplicate task for user ${userId.slice(0, 8)}: ` +
            `active task with ${scheduleType}/${scheduleValue} already exists`,
        );
        return true;
      }

      createScheduledTask({
        id,
        user_id: userId,
        prompt,
        schedule_type: scheduleType,
        schedule_value: scheduleValue,
        context_mode: contextMode,
        next_run: nextRun,
        last_run: null,
        last_result: null,
        status: 'active',
        created_at: new Date().toISOString(),
        execution_status: 'idle',
        dispatched_at: null,
        attempt_count: 0,
      });

      console.log(
        `[scheduler] Created task ${id.slice(0, 8)} for user ${userId.slice(0, 8)}: ${scheduleType} / ${scheduleValue}, next_run=${nextRun}`,
      );

      // Write snapshot so container can read current tasks
      writeTasksSnapshot(userId);

      // Write the real task ID back to the container so the agent can
      // reference it later for cancel/pause/resume operations.
      const requestId = data.requestId as string | undefined;
      if (requestId) {
        const resultsDir = path.join(
          DATA_DIR,
          'users',
          userId,
          'ipc',
          'gw_results',
        );
        fs.mkdirSync(resultsDir, { recursive: true });
        fs.writeFileSync(
          path.join(resultsDir, `${requestId}.json`),
          JSON.stringify({
            success: true,
            message: `Task created with id ${id}`,
            data: { taskId: id, nextRun },
          }),
        );
      }

      return true;
    }

    case 'pause_task': {
      const taskId = data.taskId as string;
      const task = getScheduledTaskById(taskId);
      if (!task || task.user_id !== userId) {
        console.warn(
          `[scheduler] Pause failed — task ${taskId} not found or not owned by ${userId.slice(0, 8)}`,
        );
        return true;
      }
      updateScheduledTask(taskId, { status: 'paused' });
      console.log(`[scheduler] Paused task ${taskId.slice(0, 8)}`);
      writeTasksSnapshot(userId);
      return true;
    }

    case 'resume_task': {
      const taskId = data.taskId as string;
      const task = getScheduledTaskById(taskId);
      if (!task || task.user_id !== userId) {
        console.warn(
          `[scheduler] Resume failed — task ${taskId} not found or not owned by ${userId.slice(0, 8)}`,
        );
        return true;
      }
      // Recompute next_run from now
      const user = getUserById(userId);
      const tz = user?.timezone || 'UTC';
      const nextRun = computeNextRun(task.schedule_type, task.schedule_value, tz);
      updateScheduledTask(taskId, { status: 'active', next_run: nextRun, attempt_count: 0 });
      console.log(
        `[scheduler] Resumed task ${taskId.slice(0, 8)}, next_run=${nextRun}`,
      );
      writeTasksSnapshot(userId);
      return true;
    }

    case 'cancel_task': {
      const taskId = data.taskId as string;
      const task = getScheduledTaskById(taskId);
      if (!task || task.user_id !== userId) {
        console.warn(
          `[scheduler] Cancel failed — task ${taskId} not found or not owned by ${userId.slice(0, 8)}`,
        );
        return true;
      }
      deleteScheduledTask(taskId);
      console.log(`[scheduler] Cancelled task ${taskId.slice(0, 8)}`);
      writeTasksSnapshot(userId);
      return true;
    }

    default:
      return false;
  }
}

// ─── Snapshot Writer ───

/**
 * Write current_tasks.json for a user so the container's list_tasks tool
 * can read it. Format matches what the container expects.
 */
export function writeTasksSnapshot(userId: string): void {
  const tasks = getScheduledTasksForUser(userId);
  const ipcDir = path.join(DATA_DIR, 'users', userId, 'ipc');
  fs.mkdirSync(ipcDir, { recursive: true });

  const snapshot = tasks.map((t) => ({
    id: t.id,
    prompt: t.prompt,
    schedule_type: t.schedule_type,
    schedule_value: t.schedule_value,
    status: t.status,
    next_run: t.next_run,
    context_mode: t.context_mode,
  }));

  const filepath = path.join(ipcDir, 'current_tasks.json');
  const tempPath = `${filepath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2));
  fs.renameSync(tempPath, filepath);
}

// ─── Scheduler Loop ───

export function startTaskScheduler(executor: TaskExecutor): void {
  console.log(
    `[scheduler] Starting task scheduler (poll every ${SCHEDULER_POLL_INTERVAL_MS}ms, tz=${TIMEZONE})`,
  );

  const loop = async () => {
    try {
      const dueTasks = getDueScheduledTasks();

      if (dueTasks.length > 0) {
        console.log(`[scheduler] ${dueTasks.length} task(s) due`);
      }

      for (const task of dueTasks) {
        const current = getScheduledTaskById(task.id);
        if (!current || current.status !== 'active') continue;

        // Access gate — skip tasks for suspended users (zero model cost)
        const taskUser = getUserById(current.user_id);
        if (taskUser?.suspended_at) {
          console.log(
            `[access-gate] SKIPPED task ${current.id.slice(0, 8)} for suspended user ${current.user_id.slice(0, 8)}`,
          );
          continue;
        }

        executor.dispatch(current);
      }
    } catch (err) {
      console.error('[scheduler] Error in scheduler loop:', err);
    }

    setTimeout(loop, SCHEDULER_POLL_INTERVAL_MS);
  };

  loop();
}
