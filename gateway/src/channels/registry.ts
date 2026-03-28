/**
 * Channel Registry
 *
 * Central registry of channel adapter factories. Adapters register themselves
 * here and the ChannelManager uses this to instantiate them.
 */

import type { ChannelAdapterFactory } from './types.js';

const factories = new Map<string, ChannelAdapterFactory>();

/**
 * Register a channel adapter factory.
 * Call this at module load time for each channel.
 */
export function registerChannel(
  name: string,
  factory: ChannelAdapterFactory,
): void {
  factories.set(name, factory);
}

/**
 * Get all registered channel factories.
 */
export function getRegisteredChannels(): Map<string, ChannelAdapterFactory> {
  return factories;
}
