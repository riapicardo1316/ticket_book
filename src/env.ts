import fs from 'fs';
import path from 'path';
import { logger } from './logger.js';

/**
 * Parse the .env file and return values for the requested keys.
 * Does NOT load anything into process.env — callers decide what to
 * do with the values. This keeps secrets out of the process environment
 * so they don't leak to child processes.
 */
export function readEnvFile(keys: string[]): Record<string, string> {
  const envFile = path.join(process.cwd(), '.env');
  let content: string;
  try {
    content = fs.readFileSync(envFile, 'utf-8');
  } catch (err) {
    logger.debug({ err }, '.env file not found, using defaults');
    return {};
  }

  const result: Record<string, string> = {};
  const wanted = new Set(keys);

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!wanted.has(key)) continue;
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (value) result[key] = value;
  }

  return result;
}

/**
 * Write or update a single key=value pair in the .env file.
 * Creates the file if it doesn't exist. Preserves existing content.
 */
export function writeEnvValue(key: string, value: string): void {
  const envFile = path.join(process.cwd(), '.env');
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(envFile, 'utf-8').split('\n');
  } catch {
    // File doesn't exist yet
  }

  let found = false;
  const updated = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return line;
    const lineKey = trimmed.slice(0, eqIdx).trim();
    if (lineKey === key) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });

  if (!found) {
    updated.push(`${key}=${value}`);
  }

  fs.writeFileSync(envFile, updated.join('\n'));
}

/**
 * Remove one or more keys from the .env file.
 */
export function removeEnvValues(keys: string[]): void {
  const envFile = path.join(process.cwd(), '.env');
  let lines: string[];
  try {
    lines = fs.readFileSync(envFile, 'utf-8').split('\n');
  } catch {
    return;
  }

  const toRemove = new Set(keys);
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return true;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return true;
    const lineKey = trimmed.slice(0, eqIdx).trim();
    return !toRemove.has(lineKey);
  });

  fs.writeFileSync(envFile, filtered.join('\n'));
}
