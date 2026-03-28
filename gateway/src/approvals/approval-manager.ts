/**
 * Approval Manager
 *
 * Handles the lifecycle of approval requests from containers.
 * When a container wants to run a sensitive command, it writes
 * an approval request to IPC. The gateway forwards this to the
 * user's channel and waits for a response.
 *
 * IPC Protocol:
 *   Container writes: { type: "approval_request", requestId, tool, command, description }
 *   Gateway sends to user: "Agent wants to run: `command`. Approve? [Yes/No]"
 *   User replies: "yes" or "no"
 *   Gateway writes: { type: "approval_response", requestId, approved: boolean }
 */

import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../containers.js';

const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

interface PendingApproval {
  requestId: string;
  userId: string;
  tool: string;
  command: string;
  description: string;
  createdAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingApproval>();

/**
 * Register a new approval request from a container.
 * Returns the approval details for forwarding to the user.
 */
export function createApprovalRequest(
  userId: string,
  requestId: string,
  tool: string,
  command: string,
  description: string,
): { message: string } {
  // Auto-deny if there's already a pending approval for this user
  const existing = [...pending.values()].find((p) => p.userId === userId);
  if (existing) {
    writeApprovalResponse(userId, existing.requestId, false);
    clearTimeout(existing.timer);
    pending.delete(existing.requestId);
  }

  const timer = setTimeout(() => {
    console.log(`Approval timeout for ${requestId}, auto-denying`);
    writeApprovalResponse(userId, requestId, false);
    pending.delete(requestId);
  }, APPROVAL_TIMEOUT_MS);

  pending.set(requestId, {
    requestId,
    userId,
    tool,
    command,
    description,
    createdAt: Date.now(),
    timer,
  });

  const truncatedCmd =
    command.length > 200 ? command.slice(0, 200) + '...' : command;
  return {
    message: `Agent wants to run:\n\`${truncatedCmd}\`\n\n${description}\n\nReply "yes" to approve or "no" to deny.`,
  };
}

/**
 * Handle a user's response to an approval request.
 * Returns true if this message was an approval response (consumed).
 */
export function handleApprovalResponse(userId: string, text: string): boolean {
  const approval = [...pending.values()].find((p) => p.userId === userId);
  if (!approval) return false;

  const normalized = text.trim().toLowerCase();
  if (normalized === 'yes' || normalized === 'y' || normalized === 'approve') {
    writeApprovalResponse(userId, approval.requestId, true);
    clearTimeout(approval.timer);
    pending.delete(approval.requestId);
    return true;
  }

  if (normalized === 'no' || normalized === 'n' || normalized === 'deny') {
    writeApprovalResponse(userId, approval.requestId, false);
    clearTimeout(approval.timer);
    pending.delete(approval.requestId);
    return true;
  }

  return false; // Not an approval response
}

/**
 * Check if a user has a pending approval.
 */
export function hasPendingApproval(userId: string): boolean {
  return [...pending.values()].some((p) => p.userId === userId);
}

function writeApprovalResponse(
  userId: string,
  requestId: string,
  approved: boolean,
): void {
  const dir = path.join(DATA_DIR, 'users', userId, 'ipc', 'input');
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${Date.now()}-approval-${Math.random().toString(36).slice(2, 6)}.json`;
  const filepath = path.join(dir, filename);
  const tempPath = `${filepath}.tmp`;
  fs.writeFileSync(
    tempPath,
    JSON.stringify({
      type: 'approval_response',
      requestId,
      approved,
    }),
  );
  fs.renameSync(tempPath, filepath);
  console.log(`Approval ${approved ? 'granted' : 'denied'} for ${requestId}`);
}
