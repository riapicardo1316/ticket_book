import { GATEWAY_PORT } from './config.js';
import {
  ENABLE_CHANNEL_MANAGER,
  ENABLE_PLUGINS,
  ENABLE_APPROVAL_MANAGER,
  ENABLE_RATE_LIMITING,
  ENABLE_COST_TRACKING,
  ENABLE_CREDIT_GATE,
  ENABLE_VOICE,
  ENABLE_STREAMING,
  ENABLE_CANVAS,
} from './config.js';
import {
  initDatabase,
  getUserByTelegramId,
  getUserById,
  getUserByChannelId,
  linkUserChannel,
  updateUserTimezone,
} from './db.js';
import { startApi } from './api.js';
import {
  startBot,
  setOnMessageCallback,
  sendTelegramMessage,
  sendTelegramFile,
} from './bot.js';
import {
  forwardToContainer,
  initRouter,
  routeOutbound,
  routeOutboundFile,
} from './router.js';
import {
  cleanupStaleContainers,
  drainIpcOutput,
  transitionFromOnboarding,
  findRunningContainers,
  migrateStaleClaudeMds,
  DATA_DIR,
} from './containers.js';
import { UserQueue } from './user-queue.js';
import path from 'path';
import { X_BOT_USER_ID } from './config.js';
import { startXScheduler, handleXBotIpcMessage } from './x-scheduler.js';
import { startTaskScheduler, handleSchedulerIpc } from './task-scheduler.js';
import { TaskExecutor } from './task-executor.js';
import { startContainerReaper } from './container-reaper.js';
import { initTraceDb, startTraceCleanup, getTraceDb } from './trace.js';
import { startMonitorBot } from './monitor-bot.js';
import { checkRateLimit } from './rate-limiter.js';
import { isDuplicate } from './dedup.js';
import { watchConfig } from './hot-reload.js';
import { startOAuthRefresh } from './oauth-refresh.js';
import { checkAutoReply } from './auto-reply.js';
import type { ChannelManager } from './channels/index.js';
import { runUploadsCleanup } from './uploads-manager.js';
import { startPeriodicConsolidation } from './memory/consolidation.js';
import { checkAccessGate } from './access-gate.js';

/** Strip <internal>...</internal> thinking tags from agent output */
function stripInternalTags(text: string): string {
  return text.replace(/<internal>[\s\S]*?<\/internal>\s*/g, '').trim();
}

async function main(): Promise<void> {
  console.log(`Gateway starting on port ${GATEWAY_PORT}...`);
  cleanupStaleContainers();
  initDatabase();
  migrateStaleClaudeMds();

  // Uploads TTL cleanup — run on startup and every 24 hours
  runUploadsCleanup(DATA_DIR, 7);
  setInterval(() => runUploadsCleanup(DATA_DIR, 7), 24 * 60 * 60 * 1000);

  // Initialize trace observability (feature-flagged, fire-and-forget)
  try {
    initTraceDb();
    startTraceCleanup();
  } catch (err) {
    console.warn('Trace observability init failed (non-fatal):', err);
  }

  // Load plugins (feature-flagged)
  if (ENABLE_PLUGINS) {
    try {
      const { loadPlugins } = await import('./plugins/loader.js');
      await loadPlugins();
    } catch (err) {
      console.warn('Plugin loading failed (non-fatal):', err);
    }
  }

  // Channel manager (feature-flagged)
  let channelManager: ChannelManager | null = null;
  if (ENABLE_CHANNEL_MANAGER) {
    try {
      const { ChannelManager: CM } = await import('./channels/index.js');
      channelManager = new CM();
      // Trigger adapter auto-registration by importing the barrel
      await import('./channels/index.js');
      channelManager.registerFromRegistry();
      console.log('ChannelManager initialized');
    } catch (err) {
      console.warn('ChannelManager init failed (non-fatal):', err);
      channelManager = null;
    }
  }

  // Approval manager setup (lazy import)
  let createApprovalRequest:
    | ((
        userId: string,
        requestId: string,
        tool: string,
        command: string,
        description: string,
      ) => { message: string })
    | null = null;
  let handleApprovalResponse:
    | ((userId: string, text: string) => boolean)
    | null = null;
  if (ENABLE_APPROVAL_MANAGER) {
    try {
      const approvals = await import('./approvals/approval-manager.js');
      createApprovalRequest = approvals.createApprovalRequest;
      handleApprovalResponse = approvals.handleApprovalResponse;
    } catch (err) {
      console.warn('Approval manager failed to load (non-fatal):', err);
    }
  }

  // Cost tracker (lazy import)
  let recordUsage:
    | ((
        userId: string,
        sessionId: string | undefined,
        tokensIn: number,
        tokensOut: number,
        model: string,
      ) => void)
    | null = null;
  if (ENABLE_COST_TRACKING) {
    try {
      const costTracker = await import('./cost-tracker.js');
      recordUsage = costTracker.recordUsage;
      await costTracker.initPriceCache();
    } catch (err) {
      console.warn('Cost tracker failed to load (non-fatal):', err);
    }
  }

  // Credit gate (lazy import)
  let creditGate: { checkCredit: (userId: string) => { allowed: boolean; message?: string } } | null = null;
  if (ENABLE_CREDIT_GATE) {
    try {
      creditGate = await import('./credit-gate.js');
    } catch (err) {
      console.warn('Credit gate failed to load (non-fatal):', err);
    }
  }

  // Canvas push (lazy import)
  let pushCanvas:
    | ((
        userId: string,
        update: { component: string; data: unknown; title?: string },
      ) => void)
    | null = null;
  if (ENABLE_CANVAS) {
    try {
      const canvas = await import('./canvas/canvas-server.js');
      pushCanvas = canvas.pushCanvas;
    } catch (err) {
      console.warn('Canvas server failed to load (non-fatal):', err);
    }
  }

  // Streaming (lazy import)
  let streamModule: {
    appendToStream: (userId: string, chunk: string) => void;
  } | null = null;
  if (ENABLE_STREAMING) {
    try {
      streamModule = await import('./streaming.js');
    } catch (err) {
      console.warn('Streaming module failed to load (non-fatal):', err);
    }
  }

  // Create UserQueue with channel-aware output callback
  const userQueue = new UserQueue(async (userId, output) => {
    // X bot container output — ignore (tweets come via IPC send_message)
    if (userId === X_BOT_USER_ID) return;

    const user = getUserById(userId);
    if (!user?.telegram_user_id) return;

    const channelType = userQueue.getChannelType(userId);

    if (output.status === 'error' && output.error) {
      if (channelManager && channelType !== 'telegram') {
        await routeOutbound(
          channelType,
          user.telegram_user_id,
          `Sorry, something went wrong: ${output.error}`,
        );
      } else {
        await sendTelegramMessage(
          user.telegram_user_id,
          `Sorry, something went wrong: ${output.error}`,
        );
      }
    } else if (output.result) {
      const cleaned = stripInternalTags(output.result);
      if (cleaned) {
        if (channelManager && channelType !== 'telegram') {
          await routeOutbound(channelType, user.telegram_user_id, cleaned);
        } else {
          await sendTelegramMessage(user.telegram_user_id, cleaned);
        }
      }
    }
  });

  // Forward IPC send_message calls from containers
  userQueue.setIpcMessageCallback(
    async (userId, text, filePath?, fileType?) => {
      // X bot messages → enqueue as tweets
      if (handleXBotIpcMessage(userId, text)) return;

      // Admin instruction — silently drop IPC messages (only final output matters)
      const adminTraceId = userQueue.getTraceId(userId);
      if (adminTraceId) {
        const traceDb = getTraceDb();
        if (traceDb) {
          try {
            const trace = traceDb.prepare('SELECT trigger_type FROM traces WHERE trace_id = ?').get(adminTraceId) as { trigger_type: string } | undefined;
            if (trace?.trigger_type === 'admin_instruction') {
              console.log(`[admin-instruct] Dropping IPC message for admin trace ${adminTraceId.slice(0, 12)}`);
              return;
            }
          } catch { /* ignore */ }
        }
      }

      // All other users → forward via channel-aware routing
      const user = getUserById(userId);
      if (!user?.telegram_user_id) return;

      const channelType = userQueue.getChannelType(userId);

      if (filePath) {
        const hostPath = filePath.replace(
          '/workspace/group/',
          path.join(DATA_DIR, 'users', userId, 'group') + '/',
        );
        if (channelManager && channelType !== 'telegram') {
          await routeOutboundFile(
            channelType,
            user.telegram_user_id,
            hostPath,
            (fileType as 'photo' | 'document') || 'document',
            text,
          );
        } else {
          await sendTelegramFile(
            user.telegram_user_id,
            hostPath,
            fileType || 'document',
            text,
          );
        }
      } else {
        if (channelManager && channelType !== 'telegram') {
          await routeOutbound(channelType, user.telegram_user_id, text);
        } else {
          await sendTelegramMessage(user.telegram_user_id, text);
        }
      }
    },
  );

  // Wire approval requests from containers
  if (ENABLE_APPROVAL_MANAGER && createApprovalRequest) {
    const approvalFn = createApprovalRequest;
    userQueue.setApprovalCallback(
      (userId, requestId, tool, command, description) => {
        const { message } = approvalFn(
          userId,
          requestId,
          tool,
          command,
          description,
        );
        const user = getUserById(userId);
        if (user?.telegram_user_id) {
          sendTelegramMessage(user.telegram_user_id, message).catch((err) =>
            console.error('Failed to send approval request:', err),
          );
        }
      },
    );
  }

  // Wire stream chunks from containers
  if (ENABLE_STREAMING && streamModule) {
    const sm = streamModule;
    userQueue.setStreamCallback((userId, chunk) => {
      sm.appendToStream(userId, chunk);
    });
  }

  // Wire canvas updates from containers
  if (ENABLE_CANVAS && pushCanvas) {
    const pc = pushCanvas;
    userQueue.setCanvasCallback((userId, component, data, title) => {
      pc(userId, { component, data, title });
    });
  }

  // BuilderClient (remote builder EC2) — feature-flagged via BUILDER_API_URL
  if (process.env.BUILDER_API_URL) {
    try {
      const { BuilderClient } = await import('./builder-client.js');
      const client = new BuilderClient(
        process.env.BUILDER_API_URL,
        process.env.BUILDER_API_TOKEN || '',
      );
      userQueue.setSandboxManager(client);
      console.log(`BuilderClient initialized → ${process.env.BUILDER_API_URL}`);
    } catch (err) {
      console.warn('BuilderClient init failed (non-fatal):', err);
      console.warn('Sandbox tools (create_project, build_project, etc.) will not be available');
    }
  }

  initRouter(userQueue, channelManager);
  startApi(userQueue, channelManager);

  // ─── Channel startup: dual-path ───
  if (ENABLE_CHANNEL_MANAGER && channelManager) {
    // Set unified inbound callback on channel manager
    channelManager.setInboundCallback(async (msg) => {
      // Look up user by channel type + channel user ID
      let user = getUserByChannelId(msg.channelType, msg.channelUserId);

      // For Telegram, also try the telegram_user_id field directly
      if (!user && msg.channelType === 'telegram') {
        user = getUserByTelegramId(msg.channelUserId);
      }

      if (!user) {
        console.log(
          `No user linked for ${msg.channelType}:${msg.channelUserId}`,
        );
        return;
      }

      // Access gate — block suspended users before any processing
      const gate = checkAccessGate(user);
      if (!gate.allowed) {
        await routeOutbound(msg.channelType, msg.channelUserId, gate.message);
        return;
      }

      // Check approval response first
      if (handleApprovalResponse && handleApprovalResponse(user.id, msg.text)) {
        return;
      }

      // Auto-reply check
      const autoReply = checkAutoReply(user.id, msg.text);
      if (autoReply) {
        await routeOutbound(msg.channelType, msg.channelUserId, autoReply);
        return;
      }

      // Rate limiting
      if (ENABLE_RATE_LIMITING) {
        const rateResult = checkRateLimit(user.id);
        if (!rateResult.allowed) {
          await routeOutbound(
            msg.channelType,
            msg.channelUserId,
            `Rate limited. Try again in ${Math.ceil((rateResult.retryAfterMs || 0) / 1000)}s.`,
          );
          return;
        }
      }

      // Credit gate
      if (ENABLE_CREDIT_GATE && creditGate) {
        const creditResult = creditGate.checkCredit(user.id);
        if (!creditResult.allowed) {
          await routeOutbound(msg.channelType, msg.channelUserId, creditResult.message!);
          return;
        }
      }

      // Deduplication
      if (isDuplicate(user.id, msg.text)) {
        console.log(`Duplicate message dropped for ${user.id.slice(0, 8)}`);
        return;
      }

      forwardToContainer(user, msg.text, msg.channelType).catch((err) => {
        console.error('Failed to forward message:', err);
      });
    });

    // Connect all channel adapters
    try {
      await channelManager.connectAll();
    } catch (err) {
      console.warn('Some channel adapters failed to connect:', err);
    }

    // Start health monitor
    try {
      const { startHealthMonitor } = await import('./health.js');
      startHealthMonitor(channelManager);
    } catch (err) {
      console.warn('Health monitor failed to start (non-fatal):', err);
    }
  } else {
    // Legacy path: direct Telegram bot (zero change for existing 7 users)
    try {
      await startBot();
    } catch (err) {
      console.warn('Telegram bot failed to start:', err);
      console.warn('Telegram onboarding will not be available');
    }

    // Wire Telegram message forwarding (legacy path)
    setOnMessageCallback((_userId, telegramUserId, text) => {
      const user = getUserByTelegramId(telegramUserId);
      if (!user) return;

      // Access gate — block suspended users before any processing
      const gate = checkAccessGate(user);
      if (!gate.allowed) {
        sendTelegramMessage(telegramUserId, gate.message).catch((err) =>
          console.error('[access-gate] Reply failed:', err)
        );
        return;
      }

      // Check approval response first
      if (handleApprovalResponse && handleApprovalResponse(user.id, text)) {
        return;
      }

      // Auto-reply check
      const autoReply = checkAutoReply(user.id, text);
      if (autoReply) {
        sendTelegramMessage(telegramUserId, autoReply).catch((err) =>
          console.error('Auto-reply send failed:', err),
        );
        return;
      }

      // Rate limiting
      if (ENABLE_RATE_LIMITING) {
        const rateResult = checkRateLimit(user.id);
        if (!rateResult.allowed) {
          sendTelegramMessage(
            telegramUserId,
            `Rate limited. Try again in ${Math.ceil((rateResult.retryAfterMs || 0) / 1000)}s.`,
          ).catch((err) => console.error('Rate limit message failed:', err));
          return;
        }
      }

      // Credit gate
      if (ENABLE_CREDIT_GATE && creditGate) {
        const creditResult = creditGate.checkCredit(user.id);
        if (!creditResult.allowed) {
          sendTelegramMessage(telegramUserId, creditResult.message!).catch(
            (err) => console.error('Credit gate message failed:', err),
          );
          return;
        }
      }

      // Deduplication
      if (isDuplicate(user.id, text)) {
        console.log(`Duplicate message dropped for ${user.id.slice(0, 8)}`);
        return;
      }

      forwardToContainer(user, text).catch((err) => {
        console.error('Failed to forward message:', err);
      });
    });
  }

  // Start X bot scheduler
  await startXScheduler(userQueue);

  // Task execution engine — dedicated containers for scheduled tasks
  const taskExecutor = new TaskExecutor({
    maxConcurrent: parseInt(process.env.MAX_TASK_CONTAINERS || '3', 10),
    maxAttempts: parseInt(process.env.MAX_TASK_ATTEMPTS || '3', 10),
    onSendResult: async (userId, text) => {
      const user = getUserById(userId);
      if (!user?.telegram_user_id) return;
      if (channelManager) {
        await routeOutbound('telegram', user.telegram_user_id, text);
      } else {
        await sendTelegramMessage(user.telegram_user_id, text);
      }
    },
    onIpcMessage: async (userId, text, filePath, fileType) => {
      const user = getUserById(userId);
      if (!user?.telegram_user_id) return;
      if (filePath) {
        const hostPath = filePath.replace(
          '/workspace/group/',
          path.join(DATA_DIR, 'users', userId, 'group') + '/',
        );
        await sendTelegramFile(user.telegram_user_id, hostPath, fileType || 'document', text);
      } else {
        await sendTelegramMessage(user.telegram_user_id, text);
      }
    },
    onTaskIpc: async (userId, data) => {
      const type = data.type as string;
      // Handle timezone setting
      if (type === 'set_timezone') {
        const tz = data.timezone as string;
        if (!tz) return;
        try { Intl.DateTimeFormat(undefined, { timeZone: tz }); } catch { return; }
        updateUserTimezone(userId, tz);
        console.log(`[executor] Set timezone for ${userId.slice(0, 8)}: ${tz}`);
        return;
      }
      // Handle scheduler IPC (schedule_task, pause_task, resume_task, cancel_task)
      if (handleSchedulerIpc(userId, data)) return;
      console.log(`[executor] Unhandled IPC task type: ${type}`);
    },
  });
  taskExecutor.recoverOnStartup();
  taskExecutor.startWatchdog();

  // Start task scheduler with TaskExecutor (not UserQueue)
  startTaskScheduler(taskExecutor);

  // Start container reaper for zombie cleanup
  startContainerReaper();

  // Start periodic consolidation check (every 6 hours)
  startPeriodicConsolidation();

  // Start SafeSurf monitor bot (separate Telegram bot, separate token — does NOT affect Synth or X-bot)
  try {
    await startMonitorBot();
  } catch (err) {
    console.warn('Monitor bot failed to start (non-fatal):', err);
  }

  // Hot config reload
  watchConfig(() =>
    console.log('Config reloaded — feature flags may have changed'),
  );

  // Auto-refresh OAuth tokens before they expire
  startOAuthRefresh();

  console.log('Gateway ready');
}

// Graceful shutdown: persist state for all running containers before exiting.
// This ensures deploys/restarts don't lose session IDs or CLAUDE.md transitions.
process.on('SIGTERM', () => {
  console.log('SIGTERM received — persisting state for running containers...');
  const running = findRunningContainers();
  for (const { userId } of running) {
    drainIpcOutput(userId);
    transitionFromOnboarding(userId);
    console.log(`Persisted state for user ${userId.slice(0, 8)}`);
  }
  console.log('Shutdown complete');
  process.exit(0);
});

main().catch((err) => {
  console.error('Failed to start Gateway:', err);
  process.exit(1);
});
