/**
 * Shared Google OAuth helper for discovery-engine scripts.
 * Reads credentials from .env file directly (not process.env).
 * Runs on the host only — never in the container.
 *
 * Copied from google-workspace/lib/auth.ts for independence.
 */
import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';

interface EnvVars {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  GOOGLE_REFRESH_TOKEN: string;
}

function readEnvFile(keys: string[]): Record<string, string> {
  const envFile = path.join(process.cwd(), '.env');
  let content: string;
  try {
    content = fs.readFileSync(envFile, 'utf-8');
  } catch {
    return {};
  }
  const result: Record<string, string> = {};
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (keys.includes(key)) {
      result[key] = trimmed.slice(eqIndex + 1).trim();
    }
  }
  return result;
}

export function getEnvVars(): EnvVars {
  const env = readEnvFile([
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GOOGLE_REFRESH_TOKEN',
  ]);

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN) {
    throw new Error(
      'Missing Google OAuth credentials in .env. Need: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN',
    );
  }

  return env as EnvVars;
}

export function getAuthClient() {
  const env = getEnvVars();
  const oauth2Client = new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
  );
  oauth2Client.setCredentials({ refresh_token: env.GOOGLE_REFRESH_TOKEN });
  return oauth2Client;
}

export function getDriveClient() {
  return google.drive({ version: 'v3', auth: getAuthClient() });
}

export function getCalendarClient() {
  return google.calendar({ version: 'v3', auth: getAuthClient() });
}

export function getGmailClient() {
  return google.gmail({ version: 'v1', auth: getAuthClient() });
}

export function getSheetsClient() {
  return google.sheets({ version: 'v4', auth: getAuthClient() });
}

export interface ScriptResult {
  success: boolean;
  message: string;
  data?: unknown;
}

export function readInput<T>(): T {
  const input = fs.readFileSync('/dev/stdin', 'utf-8');
  return JSON.parse(input) as T;
}

export function writeResult(result: ScriptResult): void {
  console.log(JSON.stringify(result));
}
