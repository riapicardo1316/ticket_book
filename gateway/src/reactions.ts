/**
 * Message Reactions (ACK/Progress)
 *
 * React with emoji to indicate processing state:
 * - Eyes (👀) when processing starts
 * - Checkmark (✅) when done
 */

let botApi: any = null;

/**
 * Set the bot API reference.
 */
export function initReactions(api: any): void {
  botApi = api;
}

/**
 * Acknowledge a message — react with 👀 when processing starts.
 */
export async function ackMessage(
  chatId: number,
  messageId: number,
): Promise<void> {
  if (!botApi) return;
  try {
    await botApi.setMessageReaction(chatId, messageId, [
      { type: 'emoji', emoji: '👀' },
    ]);
  } catch {
    // Not all chats support reactions — silently ignore
  }
}

/**
 * Complete reaction — react with ✅ when response is sent.
 */
export async function completeReaction(
  chatId: number,
  messageId: number,
): Promise<void> {
  if (!botApi) return;
  try {
    await botApi.setMessageReaction(chatId, messageId, [
      { type: 'emoji', emoji: '✅' },
    ]);
  } catch {
    // Not all chats support reactions — silently ignore
  }
}
