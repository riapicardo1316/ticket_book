/**
 * Channel Health Monitor
 *
 * Periodic health checks on all channels.
 * Tracks consecutive failures and logs warnings.
 */

import type { ChannelManager } from './channels/index.js';

interface ChannelHealth {
  name: string;
  connected: boolean;
  consecutiveFailures: number;
  lastChecked: string;
}

const healthState = new Map<string, ChannelHealth>();
let channelMgr: ChannelManager | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Start periodic health monitoring for all channels.
 */
export function startHealthMonitor(
  cm: ChannelManager,
  intervalMs = 30_000,
): void {
  channelMgr = cm;

  pollTimer = setInterval(() => {
    if (!channelMgr) return;
    const statuses = channelMgr.getStatus();

    for (const status of statuses) {
      const prev = healthState.get(status.name) || {
        name: status.name,
        connected: true,
        consecutiveFailures: 0,
        lastChecked: new Date().toISOString(),
      };

      if (status.connected) {
        prev.connected = true;
        prev.consecutiveFailures = 0;
      } else {
        prev.connected = false;
        prev.consecutiveFailures++;
        if (prev.consecutiveFailures >= 3) {
          console.warn(
            `Channel ${status.name} has ${prev.consecutiveFailures} consecutive failures`,
          );
        }
      }

      prev.lastChecked = new Date().toISOString();
      healthState.set(status.name, prev);
    }
  }, intervalMs);
}

/**
 * Get health status of all monitored channels.
 */
export function getHealthStatus(): ChannelHealth[] {
  return [...healthState.values()];
}

/**
 * Stop health monitoring.
 */
export function stopHealthMonitor(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
