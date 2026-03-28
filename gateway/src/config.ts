import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '..', '.env');

if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

export const GATEWAY_PORT = parseInt(process.env.GATEWAY_PORT || '4000', 10);
export const FRONTEND_PORT = parseInt(process.env.FRONTEND_PORT || '5174', 10);
export const FRONTEND_ORIGIN =
  process.env.FRONTEND_ORIGIN || `http://localhost:${FRONTEND_PORT}`;

export const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
export const NANOCLAW_IMAGE = process.env.NANOCLAW_IMAGE || 'nanoclaw:latest';

export const FRONTEND_BASE_PATH = process.env.FRONTEND_BASE_PATH || '';

export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
export const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';

// Gmail channel
export const GMAIL_POLL_INTERVAL_MS = parseInt(process.env.GMAIL_POLL_INTERVAL_MS || '60000', 10);

export const LINK_TOKEN_EXPIRY_MINUTES = 10;
export const CONTAINER_PORT_START = 3100;
export const HEALTH_CHECK_INTERVAL_MS = 30_000;
export const CONTAINER_TIMEOUT_MS = parseInt(
  process.env.CONTAINER_TIMEOUT_MS || '3600000',
  10,
);
export const CONTAINER_IDLE_TIMEOUT_MS = parseInt(
  process.env.CONTAINER_IDLE_TIMEOUT_MS || '1800000',
  10,
);
export const CONTAINER_MEMORY_LIMIT = process.env.CONTAINER_MEMORY_LIMIT || '2g';

// Task Scheduler
export const SCHEDULER_POLL_INTERVAL_MS = parseInt(
  process.env.SCHEDULER_POLL_INTERVAL_MS || '60000',
  10,
);
export const TIMEZONE =
  process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

// X Bot
export const X_API_KEY = process.env.X_API_KEY || '';
export const X_API_SECRET = process.env.X_API_SECRET || '';
export const X_ACCESS_TOKEN = process.env.X_ACCESS_TOKEN || '';
export const X_ACCESS_TOKEN_SECRET = process.env.X_ACCESS_TOKEN_SECRET || '';
export const X_POSTS_PER_DAY = parseInt(process.env.X_POSTS_PER_DAY || '8', 10);
export const X_MAX_MONTHLY_POSTS = parseInt(
  process.env.X_MAX_MONTHLY_POSTS || '1500',
  10,
);
export const X_BOT_USER_ID = 'synthagi-x-bot';
export const X_USER_ID = process.env.X_USER_ID || ''; // @SynthAGI numeric user ID
export const X_MAX_REPLIES_PER_DAY = parseInt(
  process.env.X_MAX_REPLIES_PER_DAY || '3',
  10,
);
export const X_MAX_QUOTES_PER_DAY = parseInt(
  process.env.X_MAX_QUOTES_PER_DAY || '1',
  10,
);
export const X_MENTION_CHECK_INTERVAL_MS = parseInt(
  process.env.X_MENTION_CHECK_INTERVAL_MS || '1800000',
  10,
);

// Monitor / SafeSurf bot
export const MONITOR_BOT_TOKEN = process.env.MONITOR_BOT_TOKEN || '';
export const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID || '';

// Feature flags — all default false for safe rollout
export const ENABLE_CHANNEL_MANAGER =
  process.env.ENABLE_CHANNEL_MANAGER === 'true';
export const ENABLE_VOICE = process.env.ENABLE_VOICE === 'true';
export const ENABLE_WEBHOOKS = process.env.ENABLE_WEBHOOKS === 'true';
export const ENABLE_PLUGINS = process.env.ENABLE_PLUGINS === 'true';
export const ENABLE_APPROVAL_MANAGER =
  process.env.ENABLE_APPROVAL_MANAGER === 'true';
export const ENABLE_RATE_LIMITING = process.env.ENABLE_RATE_LIMITING === 'true';
export const ENABLE_COST_TRACKING = process.env.ENABLE_COST_TRACKING === 'true';
export const ENABLE_CREDIT_GATE = process.env.ENABLE_CREDIT_GATE === 'true';
export const ENABLE_ADMIN_UI = process.env.ENABLE_ADMIN_UI === 'true';
export const ENABLE_STREAMING = process.env.ENABLE_STREAMING === 'true';
export const ENABLE_CANVAS = process.env.ENABLE_CANVAS === 'true';

// External API keys
export const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
export const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';
export const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN || '';
export const SLACK_APP_TOKEN = process.env.SLACK_APP_TOKEN || '';

// Rate limiting
export const RATE_LIMIT_WINDOW_MS = parseInt(
  process.env.RATE_LIMIT_WINDOW_MS || '60000',
  10,
);
export const RATE_LIMIT_MAX_REQUESTS = parseInt(
  process.env.RATE_LIMIT_MAX_REQUESTS || '20',
  10,
);

// Admin
export const ADMIN_API_TOKEN = process.env.ADMIN_API_TOKEN || '';

// Trace observability
export const ENABLE_TRACE_OBSERVABILITY =
  process.env.ENABLE_TRACE_OBSERVABILITY === 'true';
export const TRACE_RETENTION_DAYS = parseInt(
  process.env.TRACE_RETENTION_DAYS || '30',
  10,
);
