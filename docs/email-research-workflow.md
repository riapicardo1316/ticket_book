# Email Research & Analysis Workflow

Automated pipeline that monitors Gmail, analyzes business emails, performs deep web research, generates structured xlsx reports on Google Drive, and sends WhatsApp summaries with draft replies for user confirmation.

## Table of Contents

1. [Architecture](#architecture)
2. [Skills Overview](#skills-overview)
3. [Data Flow](#data-flow)
4. [Skill 1: add-gmail](#skill-1-add-gmail)
5. [Skill 2: google-workspace](#skill-2-google-workspace)
6. [Skill 3: email-research-workflow](#skill-3-email-research-workflow)
7. [Container Changes](#container-changes)
8. [IPC Integration](#ipc-integration)
9. [MCP Tools Reference](#mcp-tools-reference)
10. [Setup Guide](#setup-guide)
11. [File Inventory](#file-inventory)
12. [Security](#security)
13. [Edge Cases](#edge-cases)

---

## Architecture

Three NanoClaw skills work together with a split architecture pattern: OAuth tokens and Google API calls stay on the host, while the agent in the container communicates via filesystem IPC.

```
Host (macOS)                              Container (Docker)
────────────────────                      ──────────────────────────
src/channels/gmail.ts                     container/skills/email-research-workflow/
  Polls inbox → delivers emails             SKILL.md (agent instructions)

src/ipc.ts                                container/agent-runner/src/ipc-mcp-stdio.ts
  processTaskIpc()                          MCP tools: drive_upload, drive_download,
    └─ dynamic import host.js                 drive_ensure_folder, calendar_check,
                                              calendar_create, gmail_send_reply
.claude/skills/google-workspace/
  host.ts    (IPC handler)
  lib/auth.ts (OAuth helpers)
  scripts/   (googleapis calls)
```

### Why split architecture?

OAuth tokens must stay on the host. The container gets no direct access to Google APIs. Instead:

1. Agent in container calls `mcp__nanoclaw__drive_upload` (MCP tool)
2. Tool writes an IPC task file to `/workspace/ipc/tasks/`
3. Host `src/ipc.ts` picks it up, dispatches to `handleGoogleWorkspaceIpc()`
4. Host script executes via `googleapis` with real OAuth tokens
5. Result written to `/workspace/ipc/<group>/gw_results/`
6. Container polls the result file and returns it to the agent

This follows the same pattern as the X (Twitter) integration.

---

## Skills Overview

| Skill | Type | Location | Purpose |
|-------|------|----------|---------|
| `add-gmail` | Host-level (existing) | `.claude/skills/add-gmail/` | Gmail as a channel, OAuth setup |
| `google-workspace` | Host-level (new) | `.claude/skills/google-workspace/` | Drive, Calendar, Gmail reply via IPC |
| `email-research-workflow` | Container-level (new) | `container/skills/email-research-workflow/` | Agent instructions for the full workflow |

---

## Data Flow

```
1. Email arrives in Gmail
   └─ gmail.ts polls (every 60s), picks up unread Primary emails

2. Container spawns for Gmail group
   └─ Agent reads email-research-workflow SKILL.md

3. Agent classifies email type
   └─ Pitch deck / Vendor proposal / Client brief / Meeting request / General

4. Agent parses attachments
   └─ PDF: node script using pdf-parse
   └─ Unsupported: analyzes email body only

5. Agent performs deep research
   └─ WebSearch: company, sender (LinkedIn), market, competitors
   └─ WebFetch: specific URLs found during search

6. Agent generates xlsx report
   └─ IPC: drive_ensure_folder → create month folder
   └─ IPC: drive_download → get existing workbook (if any)
   └─ Bash: node script using exceljs → generate workbook
   └─ IPC: drive_upload → push updated workbook to Drive

7. Agent checks calendar (if meeting implied)
   └─ IPC: calendar_check → get free/busy for next 7 days

8. Agent sends WhatsApp summary
   └─ IPC: send_message → structured summary to main group

9. User responds in WhatsApp
   └─ SEND / EDIT / SCHEDULE / SKIP

10. Agent executes confirmation
    └─ SEND: IPC gmail_send_reply
    └─ EDIT: modify draft → IPC gmail_send_reply
    └─ SCHEDULE: IPC gmail_send_reply + IPC calendar_create
    └─ SKIP: no action, report already on Drive
```

---

## Skill 1: add-gmail

Existing host-level skill that sets up Gmail as a NanoClaw channel.

### Gmail channel behavior

- **JID format:** `gmail:THREAD_ID`
- **Polling:** Every 60 seconds for `is:unread category:primary`
- **Filters out:** Promotions, OTPs, no-reply senders, self-sent emails
- **Message delivery:** Each email delivered as a message to the main group container
- **Reply sending:** Composes RFC 2822 reply via Gmail API

### Key file: `src/channels/gmail.ts`

```typescript
export class GmailChannel implements Channel {
  name = 'gmail';

  // Loads OAuth2 credentials from ~/.gmail-mcp/
  async connect(): Promise<void>;

  // Composes RFC 2822 reply with In-Reply-To/References headers
  async sendMessage(jid: string, text: string): Promise<void>;

  // Polls for unread Primary emails, extracts text body, delivers to agent
  private async pollForMessages(): Promise<void>;

  // Parses MIME parts, extracts text/plain, caches thread metadata
  private async processMessage(messageId: string): Promise<void>;
}
```

### OAuth scopes (from add-gmail)

- `gmail.readonly` — read incoming mail
- `gmail.send` — send replies after confirmation
- `gmail.modify` — mark processed emails, manage labels

---

## Skill 2: google-workspace

New host-level skill providing Drive and Calendar access to container agents via IPC.

### Directory structure

```
.claude/skills/google-workspace/
├── SKILL.md                    # User-facing documentation
├── host.ts                     # IPC handler (runs on host)
├── host.js                     # Compiled JS (loaded by dynamic import)
├── lib/
│   └── auth.ts                 # Shared OAuth helper
└── scripts/
    ├── setup.ts                # Interactive OAuth setup flow
    ├── drive-upload.ts         # Upload file to Drive
    ├── drive-download.ts       # Download file from Drive
    ├── drive-ensure-folder.ts  # Create folder path on Drive
    ├── calendar-check.ts       # Get free/busy slots
    ├── calendar-create.ts      # Create calendar event
    └── gmail-send-reply.ts     # Send reply to Gmail thread
```

### lib/auth.ts — Shared OAuth helper

Reads credentials from `.env` file directly (not `process.env`). Runs on the host only.

```typescript
// Reads .env file, returns values for specified keys
function readEnvFile(keys: string[]): Record<string, string>;

// Validates GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
export function getEnvVars(): EnvVars;

// Creates authenticated OAuth2 client using refresh token
export function getAuthClient(): OAuth2Client;

// Factory functions for Google API clients
export function getDriveClient(): drive_v3.Drive;
export function getCalendarClient(): calendar_v3.Calendar;
export function getGmailClient(): gmail_v1.Gmail;

// Script I/O helpers (stdin JSON → typed input, stdout JSON → result)
export function readInput<T>(): T;
export function writeResult(result: ScriptResult): void;
```

### host.ts — IPC handler

Intercepts `gw_*` IPC messages from containers and dispatches to script subprocesses.

```typescript
export async function handleGoogleWorkspaceIpc(
  data: Record<string, unknown>,
  sourceGroup: string,
  isMain: boolean,
  dataDir: string,
): Promise<boolean>;
```

**Dispatch table:**

| IPC type | Script | Authorization |
|----------|--------|---------------|
| `gw_drive_upload` | `drive-upload.ts` | All groups |
| `gw_drive_download` | `drive-download.ts` | All groups |
| `gw_drive_ensure_folder` | `drive-ensure-folder.ts` | All groups |
| `gw_calendar_check` | `calendar-check.ts` | All groups |
| `gw_calendar_create` | `calendar-create.ts` | All groups |
| `gw_gmail_send_reply` | `gmail-send-reply.ts` | Main group only |

**Script execution:**
- Spawned as child process via `npx tsx <script>`
- Input passed as JSON via stdin
- Output read from stdout (last line parsed as JSON)
- 120-second timeout per script
- Result written to `data/ipc/<group>/gw_results/<requestId>.json`

### scripts/setup.ts — OAuth setup

Interactive OAuth flow for Drive/Calendar/Gmail scopes.

```
Scopes requested:
  - drive.file         (create/upload files)
  - calendar.events    (read/write events)
  - gmail.send         (send replies)
  - gmail.modify       (mark as read)

Flow:
  1. Reads GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET from .env
  2. Starts HTTP server on port 3847
  3. Opens browser to Google consent URL
  4. Captures authorization code via /callback
  5. Exchanges code for refresh token
  6. Saves GOOGLE_REFRESH_TOKEN to .env
```

### scripts/drive-upload.ts

Uploads a file to Google Drive with automatic folder creation and update-if-exists.

| Field | Input | Output |
|-------|-------|--------|
| `filePath` | Local file path | `fileId` |
| `driveFolderPath` | e.g. `"2026-03/Reports"` | `webViewLink` |
| `fileName` | Optional override | |

Algorithm: Navigate/create parent folders recursively → check if file exists → update or create.

### scripts/drive-download.ts

Downloads a file from Drive by `fileId` to a local `destPath`. Streams the response to a file.

### scripts/drive-ensure-folder.ts

Creates a nested folder path on Drive (idempotent). Returns the `folderId` of the deepest folder.

### scripts/calendar-check.ts

Returns busy and free slots for a date range. Only considers workdays (Mon-Fri) from 9am to 6pm.

| Field | Input | Output |
|-------|-------|--------|
| `startDate` | ISO date | `busySlots[]` (start, end) |
| `endDate` | ISO date | `freeSlots[]` (start, end) |

### scripts/calendar-create.ts

Creates a Google Calendar event.

| Field | Input | Output |
|-------|-------|--------|
| `title` | Event title | `eventId` |
| `start` | ISO datetime | `eventLink` |
| `end` | ISO datetime | |
| `attendees` | Optional email list | |
| `description` | Optional text | |

### scripts/gmail-send-reply.ts

Sends an RFC 2822 reply to a Gmail thread. Sets `In-Reply-To` and `References` headers. Base64url encodes the message. Main group only.

---

## Skill 3: email-research-workflow

Container-level skill — a `SKILL.md` file synced into every agent container via `container-runner.ts`. The agent reads and follows it when processing Gmail messages.

### Location

```
container/skills/email-research-workflow/SKILL.md (188 lines)
```

### Step 1: Email classification

| Type | Detection signals |
|------|------------------|
| Pitch deck | PDF/PPTX attachment + "deck", "pitch", "investment", "series", "raise" |
| Vendor/sales proposal | "proposal", "quote", "pricing", "demo", "trial" |
| Client brief/RFP | "RFP", "brief", "requirements", "project", "scope" |
| Meeting request | "meeting", "call", "sync", "catch up", "coffee", or calendar attachment |
| General business | Everything else |

### Step 2: Parse attachments

- **PDF:** Uses `pdf-parse` via a Node.js script in `/workspace/group/`
- **Large PDFs (50+ pages):** Parsed in chunks and summarized
- **Unsupported formats:** Noted in report, email body analyzed only

### Step 3: Deep research

**All types:** Sender LinkedIn, company website/news, company X/Twitter presence.

**Type-specific research:**

| Type | Additional dimensions |
|------|-----------------------|
| Pitch deck | Competitors, market size, founding team, funding/traction, claim verification |
| Vendor/sales | Alternatives, reviews, case studies, pricing comparison |
| Client brief/RFP | Similar projects, timeline benchmarks, client recent projects |
| Meeting request | All attendee LinkedIn, agenda background |

Target: 5-7 WebSearch calls per email maximum.

### Step 4: XLSX report generation

Uses `exceljs` to generate a workbook with two sheet types:

**Master "Dashboard" sheet** — one row per processed email:

| Column | Content |
|--------|---------|
| Date | Email received date |
| Sender | Name + email |
| Company | Sender's company |
| Email Type | Classification |
| Subject | Email subject line |
| Research Score | 1-10 rating |
| Key Takeaway | One-line summary |
| Risk Flags | Notable concerns |
| Suggested Action | Recommended next step |
| Detail Sheet | Link to detail sheet |

**Per-email detail sheet** (named "YYYY-MM-DD Sender-Name"):

- Header block: sender, company, date, subject, type
- Email summary: 3-5 sentence distillation
- Attachment analysis: key points with page/slide references
- Research findings: organized by dimension
- Social context: sender role, company size, LinkedIn/X activity
- Draft response: suggested reply text
- Metadata: sources used, confidence level, timestamp

**Drive organization:**
```
Google Drive/
  2026-03/Reports/
    2026-03-research-report.xlsx
  2026-04/Reports/
    2026-04-research-report.xlsx
```

### Step 5: Calendar check (if meeting implied)

Calls `mcp__nanoclaw__calendar_check` for the next 7 days. Formats free slots for inclusion in WhatsApp summary.

### Step 6: WhatsApp summary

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

### Step 7: Handle user response

| Command | Action |
|---------|--------|
| `SEND` | Call `gmail_send_reply` with draft as-is |
| `EDIT: [changes]` | Incorporate changes, then `gmail_send_reply` |
| `SCHEDULE: [time]` | `gmail_send_reply` + `calendar_create` |
| `SKIP` | No action; report already on Drive |

---

## Container Changes

### Dependencies added to `container/agent-runner/package.json`

| Package | Version | Purpose |
|---------|---------|---------|
| `exceljs` | ^4.4.0 | XLSX report generation and reading |
| `pdf-parse` | ^2.4.5 | PDF attachment text extraction |

Note: `googleapis` is NOT in the container. All Google API calls go through IPC to the host.

### Skill syncing

Container skills are synced at runtime by `container-runner.ts`. It copies files from `container/skills/<name>/` to the group's `.claude/skills/<name>/` directory before the container starts.

---

## IPC Integration

### Host side: `src/ipc.ts`

The `processTaskIpc()` function's default case dynamically imports the google-workspace handler:

```typescript
default: {
  let handled = false;
  try {
    const gwPath = path.join(
      process.cwd(),
      '.claude', 'skills', 'google-workspace', 'host.js',
    );
    const { handleGoogleWorkspaceIpc } = await import(gwPath);
    handled = await handleGoogleWorkspaceIpc(
      data as Record<string, unknown>,
      sourceGroup, isMain, DATA_DIR,
    );
  } catch {
    // google-workspace skill not installed — ignore
  }
  if (!handled) {
    logger.warn({ type: data.type }, 'Unknown IPC task type');
  }
  break;
}
```

**Why dynamic import?** The google-workspace skill lives outside the TypeScript `rootDir` (`src/`). A static import would cause `TS6059: File is not under 'rootDir'`. The dynamic `import()` bypasses compile-time checking while loading the module at runtime. The `try/catch` makes it graceful when the skill is not installed.

### Container side: `container/agent-runner/src/ipc-mcp-stdio.ts`

Added helpers and 6 MCP tool definitions.

**Helpers:**

```typescript
// Result directory for Google Workspace responses
const GW_RESULTS_DIR = path.join(IPC_DIR, 'gw_results');

// Polls for result file, 1s interval, 120s timeout
async function waitForGwResult(requestId, maxWait = 120000);

// Creates unique request ID: {prefix}-{timestamp}-{random}
function generateRequestId(prefix: string): string;
```

**Tool pattern (all 6 follow the same structure):**

```typescript
server.tool('drive_upload', 'Upload file to Google Drive', {
  file_path: z.string(),
  drive_folder_path: z.string(),
  file_name: z.string().optional(),
}, async ({ file_path, drive_folder_path, file_name }) => {
  const requestId = generateRequestId('gw-upload');
  writeIpcFile(TASKS_DIR, {
    type: 'gw_drive_upload',
    requestId,
    filePath: file_path,
    driveFolderPath: drive_folder_path,
    fileName: file_name,
  });
  const result = await waitForGwResult(requestId);
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
});
```

---

## MCP Tools Reference

All tools available to container agents via the `mcp__nanoclaw__` prefix.

| Tool | Arguments | Returns | Auth |
|------|-----------|---------|------|
| `drive_upload` | `file_path`, `drive_folder_path`, `file_name?` | `{ fileId, webViewLink }` | All groups |
| `drive_download` | `file_id`, `dest_path` | `{ localPath }` | All groups |
| `drive_ensure_folder` | `folder_path` | `{ folderId }` | All groups |
| `calendar_check` | `start_date`, `end_date` | `{ busySlots[], freeSlots[] }` | All groups |
| `calendar_create` | `title`, `start`, `end`, `attendees?`, `description?` | `{ eventId, eventLink }` | All groups |
| `gmail_send_reply` | `thread_id`, `to`, `subject`, `body` | `{ messageId }` | Main group only |

### IPC lifecycle for each tool call

```
Container                          Host
────────                          ─────
1. Agent calls MCP tool
2. Tool writes JSON to
   /workspace/ipc/tasks/
   {type, requestId, args...}
                                  3. ipc.ts picks up file
                                  4. Dispatches to host.ts
                                  5. host.ts spawns script
                                  6. Script calls Google API
                                  7. Result written to
                                     /workspace/ipc/<group>/
                                     gw_results/<requestId>.json
8. waitForGwResult() polls
   and reads result file
9. Returns result to agent
```

---

## Setup Guide

### Prerequisites

- NanoClaw installed and running with WhatsApp connected
- Docker (or Apple Container) running
- Gmail skill applied (`add-gmail`)

### Step 1: GCP project setup

1. Go to [Google Cloud Console](https://console.cloud.google.com)
2. Create a new project (or use existing Gmail project)
3. Enable these APIs:
   - Gmail API
   - Google Drive API
   - Google Calendar API
4. Go to **Credentials** > **Create Credentials** > **OAuth 2.0 Client ID**
   - Application type: **Desktop app**
   - Download the credentials

### Step 2: Environment variables

Add to your `.env` file:

```
GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-client-secret
```

### Step 3: Run OAuth setup

```bash
npx tsx .claude/skills/google-workspace/scripts/setup.ts
```

This opens a browser for consent, captures the authorization code, and saves `GOOGLE_REFRESH_TOKEN` to `.env`.

### Step 4: Build and restart

```bash
npm run build
cd container && ./build.sh && cd ..
launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # macOS
```

### Step 5: Test

Send an email to your Gmail address. Within 60 seconds:
1. Gmail channel picks it up
2. Agent classifies, researches, generates report
3. Report uploaded to Google Drive
4. WhatsApp summary sent to your main group
5. Reply with SEND/EDIT/SCHEDULE/SKIP

---

## File Inventory

### New files created

| File | Lines | Purpose |
|------|-------|---------|
| `.claude/skills/google-workspace/SKILL.md` | 53 | Skill documentation |
| `.claude/skills/google-workspace/host.ts` | 207 | IPC handler (host-side) |
| `.claude/skills/google-workspace/lib/auth.ts` | 89 | Shared OAuth helper |
| `.claude/skills/google-workspace/scripts/setup.ts` | 126 | OAuth setup flow |
| `.claude/skills/google-workspace/scripts/drive-upload.ts` | 83 | Drive file upload |
| `.claude/skills/google-workspace/scripts/drive-download.ts` | 43 | Drive file download |
| `.claude/skills/google-workspace/scripts/drive-ensure-folder.ts` | 48 | Drive folder creation |
| `.claude/skills/google-workspace/scripts/calendar-check.ts` | 89 | Calendar availability |
| `.claude/skills/google-workspace/scripts/calendar-create.ts` | 44 | Calendar event creation |
| `.claude/skills/google-workspace/scripts/gmail-send-reply.ts` | 49 | Gmail reply sending |
| `container/skills/email-research-workflow/SKILL.md` | 189 | Agent workflow instructions |

### Modified files

| File | Change |
|------|--------|
| `src/ipc.ts` | Added dynamic import of google-workspace handler in default case |
| `src/index.ts` | Added GmailChannel import and creation |
| `src/container-runner.ts` | Added `~/.gmail-mcp` mount for OAuth credentials |
| `container/agent-runner/src/ipc-mcp-stdio.ts` | Added GW helpers + 6 MCP tool definitions |
| `container/agent-runner/src/index.ts` | Added `gmail` MCP server and allowed tools |
| `container/agent-runner/package.json` | Added `exceljs` and `pdf-parse` dependencies |
| `src/channels/gmail.ts` | Created by add-gmail skill (Gmail channel) |
| `src/channels/gmail.test.ts` | Created by add-gmail skill (tests) |

### Total new code

~2,300 lines across 11 new files + modifications to 6 existing files.

---

## Security

### Token handling

- Google OAuth tokens stored in `.env` on host only
- Tokens read by `lib/auth.ts` via `readEnvFile()` (reads `.env` directly, not `process.env`)
- Container never sees OAuth tokens
- All Google API calls happen on host via IPC subprocess

### Group isolation

- Per-group IPC namespace prevents cross-group access
- Only main group can use `gmail_send_reply`
- Drive and Calendar access available to all registered groups
- Source group identity verified from IPC directory path (not from message content)

### IPC security

- Request IDs prevent replay attacks
- Result files deleted after reading
- 120-second timeout prevents hanging
- Input validation on all IPC handlers (missing fields rejected before script spawn)

---

## Edge Cases

| Scenario | Handling |
|----------|----------|
| Large attachments (50+ slides) | Agent parses in chunks via pdf-parse |
| Multiple emails quickly | GroupQueue processes sequentially |
| No response within 30 min | Container closes; report already on Drive |
| Same sender follow-up | Agent checks existing xlsx for prior analysis |
| Unsupported attachment format | Noted in report; analyzes email body only |
| Drive upload fails | Saves xlsx locally in group folder; notifies via WhatsApp |
| IPC timeout (Google API slow) | 120-second timeout per IPC call; agent retries once |
| Self-sent emails | Filtered out by Gmail channel |
| Non-primary emails | Filtered out (only `category:primary` processed) |
| OAuth token expired | `googleapis` auto-refreshes using refresh token |
