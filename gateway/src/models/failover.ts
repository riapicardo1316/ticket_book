/**
 * Model Failover
 *
 * Automatic failover on rate limit or error.
 * Tracks which models are healthy and rotates when needed.
 */

import {
  getFailoverModel,
  getModel,
  type ModelProfile,
} from './model-registry.js';

interface CooldownEntry {
  model: string;
  until: number; // Timestamp when model becomes available again
  reason: string;
}

const cooldowns: CooldownEntry[] = [];
const DEFAULT_COOLDOWN_MS = 60_000; // 1 minute

/**
 * Check if a model is currently in cooldown.
 */
export function isModelCoolingDown(modelId: string): boolean {
  const now = Date.now();
  const entry = cooldowns.find((c) => c.model === modelId);
  if (!entry) return false;
  if (now >= entry.until) {
    // Cooldown expired, remove it
    const idx = cooldowns.indexOf(entry);
    cooldowns.splice(idx, 1);
    return false;
  }
  return true;
}

/**
 * Put a model into cooldown after an error.
 */
export function cooldownModel(
  modelId: string,
  reason: string,
  durationMs = DEFAULT_COOLDOWN_MS,
): void {
  const existing = cooldowns.find((c) => c.model === modelId);
  if (existing) {
    existing.until = Date.now() + durationMs;
    existing.reason = reason;
  } else {
    cooldowns.push({ model: modelId, until: Date.now() + durationMs, reason });
  }
  console.warn(`Model ${modelId} cooled down for ${durationMs}ms: ${reason}`);
}

/**
 * Resolve the best model to use, considering cooldowns and failover.
 * @param preferredModelId - User's preferred model
 * @returns The model to use, or undefined if all are exhausted
 */
export function resolveModel(
  preferredModelId: string,
): ModelProfile | undefined {
  if (!isModelCoolingDown(preferredModelId)) {
    return getModel(preferredModelId);
  }

  // Walk the failover chain
  let current = preferredModelId;
  for (let i = 0; i < 5; i++) {
    const next = getFailoverModel(current);
    if (!next) break;
    if (!isModelCoolingDown(next.model)) return next;
    current = next.model;
  }

  return undefined;
}
