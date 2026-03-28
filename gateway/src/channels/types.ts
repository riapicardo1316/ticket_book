/**
 * Channel Adapter Interface
 *
 * Every messaging channel (Telegram, Discord, Slack, etc.) implements this
 * interface. The ChannelManager handles lifecycle; adapters handle protocol.
 */

export interface InboundMessage {
  channelType: string;
  channelUserId: string; // Platform-specific ID (telegram user id, discord user id, etc.)
  text: string;
  raw?: unknown; // Original platform message object
}

export type InboundMessageCallback = (
  message: InboundMessage,
) => void | Promise<void>;

export interface ChannelAdapter {
  /** Unique channel name (e.g., 'telegram', 'discord', 'slack') */
  readonly name: string;

  /** Human-readable display name */
  readonly displayName: string;

  /**
   * Connect to the messaging platform.
   * Called by ChannelManager on startup.
   */
  connect(): Promise<void>;

  /**
   * Disconnect from the messaging platform.
   * Called by ChannelManager on shutdown.
   */
  disconnect(): Promise<void>;

  /** Whether the adapter is currently connected */
  isConnected(): boolean;

  /**
   * Send a text message to a user on this channel.
   * @param channelUserId - Platform-specific user/chat ID
   * @param text - Message text (may contain markdown)
   */
  sendMessage(channelUserId: string, text: string): Promise<void>;

  /**
   * Send a file to a user on this channel.
   * Optional — not all channels support file sending.
   */
  sendFile?(
    channelUserId: string,
    filePath: string,
    fileType: 'photo' | 'document',
    caption?: string,
  ): Promise<void>;

  /**
   * Show typing indicator to a user.
   * Optional — not all channels support this.
   */
  setTyping?(channelUserId: string): Promise<void>;

  /**
   * Stop typing indicator for a user.
   * Optional — called when a response is sent.
   */
  clearTyping?(channelUserId: string): Promise<void>;

  /**
   * Set callback for inbound messages from this channel.
   * The ChannelManager calls this during registration.
   */
  onMessage(callback: InboundMessageCallback): void;
}

/**
 * Factory function type for creating channel adapters.
 * Returns null if the channel's required credentials are missing.
 */
export type ChannelAdapterFactory = () => ChannelAdapter | null;
