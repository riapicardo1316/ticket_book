/**
 * Channel Adapters Barrel
 *
 * Import this file to register all available channel adapters.
 * Each adapter self-registers via registerChannel() on import.
 * Adapters without credentials are gracefully skipped.
 */

// Core adapters (full implementations)
import './telegram-adapter.js';
import './discord-adapter.js';
import './slack-adapter.js';
import './whatsapp-adapter.js';
import './gmail-adapter.js';

// Extended adapters
import './webchat-adapter.js';
import './signal-adapter.js';
import './teams-adapter.js';
import './matrix-adapter.js';
import './irc-adapter.js';
import './twitch-adapter.js';
import './line-adapter.js';
import './googlechat-adapter.js';
import './mattermost-adapter.js';
import './nostr-adapter.js';

export { ChannelManager } from './manager.js';
export type { ChannelAdapter, InboundMessage, ChannelAdapterFactory } from './types.js';
export { registerChannel, getRegisteredChannels } from './registry.js';
