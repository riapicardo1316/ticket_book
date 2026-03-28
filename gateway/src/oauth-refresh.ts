/**
 * OAuth Token Auto-Refresh
 *
 * Automatically refreshes the Claude OAuth access token before it expires,
 * updates process.env, rewrites .env files, and pushes the fresh token
 * to all running container IPC files.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GATEWAY_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(GATEWAY_DIR, 'data');
const ENV_PATHS = [
  path.join(GATEWAY_DIR, '.env'),
  path.join(GATEWAY_DIR, '..', '.env'),
];

const REFRESH_MARGIN_MS = 10 * 60 * 1000; // refresh 10 min before expiry
const MAX_RETRIES = 4;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export function startOAuthRefresh(): void {
  const refreshToken = process.env.CLAUDE_OAUTH_REFRESH_TOKEN;
  const expiresAt = Number(process.env.CLAUDE_OAUTH_EXPIRES_AT || 0);

  if (!refreshToken) {
    console.log('[oauth] No refresh token configured — auto-refresh disabled');
    return;
  }

  if (!expiresAt) {
    console.log('[oauth] No expiresAt configured — attempting immediate refresh');
    void refreshAccessToken(0);
    return;
  }

  scheduleNextRefresh(expiresAt);
}

function scheduleNextRefresh(expiresAt: number): void {
  if (refreshTimer) clearTimeout(refreshTimer);

  const now = Date.now();
  const delay = Math.max(0, expiresAt - now - REFRESH_MARGIN_MS);
  const mins = Math.round(delay / 60_000);

  console.log(`[oauth] Token refresh scheduled in ${mins}m`);
  refreshTimer = setTimeout(() => void refreshAccessToken(0), delay);
}

async function refreshAccessToken(attempt: number): Promise<void> {
  const refreshToken = process.env.CLAUDE_OAUTH_REFRESH_TOKEN;
  if (!refreshToken) return;

  try {
    const res = await fetch('https://platform.claude.com/v1/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
        scope: 'user:inference',
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`HTTP ${res.status}: ${body}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      expires_in?: number;
      refresh_token?: string;
    };

    const newToken = data.access_token;
    // expires_in is seconds; convert to absolute epoch ms
    const newExpiresAt = data.expires_in
      ? Date.now() + data.expires_in * 1000
      : Date.now() + 2 * 60 * 60 * 1000; // default 2h

    // Update process.env
    process.env.CLAUDE_CODE_OAUTH_TOKEN = newToken;
    process.env.CLAUDE_OAUTH_EXPIRES_AT = String(newExpiresAt);

    // If the server rotated the refresh token, update that too
    if (data.refresh_token) {
      process.env.CLAUDE_OAUTH_REFRESH_TOKEN = data.refresh_token;
    }

    // Persist to .env files
    updateEnvFiles(newToken, newExpiresAt, data.refresh_token);

    // Push to all running containers
    pushTokenToContainers(newToken);

    console.log('[oauth] Token refreshed successfully');
    scheduleNextRefresh(newExpiresAt);
  } catch (err) {
    console.error(`[oauth] Refresh failed (attempt ${attempt + 1}):`, err);
    if (attempt < MAX_RETRIES) {
      const backoff = Math.min(60_000 * 2 ** attempt, 8 * 60_000);
      console.log(`[oauth] Retrying in ${Math.round(backoff / 1000)}s`);
      setTimeout(() => void refreshAccessToken(attempt + 1), backoff);
    } else {
      console.error('[oauth] All refresh retries exhausted — token may expire');
    }
  }
}

function pushTokenToContainers(token: string): void {
  const usersDir = path.join(DATA_DIR, 'users');
  if (!fs.existsSync(usersDir)) return;

  let count = 0;
  for (const userId of fs.readdirSync(usersDir)) {
    const tokenFile = path.join(usersDir, userId, 'ipc', '.oauth-token');
    try {
      if (fs.existsSync(path.join(usersDir, userId, 'ipc'))) {
        fs.writeFileSync(tokenFile, token);
        count++;
      }
    } catch { /* ignore missing dirs */ }
  }

  if (count > 0) {
    console.log(`[oauth] Pushed fresh token to ${count} container IPC files`);
  }
}

function updateEnvFiles(
  token: string,
  expiresAt: number,
  newRefreshToken?: string,
): void {
  const updates: Record<string, string> = {
    CLAUDE_CODE_OAUTH_TOKEN: token,
    CLAUDE_OAUTH_EXPIRES_AT: String(expiresAt),
  };
  if (newRefreshToken) {
    updates.CLAUDE_OAUTH_REFRESH_TOKEN = newRefreshToken;
  }

  for (const envPath of ENV_PATHS) {
    if (!fs.existsSync(envPath)) continue;
    try {
      let content = fs.readFileSync(envPath, 'utf-8');
      for (const [key, value] of Object.entries(updates)) {
        const regex = new RegExp(`^${key}=.*$`, 'm');
        if (regex.test(content)) {
          content = content.replace(regex, `${key}=${value}`);
        } else {
          content = content.trimEnd() + `\n${key}=${value}\n`;
        }
      }
      fs.writeFileSync(envPath, content);
    } catch (err) {
      console.warn(`[oauth] Failed to update ${envPath}:`, err);
    }
  }
}
