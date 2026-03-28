/**
 * Message Streaming (Progressive Edit)
 *
 * Edits Telegram messages in-place as the agent generates text.
 * Throttled to max 1 edit/second to respect Telegram rate limits.
 */

import { sendTelegramMessage } from './bot.js';

// Grammy bot reference — set via init
let botApi: any = null;

interface ActiveStream {
  messageId: number;
  chatId: number;
  buffer: string;
  lastEditTime: number;
  editTimer: ReturnType<typeof setTimeout> | null;
}

const activeStreams = new Map<string, ActiveStream>();

const THROTTLE_MS = 1000; // Max 1 edit per second

/**
 * Set the bot API reference for message editing.
 */
export function initStreaming(api: any): void {
  botApi = api;
}

/**
 * Start a new stream for a user — sends initial message and tracks it.
 */
export async function startStream(
  userId: string,
  chatId: number,
  initialText: string,
): Promise<void> {
  if (!botApi) return;

  try {
    const msg = await botApi.sendMessage(chatId, initialText || '...');
    activeStreams.set(userId, {
      messageId: msg.message_id,
      chatId,
      buffer: initialText || '...',
      lastEditTime: Date.now(),
      editTimer: null,
    });
  } catch (err) {
    console.warn('Failed to start stream:', err);
  }
}

/**
 * Append text to an active stream. Edits the message in-place, throttled.
 */
export function appendToStream(userId: string, chunk: string): void {
  const stream = activeStreams.get(userId);
  if (!stream || !botApi) return;

  stream.buffer += chunk;

  const now = Date.now();
  const elapsed = now - stream.lastEditTime;

  if (elapsed >= THROTTLE_MS) {
    flushStream(userId);
  } else if (!stream.editTimer) {
    stream.editTimer = setTimeout(() => {
      flushStream(userId);
    }, THROTTLE_MS - elapsed);
  }
}

/**
 * End a stream — do final edit and clean up.
 */
export function endStream(userId: string): void {
  const stream = activeStreams.get(userId);
  if (!stream) return;

  if (stream.editTimer) clearTimeout(stream.editTimer);
  flushStream(userId);
  activeStreams.delete(userId);
}

function flushStream(userId: string): void {
  const stream = activeStreams.get(userId);
  if (!stream || !botApi) return;

  if (stream.editTimer) {
    clearTimeout(stream.editTimer);
    stream.editTimer = null;
  }

  botApi
    .editMessageText(stream.chatId, stream.messageId, undefined, stream.buffer)
    .catch(() => {
      /* ignore edit failures — message may have been deleted */
    });

  stream.lastEditTime = Date.now();
}

/**
 * Check if a user has an active stream.
 */
export function hasActiveStream(userId: string): boolean {
  return activeStreams.has(userId);
}
