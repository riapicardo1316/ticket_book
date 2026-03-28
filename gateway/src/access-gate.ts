import type { UserRow } from './db.js';

export const DEFAULT_SUSPENSION_MESSAGE =
  "You've exceeded your free usage. Please contact engg@basethesis.com to be moved to paid usage.";

/**
 * Check whether a user is allowed to interact with Synth.
 * Returns { allowed: false, message } if the user is suspended.
 *
 * Used at every message entry point (bot.ts, index.ts, task-scheduler.ts)
 * to block interactions before any container spawn or model hit.
 *
 * Grep: [access-gate] for all suspension-related log lines.
 */
export function checkAccessGate(user: UserRow): { allowed: boolean; message: string } {
  if (!user.suspended_at) return { allowed: true, message: '' };
  const msg = user.suspended_reason || DEFAULT_SUSPENSION_MESSAGE;
  console.log(
    `[access-gate] BLOCKED ${user.id.slice(0, 8)} (${user.email}) — suspended since ${user.suspended_at}`
  );
  return { allowed: false, message: msg };
}
