# Email Research & Analysis Workflow - Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build three NanoClaw skills that together monitor Gmail, research incoming business emails, generate xlsx reports on Google Drive, and send WhatsApp summaries with confirmation-based reply handling.

**Architecture:** Split architecture following the x-integration pattern. Google Workspace scripts run on the host (where OAuth tokens live), while container agents call them via MCP tools through filesystem IPC. The email-research-workflow is a container-level SKILL.md that instructs agents on the full analysis pipeline.

**Tech Stack:** TypeScript, googleapis SDK, exceljs, pdf-parse, MCP SDK (zod), NanoClaw IPC

**Design doc:** `docs/plans/2026-03-01-email-research-workflow-design.md`

---

### Task 1: Apply the add-gmail skill

**Purpose:** Set up Gmail as a NanoClaw channel using the existing skill. This is the prerequisite for everything else.

**Files:**
- Modify: `src/index.ts` (via skills engine merge)
- Modify: `src/container-runner.ts` (via skills engine merge)
- Modify: `container/agent-runner/src/index.ts` (via skills engine merge)
- Create: `src/channels/gmail.ts` (via skills engine copy)
- Create: `src/channels/gmail.test.ts` (via skills engine copy)

**Step 1: Initialize the skills system**

```bash
npx tsx scripts/apply-skill.ts --init
```

Expected: Creates `.nanoclaw/` directory with `state.yaml` and `base/` snapshot.

**Step 2: Apply the add-gmail skill**

```bash
npx tsx scripts/apply-skill.ts .claude/skills/add-gmail
```

Expected: JSON output with `success: true`. This adds `src/channels/gmail.ts`, merges Gmail into `src/index.ts`, adds `googleapis` dependency, runs `npm install`.

If merge conflicts, read the intent files in `.claude/skills/add-gmail/modify/` and resolve manually.

**Step 3: Build and verify**

```bash
npm run build
```

Expected: Clean TypeScript build with no errors.

**Step 4: GCP Project Setup (user action)**

The user must:
1. Go to https://console.cloud.google.com → create project
2. Enable Gmail API, Google Drive API, Google Calendar API
3. Create OAuth consent screen (External, add test user email)
4. Add scopes: `gmail.readonly`, `gmail.send`, `gmail.modify`, `drive.file`, `calendar.events`
5. Create OAuth client ID (Desktop app) → download JSON
6. Save as `~/.gmail-mcp/gcp-oauth.keys.json`

**Step 5: OAuth authorization**

```bash
mkdir -p ~/.gmail-mcp
npx -y @gongrzhe/server-gmail-autoauth-mcp auth
```

This opens a browser for Google sign-in. User grants access. Credentials saved to `~/.gmail-mcp/credentials.json`.

**Step 6: Commit**

```bash
git add src/channels/gmail.ts src/channels/gmail.test.ts src/index.ts src/container-runner.ts container/agent-runner/src/index.ts package.json package-lock.json .nanoclaw/
git commit -m "feat: apply add-gmail skill — Gmail channel integration"
```

---

### Task 2: Create google-workspace skill directory structure

**Purpose:** Set up the skill directory following the x-integration pattern.

**Files:**
- Create: `.claude/skills/google-workspace/SKILL.md`

**Step 1: Create the skill directory and SKILL.md**

```bash
mkdir -p .claude/skills/google-workspace/scripts
```

Write `.claude/skills/google-workspace/SKILL.md`:

```markdown
---
name: google-workspace
description: Google Drive and Calendar access via IPC. Provides MCP tools for container agents to upload/download Drive files and manage Calendar events. OAuth tokens stay on host.
---

# Google Workspace Integration

Provides Drive and Calendar access to container agents via IPC (split architecture).

## Prerequisites

- Gmail skill applied (`add-gmail`)
- GCP project with Drive API and Calendar API enabled
- OAuth credentials with `drive.file` and `calendar.events` scopes
- Environment variables in `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`

## Setup

### 1. Get OAuth credentials for Drive/Calendar

If you already set up Gmail OAuth, use the same GCP project. Add Drive and Calendar scopes to the consent screen, then run the setup script:

```bash
npx tsx .claude/skills/google-workspace/scripts/setup.ts
```

This opens a browser for OAuth consent, then prints the refresh token. Add to `.env`:

```
GOOGLE_CLIENT_ID=your_client_id
GOOGLE_CLIENT_SECRET=your_client_secret
GOOGLE_REFRESH_TOKEN=your_refresh_token
```

### 2. Rebuild and restart

```bash
cd container && ./build.sh && cd ..
npm run build
launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # macOS
```

## MCP Tools (available as mcp__nanoclaw__*)

| Tool | Description |
|------|-------------|
| `drive_upload` | Upload a file from container workspace to Google Drive |
| `drive_download` | Download a file from Google Drive to container workspace |
| `drive_ensure_folder` | Create a folder path on Drive (e.g., "2026-03/Reports") |
| `calendar_check` | Get free/busy slots for a date range |
| `calendar_create` | Create a calendar event |
| `gmail_send_reply` | Send a reply to a Gmail thread (main group only) |

## Architecture

Container → IPC task file → Host picks up → Host runs googleapis script → Result written to IPC → Container polls result.

All Google API calls happen on host. Container never sees OAuth tokens.
```

**Step 2: Commit**

```bash
git add .claude/skills/google-workspace/
git commit -m "feat: scaffold google-workspace skill directory"
```

---

### Task 3: Create shared Google OAuth helper

**Purpose:** Shared utility for all google-workspace scripts to authenticate with googleapis.

**Files:**
- Create: `.claude/skills/google-workspace/lib/auth.ts`

**Step 1: Write the auth helper**

Create `.claude/skills/google-workspace/lib/auth.ts`:

```typescript
/**
 * Shared Google OAuth helper for google-workspace scripts.
 * Reads credentials from .env via readEnvFile pattern.
 * Runs on the host only — never in the container.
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
```

**Step 2: Commit**

```bash
git add .claude/skills/google-workspace/lib/
git commit -m "feat: add google-workspace shared auth helper"
```

---

### Task 4: Create OAuth setup script

**Purpose:** Interactive script to get Google OAuth refresh token for Drive/Calendar.

**Files:**
- Create: `.claude/skills/google-workspace/scripts/setup.ts`

**Step 1: Write the setup script**

Create `.claude/skills/google-workspace/scripts/setup.ts`:

```typescript
/**
 * Interactive OAuth setup for Google Workspace integration.
 * Opens browser for consent, captures refresh token.
 *
 * Usage: npx tsx .claude/skills/google-workspace/scripts/setup.ts
 */
import fs from 'fs';
import http from 'http';
import open from 'open';
import path from 'path';
import { google } from 'googleapis';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
];

const PORT = 3847;
const REDIRECT_URI = `http://localhost:${PORT}/callback`;

async function main(): Promise<void> {
  // Read client ID/secret from .env or prompt
  const envFile = path.join(process.cwd(), '.env');
  let clientId = '';
  let clientSecret = '';

  if (fs.existsSync(envFile)) {
    const content = fs.readFileSync(envFile, 'utf-8');
    for (const line of content.split('\n')) {
      if (line.startsWith('GOOGLE_CLIENT_ID=')) clientId = line.split('=')[1].trim();
      if (line.startsWith('GOOGLE_CLIENT_SECRET=')) clientSecret = line.split('=')[1].trim();
    }
  }

  if (!clientId || !clientSecret) {
    console.error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET in .env');
    console.error('Add them first, then re-run this script.');
    process.exit(1);
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });

  console.log('\nOpening browser for Google OAuth...');
  console.log('If the browser does not open, visit this URL:\n');
  console.log(authUrl + '\n');

  // Start local server to capture the callback
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, `http://localhost:${PORT}`);
    if (url.pathname !== '/callback') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const code = url.searchParams.get('code');
    if (!code) {
      res.writeHead(400);
      res.end('Missing authorization code');
      return;
    }

    try {
      const { tokens } = await oauth2Client.getToken(code);
      const refreshToken = tokens.refresh_token;

      if (!refreshToken) {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1>Error</h1><p>No refresh token received. Try revoking app access in Google Account settings and re-run.</p>');
        console.error('No refresh token received. Revoke access and retry.');
        server.close();
        process.exit(1);
      }

      // Append to .env
      let envContent = '';
      if (fs.existsSync(envFile)) {
        envContent = fs.readFileSync(envFile, 'utf-8');
      }

      // Replace or append GOOGLE_REFRESH_TOKEN
      if (envContent.includes('GOOGLE_REFRESH_TOKEN=')) {
        envContent = envContent.replace(
          /GOOGLE_REFRESH_TOKEN=.*/,
          `GOOGLE_REFRESH_TOKEN=${refreshToken}`,
        );
      } else {
        envContent += `\nGOOGLE_REFRESH_TOKEN=${refreshToken}\n`;
      }
      fs.writeFileSync(envFile, envContent);

      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>Success!</h1><p>Google Workspace authorized. You can close this tab.</p>');

      console.log('\n✓ OAuth successful! Refresh token saved to .env');
      console.log('  GOOGLE_REFRESH_TOKEN has been added/updated.\n');

      server.close();
      process.exit(0);
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'text/html' });
      res.end(`<h1>Error</h1><p>${err.message}</p>`);
      console.error('OAuth error:', err.message);
      server.close();
      process.exit(1);
    }
  });

  server.listen(PORT, () => {
    open(authUrl).catch(() => {
      console.log('Could not open browser automatically. Please visit the URL above.');
    });
  });
}

main().catch((err) => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
```

**Step 2: Commit**

```bash
git add .claude/skills/google-workspace/scripts/setup.ts
git commit -m "feat: add google-workspace OAuth setup script"
```

---

### Task 5: Create Drive scripts (upload, download, ensure-folder)

**Purpose:** Host-side scripts that execute Google Drive API calls.

**Files:**
- Create: `.claude/skills/google-workspace/scripts/drive-upload.ts`
- Create: `.claude/skills/google-workspace/scripts/drive-download.ts`
- Create: `.claude/skills/google-workspace/scripts/drive-ensure-folder.ts`

**Step 1: Write drive-upload.ts**

```typescript
/**
 * Upload a file to Google Drive.
 * Input (stdin JSON): { filePath: string, driveFolderPath: string, fileName?: string }
 * Output (stdout JSON): { success, message, data: { fileId, webViewLink } }
 */
import fs from 'fs';
import path from 'path';
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  filePath: string;
  driveFolderPath: string;
  fileName?: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  if (!fs.existsSync(input.filePath)) {
    writeResult({ success: false, message: `File not found: ${input.filePath}` });
    return;
  }

  // Ensure the folder exists (or find it)
  let folderId = 'root';
  const parts = input.driveFolderPath.split('/').filter(Boolean);

  for (const part of parts) {
    const query = `name='${part}' and '${folderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const res = await drive.files.list({ q: query, fields: 'files(id, name)' });

    if (res.data.files && res.data.files.length > 0) {
      folderId = res.data.files[0].id!;
    } else {
      // Create folder
      const folder = await drive.files.create({
        requestBody: {
          name: part,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [folderId],
        },
        fields: 'id',
      });
      folderId = folder.data.id!;
    }
  }

  const fileName = input.fileName || path.basename(input.filePath);

  // Check if file already exists in folder (update instead of create)
  const existingQuery = `name='${fileName}' and '${folderId}' in parents and trashed=false`;
  const existing = await drive.files.list({ q: existingQuery, fields: 'files(id)' });

  let fileId: string;
  let webViewLink: string | undefined;

  if (existing.data.files && existing.data.files.length > 0) {
    // Update existing file
    fileId = existing.data.files[0].id!;
    const updated = await drive.files.update({
      fileId,
      media: {
        body: fs.createReadStream(input.filePath),
      },
      fields: 'id, webViewLink',
    });
    webViewLink = updated.data.webViewLink || undefined;
  } else {
    // Create new file
    const created = await drive.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
      },
      media: {
        body: fs.createReadStream(input.filePath),
      },
      fields: 'id, webViewLink',
    });
    fileId = created.data.id!;
    webViewLink = created.data.webViewLink || undefined;
  }

  writeResult({
    success: true,
    message: `Uploaded ${fileName} to Drive`,
    data: { fileId, webViewLink },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive upload failed: ${err.message}` });
});
```

**Step 2: Write drive-download.ts**

```typescript
/**
 * Download a file from Google Drive.
 * Input (stdin JSON): { fileId: string, destPath: string }
 * Output (stdout JSON): { success, message, data: { localPath } }
 */
import fs from 'fs';
import path from 'path';
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  fileId: string;
  destPath: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  fs.mkdirSync(path.dirname(input.destPath), { recursive: true });

  const res = await drive.files.get(
    { fileId: input.fileId, alt: 'media' },
    { responseType: 'stream' },
  );

  const dest = fs.createWriteStream(input.destPath);
  await new Promise<void>((resolve, reject) => {
    (res.data as NodeJS.ReadableStream).pipe(dest);
    dest.on('finish', resolve);
    dest.on('error', reject);
  });

  writeResult({
    success: true,
    message: `Downloaded to ${input.destPath}`,
    data: { localPath: input.destPath },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive download failed: ${err.message}` });
});
```

**Step 3: Write drive-ensure-folder.ts**

```typescript
/**
 * Ensure a folder path exists on Google Drive.
 * Input (stdin JSON): { folderPath: string }
 * Output (stdout JSON): { success, message, data: { folderId } }
 */
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  folderPath: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  let folderId = 'root';
  const parts = input.folderPath.split('/').filter(Boolean);

  for (const part of parts) {
    const query = `name='${part}' and '${folderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const res = await drive.files.list({ q: query, fields: 'files(id, name)' });

    if (res.data.files && res.data.files.length > 0) {
      folderId = res.data.files[0].id!;
    } else {
      const folder = await drive.files.create({
        requestBody: {
          name: part,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [folderId],
        },
        fields: 'id',
      });
      folderId = folder.data.id!;
    }
  }

  writeResult({
    success: true,
    message: `Folder ensured: ${input.folderPath}`,
    data: { folderId },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive folder creation failed: ${err.message}` });
});
```

**Step 4: Commit**

```bash
git add .claude/skills/google-workspace/scripts/drive-*.ts
git commit -m "feat: add Drive scripts (upload, download, ensure-folder)"
```

---

### Task 6: Create Calendar scripts (check, create)

**Purpose:** Host-side scripts for Google Calendar API calls.

**Files:**
- Create: `.claude/skills/google-workspace/scripts/calendar-check.ts`
- Create: `.claude/skills/google-workspace/scripts/calendar-create.ts`

**Step 1: Write calendar-check.ts**

```typescript
/**
 * Check calendar availability.
 * Input (stdin JSON): { startDate: string, endDate: string }
 * Output (stdout JSON): { success, message, data: { busySlots[], freeSlots[] } }
 */
import { getCalendarClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  startDate: string;
  endDate: string;
}

interface TimeSlot {
  start: string;
  end: string;
}

async function main() {
  const input = readInput<Input>();
  const calendar = getCalendarClient();

  const timeMin = new Date(input.startDate).toISOString();
  const timeMax = new Date(input.endDate).toISOString();

  // Get all events in range
  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin,
    timeMax,
    singleEvents: true,
    orderBy: 'startTime',
  });

  const events = res.data.items || [];
  const busySlots: TimeSlot[] = events
    .filter((e) => e.start?.dateTime && e.end?.dateTime)
    .map((e) => ({
      start: e.start!.dateTime!,
      end: e.end!.dateTime!,
    }));

  // Calculate free slots (9am-6pm workday windows)
  const freeSlots: TimeSlot[] = [];
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);

  for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    const dayStart = new Date(d);
    dayStart.setHours(9, 0, 0, 0);
    const dayEnd = new Date(d);
    dayEnd.setHours(18, 0, 0, 0);

    // Skip weekends
    if (dayStart.getDay() === 0 || dayStart.getDay() === 6) continue;

    // Find free windows in this day
    let cursor = dayStart.getTime();
    const dayBusy = busySlots.filter((b) => {
      const bs = new Date(b.start).getTime();
      const be = new Date(b.end).getTime();
      return bs < dayEnd.getTime() && be > dayStart.getTime();
    });

    for (const busy of dayBusy) {
      const bs = Math.max(new Date(busy.start).getTime(), dayStart.getTime());
      if (cursor < bs) {
        freeSlots.push({
          start: new Date(cursor).toISOString(),
          end: new Date(bs).toISOString(),
        });
      }
      cursor = Math.max(cursor, new Date(busy.end).getTime());
    }

    if (cursor < dayEnd.getTime()) {
      freeSlots.push({
        start: new Date(cursor).toISOString(),
        end: dayEnd.toISOString(),
      });
    }
  }

  writeResult({
    success: true,
    message: `Found ${busySlots.length} busy slots and ${freeSlots.length} free slots`,
    data: { busySlots, freeSlots },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Calendar check failed: ${err.message}` });
});
```

**Step 2: Write calendar-create.ts**

```typescript
/**
 * Create a calendar event.
 * Input (stdin JSON): { title, start, end, attendees?, description? }
 * Output (stdout JSON): { success, message, data: { eventId, eventLink } }
 */
import { getCalendarClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  title: string;
  start: string;
  end: string;
  attendees?: string[];
  description?: string;
}

async function main() {
  const input = readInput<Input>();
  const calendar = getCalendarClient();

  const event = await calendar.events.insert({
    calendarId: 'primary',
    requestBody: {
      summary: input.title,
      description: input.description,
      start: { dateTime: new Date(input.start).toISOString() },
      end: { dateTime: new Date(input.end).toISOString() },
      attendees: input.attendees?.map((email) => ({ email })),
    },
  });

  writeResult({
    success: true,
    message: `Event created: ${input.title}`,
    data: {
      eventId: event.data.id,
      eventLink: event.data.htmlLink,
    },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Calendar event creation failed: ${err.message}` });
});
```

**Step 3: Commit**

```bash
git add .claude/skills/google-workspace/scripts/calendar-*.ts
git commit -m "feat: add Calendar scripts (check, create)"
```

---

### Task 7: Create Gmail send-reply script

**Purpose:** Host-side script to send Gmail replies via the API.

**Files:**
- Create: `.claude/skills/google-workspace/scripts/gmail-send-reply.ts`

**Step 1: Write gmail-send-reply.ts**

```typescript
/**
 * Send a reply to a Gmail thread.
 * Input (stdin JSON): { threadId, to, subject, body }
 * Output (stdout JSON): { success, message, data: { messageId } }
 */
import { getGmailClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  threadId: string;
  to: string;
  subject: string;
  body: string;
}

function createRawEmail(to: string, subject: string, body: string, threadId: string): string {
  const lines = [
    `To: ${to}`,
    `Subject: Re: ${subject}`,
    `In-Reply-To: ${threadId}`,
    `References: ${threadId}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    body,
  ];
  return Buffer.from(lines.join('\r\n')).toString('base64url');
}

async function main() {
  const input = readInput<Input>();
  const gmail = getGmailClient();

  const raw = createRawEmail(input.to, input.subject, input.body, input.threadId);

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: {
      raw,
      threadId: input.threadId,
    },
  });

  writeResult({
    success: true,
    message: `Reply sent to ${input.to}`,
    data: { messageId: res.data.id },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Gmail send failed: ${err.message}` });
});
```

**Step 2: Commit**

```bash
git add .claude/skills/google-workspace/scripts/gmail-send-reply.ts
git commit -m "feat: add Gmail send-reply script"
```

---

### Task 8: Create host.ts IPC handler

**Purpose:** The main IPC handler that dispatches `gw_*` messages to the correct script. Follows the exact pattern of `.claude/skills/x-integration/host.ts`.

**Files:**
- Create: `.claude/skills/google-workspace/host.ts`

**Step 1: Write host.ts**

```typescript
/**
 * Google Workspace IPC Handler
 *
 * Handles all gw_* IPC messages from container agents.
 * Dispatches to script subprocesses that use googleapis.
 * Follows the same pattern as x-integration/host.ts.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  transport: { target: 'pino-pretty', options: { colorize: true } },
});

interface ScriptResult {
  success: boolean;
  message: string;
  data?: unknown;
}

async function runScript(script: string, args: object): Promise<ScriptResult> {
  const scriptPath = path.join(
    process.cwd(),
    '.claude',
    'skills',
    'google-workspace',
    'scripts',
    `${script}.ts`,
  );

  return new Promise((resolve) => {
    const proc = spawn('npx', ['tsx', scriptPath], {
      cwd: process.cwd(),
      env: { ...process.env, NANOCLAW_ROOT: process.cwd() },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    proc.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    proc.stdin.write(JSON.stringify(args));
    proc.stdin.end();

    const timer = setTimeout(() => {
      proc.kill('SIGTERM');
      resolve({ success: false, message: 'Script timed out (120s)' });
    }, 120000);

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ success: false, message: `Script exited with code: ${code}` });
        return;
      }
      try {
        const lines = stdout.trim().split('\n');
        resolve(JSON.parse(lines[lines.length - 1]));
      } catch {
        resolve({
          success: false,
          message: `Failed to parse output: ${stdout.slice(0, 200)}`,
        });
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ success: false, message: `Failed to spawn: ${err.message}` });
    });
  });
}

function writeResult(
  dataDir: string,
  sourceGroup: string,
  requestId: string,
  result: ScriptResult,
): void {
  const resultsDir = path.join(dataDir, 'ipc', sourceGroup, 'gw_results');
  fs.mkdirSync(resultsDir, { recursive: true });
  fs.writeFileSync(
    path.join(resultsDir, `${requestId}.json`),
    JSON.stringify(result),
  );
}

/**
 * Handle Google Workspace IPC messages.
 *
 * @returns true if message was handled, false if not a gw_* message
 */
export async function handleGoogleWorkspaceIpc(
  data: Record<string, unknown>,
  sourceGroup: string,
  isMain: boolean,
  dataDir: string,
): Promise<boolean> {
  const type = data.type as string;

  if (!type?.startsWith('gw_')) {
    return false;
  }

  const requestId = data.requestId as string;
  if (!requestId) {
    logger.warn({ type }, 'Google Workspace request blocked: missing requestId');
    return true;
  }

  logger.info({ type, requestId, sourceGroup }, 'Processing Google Workspace request');

  let result: ScriptResult;

  switch (type) {
    case 'gw_drive_upload':
      if (!data.filePath || !data.driveFolderPath) {
        result = { success: false, message: 'Missing filePath or driveFolderPath' };
        break;
      }
      result = await runScript('drive-upload', {
        filePath: data.filePath,
        driveFolderPath: data.driveFolderPath,
        fileName: data.fileName,
      });
      break;

    case 'gw_drive_download':
      if (!data.fileId || !data.destPath) {
        result = { success: false, message: 'Missing fileId or destPath' };
        break;
      }
      result = await runScript('drive-download', {
        fileId: data.fileId,
        destPath: data.destPath,
      });
      break;

    case 'gw_drive_ensure_folder':
      if (!data.folderPath) {
        result = { success: false, message: 'Missing folderPath' };
        break;
      }
      result = await runScript('drive-ensure-folder', {
        folderPath: data.folderPath,
      });
      break;

    case 'gw_calendar_check':
      if (!data.startDate || !data.endDate) {
        result = { success: false, message: 'Missing startDate or endDate' };
        break;
      }
      result = await runScript('calendar-check', {
        startDate: data.startDate,
        endDate: data.endDate,
      });
      break;

    case 'gw_calendar_create':
      if (!data.title || !data.start || !data.end) {
        result = { success: false, message: 'Missing title, start, or end' };
        break;
      }
      result = await runScript('calendar-create', {
        title: data.title,
        start: data.start,
        end: data.end,
        attendees: data.attendees,
        description: data.description,
      });
      break;

    case 'gw_gmail_send_reply':
      // Only main group can send Gmail replies
      if (!isMain) {
        logger.warn({ sourceGroup, type }, 'Gmail send blocked: not main group');
        result = { success: false, message: 'Only the main group can send Gmail replies' };
        break;
      }
      if (!data.threadId || !data.to || !data.subject || !data.body) {
        result = { success: false, message: 'Missing threadId, to, subject, or body' };
        break;
      }
      result = await runScript('gmail-send-reply', {
        threadId: data.threadId,
        to: data.to,
        subject: data.subject,
        body: data.body,
      });
      break;

    default:
      return false;
  }

  writeResult(dataDir, sourceGroup, requestId, result);
  if (result.success) {
    logger.info({ type, requestId }, 'Google Workspace request completed');
  } else {
    logger.error({ type, requestId, message: result.message }, 'Google Workspace request failed');
  }
  return true;
}
```

**Step 2: Commit**

```bash
git add .claude/skills/google-workspace/host.ts
git commit -m "feat: add google-workspace host IPC handler"
```

---

### Task 9: Wire host.ts into src/ipc.ts

**Purpose:** Connect the google-workspace IPC handler to the main IPC dispatcher.

**Files:**
- Modify: `src/ipc.ts` (2 changes: import + dispatch in default case)

**Step 1: Read current src/ipc.ts to understand the exact location**

The current `processTaskIpc()` has a `switch(data.type)` with cases: `schedule_task`, `pause_task`, `resume_task`, `cancel_task`, `refresh_groups`, `register_group`, and a `default` that logs unknown type.

**Step 2: Add import at top of src/ipc.ts**

After the existing imports, add:

```typescript
import { handleGoogleWorkspaceIpc } from '../.claude/skills/google-workspace/host.js';
```

Note: `.js` extension because NanoClaw uses ESM.

**Step 3: Replace the default case in processTaskIpc()**

Change the current:
```typescript
    default:
      logger.warn({ type: data.type }, 'Unknown IPC task type');
```

To:
```typescript
    default: {
      // Try google-workspace handler
      const handled = await handleGoogleWorkspaceIpc(
        data as Record<string, unknown>,
        sourceGroup,
        isMain,
        DATA_DIR,
      );
      if (!handled) {
        logger.warn({ type: data.type }, 'Unknown IPC task type');
      }
      break;
    }
```

**Step 4: Build and verify**

```bash
npm run build
```

Expected: Clean build. (The handler won't be called until MCP tools are wired in Task 10.)

**Step 5: Commit**

```bash
git add src/ipc.ts
git commit -m "feat: wire google-workspace IPC handler into main dispatcher"
```

---

### Task 10: Add Google Workspace MCP tools to ipc-mcp-stdio.ts

**Purpose:** Register new MCP tools that container agents can call via `mcp__nanoclaw__*`. These tools write IPC task files and poll for results, same as the existing MCP tools.

**Files:**
- Modify: `container/agent-runner/src/ipc-mcp-stdio.ts`

**Step 1: Add result waiting infrastructure**

After the existing constants at the top, add:

```typescript
const GW_RESULTS_DIR = path.join(IPC_DIR, 'gw_results');

async function waitForGwResult(
  requestId: string,
  maxWait = 120000,
): Promise<{ success: boolean; message: string; data?: unknown }> {
  const resultFile = path.join(GW_RESULTS_DIR, `${requestId}.json`);
  const pollInterval = 1000;
  let elapsed = 0;

  while (elapsed < maxWait) {
    if (fs.existsSync(resultFile)) {
      try {
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf-8'));
        fs.unlinkSync(resultFile);
        return result;
      } catch (err) {
        return { success: false, message: `Failed to read result: ${err}` };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
    elapsed += pollInterval;
  }

  return { success: false, message: 'Request timed out (120s)' };
}

function generateRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
```

**Step 2: Add drive_upload tool**

After the `register_group` tool definition, add:

```typescript
server.tool(
  'drive_upload',
  'Upload a file from the workspace to Google Drive. Creates parent folders automatically.',
  {
    file_path: z.string().describe('Path to the file in the workspace (e.g., /workspace/group/report.xlsx)'),
    drive_folder_path: z.string().describe('Drive folder path (e.g., "2026-03/Reports")'),
    file_name: z.string().optional().describe('Override filename on Drive (defaults to source filename)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-upload');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_upload',
      requestId,
      filePath: args.file_path,
      driveFolderPath: args.drive_folder_path,
      fileName: args.file_name,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 3: Add drive_download tool**

```typescript
server.tool(
  'drive_download',
  'Download a file from Google Drive to the workspace.',
  {
    file_id: z.string().describe('Google Drive file ID'),
    dest_path: z.string().describe('Destination path in workspace (e.g., /workspace/group/existing-report.xlsx)'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-download');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_download',
      requestId,
      fileId: args.file_id,
      destPath: args.dest_path,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 4: Add drive_ensure_folder tool**

```typescript
server.tool(
  'drive_ensure_folder',
  'Create a folder path on Google Drive if it does not exist.',
  {
    folder_path: z.string().describe('Folder path to create (e.g., "2026-03/Reports")'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-folder');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_drive_ensure_folder',
      requestId,
      folderPath: args.folder_path,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 5: Add calendar_check tool**

```typescript
server.tool(
  'calendar_check',
  'Check Google Calendar availability. Returns busy and free slots for a date range (9am-6pm workdays).',
  {
    start_date: z.string().describe('Start date (ISO format, e.g., "2026-03-01")'),
    end_date: z.string().describe('End date (ISO format, e.g., "2026-03-08")'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-cal-check');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_calendar_check',
      requestId,
      startDate: args.start_date,
      endDate: args.end_date,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 6: Add calendar_create tool**

```typescript
server.tool(
  'calendar_create',
  'Create a Google Calendar event.',
  {
    title: z.string().describe('Event title'),
    start: z.string().describe('Start time (ISO format)'),
    end: z.string().describe('End time (ISO format)'),
    attendees: z.array(z.string()).optional().describe('List of attendee email addresses'),
    description: z.string().optional().describe('Event description'),
  },
  async (args) => {
    const requestId = generateRequestId('gw-cal-create');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_calendar_create',
      requestId,
      title: args.title,
      start: args.start,
      end: args.end,
      attendees: args.attendees,
      description: args.description,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 7: Add gmail_send_reply tool**

```typescript
server.tool(
  'gmail_send_reply',
  'Send a reply to a Gmail thread. Main group only.',
  {
    thread_id: z.string().describe('Gmail thread ID to reply to'),
    to: z.string().describe('Recipient email address'),
    subject: z.string().describe('Email subject (without Re: prefix)'),
    body: z.string().describe('Reply body text'),
  },
  async (args) => {
    if (!isMain) {
      return {
        content: [{ type: 'text' as const, text: 'Only the main group can send Gmail replies.' }],
        isError: true,
      };
    }

    const requestId = generateRequestId('gw-gmail-reply');
    writeIpcFile(TASKS_DIR, {
      type: 'gw_gmail_send_reply',
      requestId,
      threadId: args.thread_id,
      to: args.to,
      subject: args.subject,
      body: args.body,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForGwResult(requestId);
    return {
      content: [{ type: 'text' as const, text: result.success
        ? `${result.message}\n${JSON.stringify(result.data)}`
        : result.message }],
      isError: !result.success,
    };
  },
);
```

**Step 8: Build and verify**

```bash
npm run build
```

Expected: Clean build.

**Step 9: Commit**

```bash
git add container/agent-runner/src/ipc-mcp-stdio.ts
git commit -m "feat: add Google Workspace MCP tools (Drive, Calendar, Gmail reply)"
```

---

### Task 11: Add container dependencies and rebuild

**Purpose:** Add `exceljs` and `pdf-parse` to the container for xlsx generation and PDF parsing.

**Files:**
- Modify: `container/agent-runner/package.json`

**Step 1: Add dependencies**

```bash
cd container/agent-runner && npm install exceljs pdf-parse && cd ../..
```

**Step 2: Rebuild container image**

```bash
cd container && ./build.sh && cd ..
```

Expected: Build completes successfully.

**Step 3: Commit**

```bash
git add container/agent-runner/package.json container/agent-runner/package-lock.json
git commit -m "feat: add exceljs and pdf-parse to agent container"
```

---

### Task 12: Create email-research-workflow container skill

**Purpose:** The SKILL.md that instructs the agent on how to process business emails — classification, research, xlsx generation, WhatsApp summary, and confirmation handling.

**Files:**
- Create: `container/skills/email-research-workflow/SKILL.md`

**Step 1: Write the SKILL.md**

Create `container/skills/email-research-workflow/SKILL.md` with the full agent workflow instructions. This is the core intelligence of the system.

```markdown
---
name: email-research-workflow
description: Automated email research and analysis. When a Gmail message arrives, classify it, research the sender/company, generate an xlsx report on Drive, and send a WhatsApp summary with a draft reply.
---

# Email Research & Analysis Workflow

When you receive a message from a Gmail channel (JID starts with `gmail:`), follow this workflow.

## Step 1: Classify the Email

Determine the email type based on subject, body, and attachment types:

| Type | Signals |
|------|---------|
| Pitch deck | PDF/PPTX attachment + subject contains "deck", "pitch", "investment", "series", "raise" |
| Vendor/sales proposal | Subject contains "proposal", "quote", "pricing", "demo", "trial" |
| Client brief/RFP | Subject contains "RFP", "brief", "requirements", "project", "scope" |
| Meeting request | Subject contains "meeting", "call", "sync", "catch up", "coffee", or has calendar attachment |
| General business | Everything else |

## Step 2: Parse Attachments (if any)

For PDF attachments:
```bash
node -e "
const pdf = require('pdf-parse');
const fs = require('fs');
const data = fs.readFileSync('/workspace/group/attachment.pdf');
pdf(data).then(d => console.log(d.text.slice(0, 10000)));
"
```

For large PDFs (50+ pages), parse in chunks and summarize.

If unsupported format (docx, zip, etc.), note it in the report and analyze the email body only.

## Step 3: Deep Research

Use WebSearch and WebFetch for each dimension based on email type:

**All types:**
- Sender name + "LinkedIn" → role, company, background
- Company name → website, size, industry, recent news
- Company name + "Twitter" OR "X" → social presence

**Pitch deck additionally:**
- Company name + "competitors"
- Market/industry + "market size"
- Founding team names + background
- Company name + "funding", "traction"
- Verify claims from the deck against public data

**Vendor/sales proposal additionally:**
- Product name + "alternatives", "competitors"
- Product name + "reviews", "case studies"
- Product name + "pricing comparison"

**Client brief/RFP additionally:**
- Industry + "similar projects"
- Scope terms + "timeline benchmarks"
- Client company + "recent projects"

**Meeting request additionally:**
- All attendee names + "LinkedIn"
- Agenda topics background

## Step 4: Generate XLSX Report

### 4a. Ensure Drive folder

```
Call mcp__nanoclaw__drive_ensure_folder with folder_path: "YYYY-MM/Reports"
```

(Use current year-month, e.g., "2026-03/Reports")

### 4b. Download existing workbook (if any)

Try to download the existing month's workbook. If it doesn't exist, create a new one.

### 4c. Generate the workbook

Write a Node.js script to `/workspace/group/generate-report.js` and run it:

```bash
node /workspace/group/generate-report.js
```

The script should use exceljs to create/update the workbook with:

**Master "Dashboard" sheet** — append one row:
| Date | Sender | Company | Type | Subject | Score | Key Takeaway | Risk Flags | Action | Detail Sheet |

**Detail sheet** (named "YYYY-MM-DD Sender-Name"):
- Header: Sender, company, date, subject, email type
- Email Summary: 3-5 sentences
- Attachment Analysis: Key points with page/slide references
- Research Findings: Organized by dimension
- Social Context: Sender role, company size, LinkedIn/X activity
- Draft Response: Suggested reply text
- Metadata: Sources used, confidence level, timestamp

### 4d. Upload to Drive

```
Call mcp__nanoclaw__drive_upload with:
  file_path: "/workspace/group/YYYY-MM-research-report.xlsx"
  drive_folder_path: "YYYY-MM/Reports"
  file_name: "YYYY-MM-research-report.xlsx"
```

Save the returned `webViewLink` for the WhatsApp summary.

## Step 5: Check Calendar (if meeting implied)

If the email type is "Meeting request" or the body suggests scheduling:

```
Call mcp__nanoclaw__calendar_check with:
  start_date: today
  end_date: 7 days from today
```

Format the free slots for inclusion in the WhatsApp summary.

## Step 6: Send WhatsApp Summary

Use `mcp__nanoclaw__send_message` with this format:

```
New Email Analyzed

From: [Sender Name] ([Company])
Type: [Classification]
Subject: [Subject]

Key Takeaway: [2-3 sentences summarizing findings]

Risk Flags: [Notable concerns or "None"]

Research Score: [X/10]

Full Report: [Drive webViewLink]

Calendar: [Free slots or "No meeting requested"]

---
Draft Reply:
"[Suggested response text]"
---

Reply with:
SEND - send the draft as-is
EDIT: [your changes] - modify then send
SCHEDULE: [time] - also create calendar event
SKIP - don't reply
```

## Step 7: Handle User Response

When the user replies:

**SEND** — Call `mcp__nanoclaw__gmail_send_reply` with the draft reply as-is.

**EDIT: [changes]** — Incorporate the user's changes into the draft, then call `mcp__nanoclaw__gmail_send_reply`.

**SCHEDULE: [time]** — Call `mcp__nanoclaw__gmail_send_reply` to send the email, then call `mcp__nanoclaw__calendar_create` to create a calendar event at the specified time.

**SKIP** — Acknowledge and take no action. The report is already on Drive.

## Important Notes

- Always use `mcp__nanoclaw__send_message` for WhatsApp (not stdout)
- Research score: 1-3 low confidence, 4-6 moderate, 7-10 high confidence
- If Drive upload fails, save the xlsx locally and note the failure in WhatsApp summary
- If any Google API call fails, continue with available data and report what worked
- Keep research focused — don't spend more than 5-7 WebSearch calls per email
- For repeat senders, mention that you've seen them before if their name appears in previous reports
```

**Step 2: Commit**

```bash
git add container/skills/email-research-workflow/
git commit -m "feat: add email-research-workflow container skill (SKILL.md)"
```

---

### Task 13: Host build and full integration test

**Purpose:** Build everything, restart the service, and verify the full pipeline works.

**Step 1: Build TypeScript**

```bash
npm run build
```

Expected: Clean build with no errors.

**Step 2: Rebuild container**

```bash
cd container && ./build.sh && cd ..
```

Expected: Container builds with exceljs and pdf-parse available.

**Step 3: Google Workspace OAuth setup (user action)**

```bash
npx tsx .claude/skills/google-workspace/scripts/setup.ts
```

User must:
1. Ensure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are in `.env`
2. Run the script — browser opens for consent
3. Grant Drive and Calendar access
4. `GOOGLE_REFRESH_TOKEN` is saved to `.env`

**Step 4: Restart the service**

```bash
launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # macOS
# Linux: systemctl --user restart nanoclaw
```

Or for dev mode: `npm run dev`

**Step 5: Send test email**

Send a test email to the connected Gmail address. Subject: "Meeting request — Coffee chat about NanoClaw"

**Step 6: Monitor logs**

```bash
tail -f logs/nanoclaw.log | grep -iE "(gmail|email|gw_|drive|calendar)"
```

Expected flow:
1. Gmail channel picks up the email
2. Container spawns, agent reads SKILL.md
3. Agent classifies as "Meeting request"
4. Agent performs WebSearch research
5. Agent generates xlsx, uploads to Drive
6. Agent checks calendar availability
7. Agent sends WhatsApp summary
8. User replies SEND/EDIT/SCHEDULE/SKIP
9. Agent executes the action

**Step 7: Final commit**

```bash
git add -A
git commit -m "feat: complete email research workflow — full pipeline integration"
```

---

## Summary

| Task | Creates/Modifies | Purpose |
|------|-----------------|---------|
| 1 | `src/channels/gmail.ts`, `src/index.ts`, etc. | Apply add-gmail skill |
| 2 | `.claude/skills/google-workspace/SKILL.md` | Scaffold skill directory |
| 3 | `.claude/skills/google-workspace/lib/auth.ts` | Shared OAuth helper |
| 4 | `.claude/skills/google-workspace/scripts/setup.ts` | OAuth setup script |
| 5 | `.claude/skills/google-workspace/scripts/drive-*.ts` | Drive API scripts |
| 6 | `.claude/skills/google-workspace/scripts/calendar-*.ts` | Calendar API scripts |
| 7 | `.claude/skills/google-workspace/scripts/gmail-send-reply.ts` | Gmail reply script |
| 8 | `.claude/skills/google-workspace/host.ts` | IPC dispatcher |
| 9 | `src/ipc.ts` | Wire handler into main IPC |
| 10 | `container/agent-runner/src/ipc-mcp-stdio.ts` | Add MCP tools |
| 11 | `container/agent-runner/package.json` | Add exceljs + pdf-parse |
| 12 | `container/skills/email-research-workflow/SKILL.md` | Agent workflow instructions |
| 13 | Full build + test | Integration verification |
