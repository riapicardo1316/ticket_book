/**
 * Channel Manager
 *
 * Manages the lifecycle of all channel adapters. Handles:
 * - Registration and connection of adapters
 * - Routing inbound messages to a unified callback
 * - Routing outbound messages to the correct adapter
 * - Status reporting
 */

import type { ChannelAdapter, InboundMessage } from './types.js';
import { getRegisteredChannels } from './registry.js';

type UnifiedInboundCallback = (message: InboundMessage) => void | Promise<void>;

export class ChannelManager {
  private adapters = new Map<string, ChannelAdapter>();
  private onInbound: UnifiedInboundCallback | null = null;

  /**
   * Set the unified callback for all inbound messages across all channels.
   */
  setInboundCallback(callback: UnifiedInboundCallback): void {
    this.onInbound = callback;
  }

  /**
   * Register a single adapter manually (useful for wrapping existing code).
   */
  registerAdapter(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.name, adapter);
    adapter.onMessage((msg) => {
      this.onInbound?.(msg);
    });
  }

  /**
   * Instantiate and register all adapters from the registry whose
   * credentials are available (factory returns non-null).
   */
  registerFromRegistry(): void {
    for (const [name, factory] of getRegisteredChannels()) {
      if (this.adapters.has(name)) continue; // already registered manually
      const adapter = factory();
      if (adapter) {
        this.registerAdapter(adapter);
        console.log(`Channel registered: ${adapter.displayName}`);
      } else {
        console.log(`Channel skipped (no credentials): ${name}`);
      }
    }
  }

  /**
   * Connect all registered adapters. Failures are logged but non-fatal.
   */
  async connectAll(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.adapters.values()].map(async (adapter) => {
        try {
          await adapter.connect();
          console.log(`Channel connected: ${adapter.displayName}`);
        } catch (err) {
          console.warn(
            `Channel failed to connect: ${adapter.displayName}`,
            err,
          );
          throw err;
        }
      }),
    );

    const connected = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.filter((r) => r.status === 'rejected').length;
    console.log(`ChannelManager: ${connected} connected, ${failed} failed`);
  }

  /**
   * Disconnect all adapters (for graceful shutdown).
   */
  async disconnectAll(): Promise<void> {
    await Promise.allSettled(
      [...this.adapters.values()].map((a) => a.disconnect()),
    );
  }

  /**
   * Get an adapter by channel name.
   */
  getAdapter(channelName: string): ChannelAdapter | undefined {
    return this.adapters.get(channelName);
  }

  /**
   * Send a text message via a specific channel.
   */
  async sendMessage(
    channelName: string,
    channelUserId: string,
    text: string,
  ): Promise<void> {
    const adapter = this.adapters.get(channelName);
    if (!adapter) {
      console.warn(`No adapter for channel: ${channelName}`);
      return;
    }
    await adapter.sendMessage(channelUserId, text);
  }

  /**
   * Send a file via a specific channel.
   */
  async sendFile(
    channelName: string,
    channelUserId: string,
    filePath: string,
    fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void> {
    const adapter = this.adapters.get(channelName);
    if (!adapter?.sendFile) {
      console.warn(`Channel ${channelName} does not support file sending`);
      return;
    }
    await adapter.sendFile(channelUserId, filePath, fileType, caption);
  }

  /**
   * Get status of all channels for API/monitoring.
   */
  getStatus(): { name: string; displayName: string; connected: boolean }[] {
    return [...this.adapters.values()].map((a) => ({
      name: a.name,
      displayName: a.displayName,
      connected: a.isConnected(),
    }));
  }
}
