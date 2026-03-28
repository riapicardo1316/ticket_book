import { Bot } from 'grammy';
import WebSocket from 'ws';
import { MONITOR_BOT_TOKEN, ADMIN_TELEGRAM_ID } from './config.js';
import { getUserById } from './db.js';

const ALERT_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const OPENCLAW_GATEWAY_URL =
  process.env.OPENCLAW_GATEWAY_URL || 'ws://127.0.0.1:18789';
const OPENCLAW_GATEWAY_PASSWORD = process.env.OPENCLAW_GATEWAY_PASSWORD || '';
const SAFESURF_SESSION_KEY = 'agent:main:safesurf-admin';

// Track which alerts we've already sent to avoid duplicates
const sentAlerts = new Set<string>();

let bot: Bot;
let alertTimer: ReturnType<typeof setInterval> | null = null;

export async function startMonitorBot(): Promise<void> {
  if (!MONITOR_BOT_TOKEN) {
    console.log('MONITOR_BOT_TOKEN not set — monitor bot disabled');
    return;
  }
  if (!ADMIN_TELEGRAM_ID) {
    console.log('ADMIN_TELEGRAM_ID not set — monitor bot disabled');
    return;
  }

  bot = new Bot(MONITOR_BOT_TOKEN);

  bot.command('start', async (ctx) => {
    const senderId = ctx.from?.id?.toString();
    if (senderId !== ADMIN_TELEGRAM_ID) {
      await ctx.reply('Unauthorized. This bot is admin-only.');
      return;
    }
    await ctx.reply(
      'SafeSurf — Synth Observability Agent\n\n' +
        'Just talk to me naturally. I read every session transcript, frustration signal, and system event.\n\n' +
        'Try things like:\n' +
        '• "How\'s the platform doing?"\n' +
        '• "What has Dhi been working on?"\n' +
        '• "Who\'s struggling right now?"\n' +
        '• "Show me what went wrong in Raveen\'s last session"\n' +
        '• "Any users we should worry about?"',
    );
  });

  bot.on('message:text', async (ctx) => {
    const senderId = ctx.from?.id?.toString();
    console.log(
      `[monitor-bot] Message from ${senderId}: ${ctx.message.text.slice(0, 80)}`,
    );
    if (senderId !== ADMIN_TELEGRAM_ID) {
      await ctx.reply('Unauthorized. This bot is admin-only.');
      return;
    }

    const query = ctx.message.text;
    await ctx.api.sendChatAction(ctx.chat.id, 'typing');

    try {
      const response = await handleMonitorQuery(query);
      // Split long responses for Telegram's 4096 char limit
      const chunks = splitMessage(response, 4000);
      for (const chunk of chunks) {
        await ctx.reply(chunk);
      }
    } catch (err) {
      console.error('[monitor-bot] Error handling query:', err);
      await ctx.reply(
        `Error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  bot.start({
    onStart: () => console.log('Monitor bot started'),
  });

  await bot.init();

  // Start proactive alert checking
  alertTimer = setInterval(checkAndSendAlerts, ALERT_CHECK_INTERVAL_MS);
  console.log('Monitor bot alert checking started (5min interval)');
}

export function stopMonitorBot(): void {
  if (alertTimer) {
    clearInterval(alertTimer);
    alertTimer = null;
  }
  bot?.stop();
}

// ─── OpenClaw Gateway Client ───

type GatewayPending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

type ChatEventPayload = {
  runId: string;
  sessionKey: string;
  state: 'delta' | 'final' | 'aborted' | 'error';
  message?: unknown;
  errorMessage?: string;
};

type ChatWaiter = {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  streamedText: string;
};

let gwSocket: WebSocket | null = null;
let gwReady = false;
let gwConnecting: Promise<void> | null = null;
let requestId = 0;
const pendingRequests = new Map<string, GatewayPending>();
const chatWaiters = new Map<string, ChatWaiter>(); // runId → waiter

function extractTextFromMessage(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null;
  const msg = message as Record<string, unknown>;

  // Direct text field
  if (typeof msg.text === 'string') return msg.text;

  // Content array: [{type: "text", text: "..."}]
  if (Array.isArray(msg.content)) {
    const texts: string[] = [];
    for (const block of msg.content) {
      if (
        block &&
        typeof block === 'object' &&
        (block as Record<string, unknown>).type === 'text'
      ) {
        const text = (block as Record<string, unknown>).text;
        if (typeof text === 'string') texts.push(text);
      }
    }
    if (texts.length > 0) return texts.join('\n');
  }

  // Bare string message
  if (typeof message === 'string') return message;

  return null;
}

function handleGatewayMessage(data: string): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(data);
  } catch {
    return;
  }

  console.log(
    '[monitor-bot] Gateway msg:',
    parsed.type,
    (parsed as Record<string, unknown>).event || (parsed as Record<string, unknown>).method || '',
  );

  // Event frame: { type: "event", event, payload, seq }
  if (parsed.type === 'event') {
    const event = parsed.event as string;

    // Connect challenge: respond with connect request
    if (event === 'connect.challenge') {
      const payload = parsed.payload as { nonce?: string } | undefined;
      const nonce = payload?.nonce;
      if (nonce && gwSocket?.readyState === WebSocket.OPEN) {
        const connectReq = {
          type: 'req',
          id: `connect-${++requestId}`,
          method: 'connect',
          params: {
            minProtocol: 3,
            maxProtocol: 3,
            client: {
              id: 'gateway-client',
              displayName: 'SafeSurf Monitor Bot',
              version: '1.0.0',
              platform: 'linux',
              mode: 'backend',
            },
            caps: [],
            role: 'operator',
            scopes: ['operator.admin'],
            auth: OPENCLAW_GATEWAY_PASSWORD
              ? { password: OPENCLAW_GATEWAY_PASSWORD }
              : undefined,
            device: undefined,
          },
        };
        // Store pending for the connect response
        const pending = pendingRequests.get('__connect__');
        pendingRequests.set(connectReq.id, {
          resolve: (payload) => {
            gwReady = true;
            pending?.resolve(payload);
            pendingRequests.delete('__connect__');
          },
          reject: (err) => {
            pending?.reject(err);
            pendingRequests.delete('__connect__');
          },
        });
        console.log('[monitor-bot] Sending connect request (id:', connectReq.id, ')');
        gwSocket.send(JSON.stringify(connectReq));
      }
      return;
    }

    // Chat event: route to waiter
    if (event === 'chat') {
      const payload = parsed.payload as ChatEventPayload | undefined;
      console.log(
        '[monitor-bot] chat event:',
        payload?.state,
        'runId=',
        payload?.runId?.slice(0, 20),
        'hasMsg=',
        !!payload?.message,
        'waiters=',
        Array.from(chatWaiters.keys())
          .map((k) => k.slice(0, 20))
          .join(','),
      );
      if (!payload?.runId) return;
      const waiter = chatWaiters.get(payload.runId);
      if (!waiter) return;

      if (payload.state === 'delta') {
        const text = extractTextFromMessage(payload.message);
        if (typeof text === 'string') {
          waiter.streamedText += text;
        }
      } else if (payload.state === 'final') {
        const text =
          extractTextFromMessage(payload.message) || waiter.streamedText;
        chatWaiters.delete(payload.runId);
        waiter.resolve(text || 'No response from SafeSurf agent.');
      } else if (payload.state === 'aborted') {
        const text =
          extractTextFromMessage(payload.message) || waiter.streamedText;
        chatWaiters.delete(payload.runId);
        waiter.resolve(text || 'SafeSurf response was aborted.');
      } else if (payload.state === 'error') {
        chatWaiters.delete(payload.runId);
        waiter.reject(new Error(payload.errorMessage || 'Chat error'));
      }
    }
    return;
  }

  // Response frame: { type: "res", id, ok, payload, error }
  if (parsed.type === 'res') {
    const id = parsed.id as string;
    const pending = pendingRequests.get(id);
    if (!pending) return;

    // Ack with status: "accepted" — keep waiting for final response via events
    const payload = parsed.payload as { status?: string } | undefined;
    if (payload?.status === 'accepted') return;

    pendingRequests.delete(id);
    if (parsed.ok) {
      pending.resolve(parsed.payload);
    } else {
      const errObj = parsed.error as { message?: string } | undefined;
      pending.reject(new Error(errObj?.message || 'Gateway request failed'));
    }
  }
}

function connectGateway(): Promise<void> {
  if (gwReady && gwSocket?.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }
  if (gwConnecting) return gwConnecting;

  gwConnecting = new Promise<void>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(new Error('Gateway connect timeout'));
      gwConnecting = null;
    }, 15_000);

    // Store the connect waiter so handleGatewayMessage can resolve it
    pendingRequests.set('__connect__', {
      resolve: () => {
        clearTimeout(timeoutId);
        gwConnecting = null;
        resolve();
      },
      reject: (err) => {
        clearTimeout(timeoutId);
        gwConnecting = null;
        reject(err);
      },
    });

    try {
      gwSocket = new WebSocket(OPENCLAW_GATEWAY_URL, {
        maxPayload: 25 * 1024 * 1024,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      pendingRequests.delete('__connect__');
      gwConnecting = null;
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    gwSocket.on('message', (raw) => handleGatewayMessage(raw.toString()));

    gwSocket.on('close', () => {
      console.log('[monitor-bot] Gateway WebSocket closed');
      gwSocket = null;
      gwReady = false;
      gwConnecting = null;
      // Reject all pending requests
      for (const [id, p] of pendingRequests) {
        p.reject(new Error('Gateway connection closed'));
        pendingRequests.delete(id);
      }
      // Reject all chat waiters
      for (const [runId, w] of chatWaiters) {
        w.reject(new Error('Gateway connection closed'));
        chatWaiters.delete(runId);
      }
    });

    gwSocket.on('error', (err) => {
      console.warn('[monitor-bot] Gateway WebSocket error:', err.message);
    });
  });

  return gwConnecting;
}

function sendGatewayRequest(method: string, params: unknown): Promise<unknown> {
  const id = `req-${++requestId}`;
  return new Promise((resolve, reject) => {
    if (!gwSocket || gwSocket.readyState !== WebSocket.OPEN) {
      reject(new Error('Gateway not connected'));
      return;
    }
    pendingRequests.set(id, { resolve, reject });
    gwSocket.send(JSON.stringify({ type: 'req', id, method, params }));
    setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        reject(new Error('Gateway request timeout'));
      }
    }, 120_000);
  });
}

function buildDynamicContext(): string {
  // Dynamic context now provided by trace observability system
  return '';
}

async function askSafeSurf(userQuery: string): Promise<string> {
  try {
    if (!gwReady || !gwSocket || gwSocket.readyState !== WebSocket.OPEN) {
      await connectGateway();
    }

    const runId = `safesurf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const dynamicContext = buildDynamicContext();
    const message = dynamicContext
      ? `${dynamicContext}\n\n---\n\n${userQuery}`
      : userQuery;

    console.log(
      '[monitor-bot] Asking SafeSurf via OpenClaw Gateway:',
      userQuery.slice(0, 80),
    );
    const startTime = Date.now();

    // Create a promise that resolves when the chat final event arrives
    const responsePromise = new Promise<string>((resolve, reject) => {
      chatWaiters.set(runId, { resolve, reject, streamedText: '' });
      // Safety timeout: if no response in 120s, reject
      setTimeout(() => {
        if (chatWaiters.has(runId)) {
          chatWaiters.delete(runId);
          reject(new Error('SafeSurf response timeout'));
        }
      }, 120_000);
    });

    // Send chat.send — returns ack, actual response comes via chat events
    await sendGatewayRequest('chat.send', {
      sessionKey: SAFESURF_SESSION_KEY,
      message,
      idempotencyKey: runId,
    });

    const response = await responsePromise;
    const duration = Date.now() - startTime;
    console.log(
      `[monitor-bot] SafeSurf responded in ${duration}ms (${response.length} chars)`,
    );

    return response;
  } catch (err) {
    console.warn('[monitor-bot] OpenClaw Gateway unavailable:', err);
    return 'SafeSurf agent temporarily unavailable — OpenClaw Gateway is not responding.';
  }
}

// ─── Query handling ───

async function handleMonitorQuery(query: string): Promise<string> {
  return askSafeSurf(query);
}

// ─── Proactive alerts ───

async function checkAndSendAlerts(): Promise<void> {
  // Alerts will be powered by trace observability system
  // TODO: Query traces for error patterns and alert accordingly
}

function splitMessage(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) {
      chunks.push(remaining);
      break;
    }
    // Try to split at a newline
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt < maxLen * 0.5) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  return chunks;
}
