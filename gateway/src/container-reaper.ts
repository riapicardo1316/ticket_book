import { spawnSync } from 'child_process';
import { CONTAINER_TIMEOUT_MS } from './config.js';
import { findRunningContainers } from './containers.js';

const REAPER_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

export function startContainerReaper(): void {
  console.log(
    `[reaper] Starting container reaper (interval=${REAPER_INTERVAL_MS / 60000}m, timeout=${CONTAINER_TIMEOUT_MS / 60000}m)`,
  );
  setInterval(reapZombies, REAPER_INTERVAL_MS);
}

function reapZombies(): void {
  const running = findRunningContainers();
  if (running.length === 0) return;

  const now = Date.now();
  const toKill: string[] = [];

  for (const { containerName } of running) {
    // Container name format: nanoclaw-tg-{userId8}-{timestamp}
    const match = containerName.match(/-(\d+)$/);
    if (!match) continue;
    const spawnTs = parseInt(match[1], 10);
    if (now - spawnTs > CONTAINER_TIMEOUT_MS) {
      console.log(
        `[reaper] Killing zombie container ${containerName} (age=${Math.round((now - spawnTs) / 60000)}m)`,
      );
      toKill.push(containerName);
    }
  }

  if (toKill.length === 0) return;

  spawnSync('docker', ['kill', ...toKill]);
  console.log(`[reaper] Killed ${toKill.length} zombie container(s)`);
}
