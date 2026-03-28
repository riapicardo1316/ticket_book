import { type UserRow } from './db.js';
import { sendTelegramMessage, sendTelegramFile } from './bot.js';
import { UserQueue } from './user-queue.js';
import type { ChannelManager } from './channels/index.js';

let userQueue: UserQueue | null = null;
let channelMgr: ChannelManager | null = null;

export function initRouter(queue: UserQueue, cm?: ChannelManager | null): void {
  userQueue = queue;
  channelMgr = cm || null;
}

export async function forwardToContainer(
  user: UserRow,
  text: string,
  channelType?: string,
): Promise<void> {
  if (user.status !== 'active') {
    console.warn(
      `User ${user.id.slice(0, 8)} not active (status: ${user.status}), dropping message`,
    );
    return;
  }

  if (!userQueue) {
    console.error('Router not initialized — UserQueue is null');
    return;
  }

  console.log(
    `Forwarding message from user ${user.id.slice(0, 8)} to agent container`,
  );

  userQueue.sendMessage(user.id, text, channelType);
}

/**
 * Route outbound text message via ChannelManager or fallback to Telegram.
 */
export async function routeOutbound(
  channelType: string,
  channelUserId: string,
  text: string,
): Promise<void> {
  if (channelMgr && channelType !== 'telegram') {
    try {
      await channelMgr.sendMessage(channelType, channelUserId, text);
      return;
    } catch (err) {
      console.warn(
        `Channel ${channelType} send failed, falling back to Telegram:`,
        err,
      );
    }
  }
  // Fallback to Telegram
  await sendTelegramMessage(channelUserId, text);
}

/**
 * Route outbound file via ChannelManager or fallback to Telegram.
 */
export async function routeOutboundFile(
  channelType: string,
  channelUserId: string,
  filePath: string,
  fileType: 'photo' | 'document',
  caption?: string,
): Promise<void> {
  if (channelMgr && channelType !== 'telegram') {
    try {
      await channelMgr.sendFile(
        channelType,
        channelUserId,
        filePath,
        fileType,
        caption,
      );
      return;
    } catch (err) {
      console.warn(
        `Channel ${channelType} file send failed, falling back to Telegram:`,
        err,
      );
    }
  }
  await sendTelegramFile(channelUserId, filePath, fileType, caption);
}

export async function forwardToTelegram(
  userId: string,
  text: string,
): Promise<void> {
  const { getUserById } = await import('./db.js');
  const user = getUserById(userId);
  if (!user || !user.telegram_user_id) {
    console.warn(`No Telegram user for ${userId}, dropping outbound message`);
    return;
  }
  await sendTelegramMessage(user.telegram_user_id, text);
}
