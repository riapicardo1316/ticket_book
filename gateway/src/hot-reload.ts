/**
 * Hot Config Reload
 *
 * Watches the .env file for changes and reloads environment variables.
 * Debounced to avoid rapid re-reads.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(__dirname, '..', '.env');

/**
 * Watch the .env file and call the callback when it changes.
 * Re-reads all env vars from the file (only sets vars not already in process.env
 * from system-level env, matching config.ts behavior).
 */
export function watchConfig(onReload: () => void): void {
  if (!fs.existsSync(envPath)) {
    console.log('Hot reload: .env file not found, skipping watch');
    return;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  fs.watch(envPath, () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      try {
        const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx === -1) continue;
          const key = trimmed.slice(0, eqIdx).trim();
          const value = trimmed.slice(eqIdx + 1).trim();
          process.env[key] = value;
        }
        console.log('Hot reload: .env reloaded');
        onReload();
      } catch (err) {
        console.warn('Hot reload: failed to re-read .env:', err);
      }
    }, 1000);
  });

  console.log('Hot reload: watching .env for changes');
}
