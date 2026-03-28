# Email Research & Analysis Workflow - Skill-Based Design

## Overview

Automated workflow that monitors Gmail in real-time, analyzes qualifying business emails and their attachments, performs deep web research, generates structured xlsx reports on Google Drive, and sends WhatsApp summaries with draft replies for user confirmation.

Implemented as **three NanoClaw skills** working together:

| Skill | Type | Purpose |
|-------|------|---------|
| `add-gmail` | Host-level (existing) | Gmail as a channel + OAuth setup, extended with Drive/Calendar scopes |
| `email-research-workflow` | Container-level | Agent instructions: classify, research, generate xlsx, format summary |
| `google-workspace` | Host-level (split architecture) | Drive upload + Calendar read/write via IPC from container to host |

## Skill Architecture

```
Host (macOS)                          Container (Docker)
─────────────                         ──────────────────
src/channels/gmail.ts                 container/skills/email-research-workflow/
  └─ Polls inbox, delivers emails       └─ SKILL.md (agent workflow instructions)

src/ipc.ts                            container/agent-runner/src/ipc-mcp-stdio.ts
  └─ processTaskIpc()                   └─ MCP tools: drive_upload, drive_download,
     ├─ case 'drive_upload'                calendar_check, calendar_create,
     ├─ case 'drive_download'              gmail_send_reply
     ├─ case 'calendar_check'
     ├─ case 'calendar_create'
     └─ case 'gmail_send_reply'

.claude/skills/google-workspace/
  ├─ host.ts    (IPC handlers, runs googleapis on host)
  ├─ agent.ts   (MCP tool definitions for container)
  └─ scripts/
     ├─ drive-upload.ts
     ├─ drive-download.ts
     ├─ calendar-check.ts
     └─ calendar-create.ts
```

### Why Split Architecture?

OAuth tokens must stay on the host. The container gets no direct access to Google APIs. Instead:

1. Agent in container calls `mcp__nanoclaw__drive_upload` (MCP tool)
2. Tool writes IPC task file to `/workspace/ipc/tasks/`
3. Host `src/ipc.ts` picks it up, dispatches to `handleGoogleWorkspaceIpc()`
4. Host script executes via `googleapis` with real OAuth tokens
5. Result written back to IPC, container polls and gets it

This follows the exact same pattern as the X integration (`x-integration/host.ts` → `x-integration/agent.ts`).

## Integrations

| Service | Method | Purpose |
|---------|--------|---------|
| Gmail | OAuth channel (`add-gmail` skill) | Read inbox, send replies |
| Google Drive | OAuth via IPC (`google-workspace` skill) | Push xlsx reports |
| Google Calendar | OAuth via IPC (`google-workspace` skill) | Check availability, create events |
| LinkedIn | WebSearch (no OAuth) | Sender/company context from public profiles |
| X (Twitter) | WebSearch (no OAuth) | Sender/company social presence |
| WhatsApp | Already connected | Summaries, confirmations |

## OAuth Scopes (Single GCP Project)

- `gmail.readonly` - read incoming mail
- `gmail.send` - send replies after confirmation
- `gmail.modify` - mark processed emails / manage labels
- `drive.file` - create/upload xlsx files
- `calendar.events` - read availability, create events

## Skill 1: `add-gmail` (Host-Level, Existing)

Already exists at `.claude/skills/add-gmail/`. Sets up Gmail as a NanoClaw channel.

### What we extend

The existing `add-gmail` manifest adds `googleapis` as a dependency and creates `src/channels/gmail.ts`. We extend the OAuth setup to request Drive and Calendar scopes alongside Gmail scopes — same GCP project, same consent screen, one auth flow.

### manifest.yaml (existing, no changes needed)

```yaml
skill: gmail
version: 1.0.0
description: "Gmail integration via Google APIs"
core_version: 0.1.0
adds:
  - src/channels/gmail.ts
  - src/channels/gmail.test.ts
modifies:
  - src/index.ts
  - src/container-runner.ts
  - container/agent-runner/src/index.ts
  - src/routing.test.ts
structured:
  npm_dependencies:
    googleapis: "^144.0.0"
```

### Gmail channel behavior

- JID format: `gmail:THREAD_ID`
- Polls inbox every 60 seconds for `is:unread category:primary`
- Filters out promotions, OTPs, no-reply senders
- Delivers qualifying emails as messages to the agent container
- `sendMessage()` composes RFC 2822 reply and sends via Gmail API

## Skill 2: `google-workspace` (Host-Level, Split Architecture — NEW)

Follows the X integration pattern. Provides Drive and Calendar access to container agents via IPC.

### Directory structure

```
.claude/skills/google-workspace/
├── manifest.yaml
├── SKILL.md
├── host.ts                    # IPC handler (runs on host)
├── agent.ts                   # MCP tool definitions (runs in container)
└── scripts/
    ├── drive-upload.ts        # Upload xlsx to Drive
    ├── drive-download.ts      # Download existing xlsx from Drive
    ├── drive-ensure-folder.ts # Create monthly folder if needed
    ├── calendar-check.ts      # Get availability for date range
    └── calendar-create.ts     # Create calendar event
```

### manifest.yaml

```yaml
skill: google-workspace
version: 1.0.0
description: "Google Drive and Calendar access via IPC"
core_version: 0.1.0
adds: []
modifies:
  - src/ipc.ts
  - container/agent-runner/src/ipc-mcp-stdio.ts
  - container/Dockerfile
structured:
  npm_dependencies: {}
  env_additions:
    - GOOGLE_CLIENT_ID
    - GOOGLE_CLIENT_SECRET
    - GOOGLE_REFRESH_TOKEN
conflicts: []
depends:
  - gmail
```

### agent.ts — MCP tool definitions (container-side)

Defines these tools available via `mcp__nanoclaw__*` prefix:

| Tool | Input | Output |
|------|-------|--------|
| `drive_upload` | `{ filePath, driveFolderPath }` | `{ fileId, webViewLink }` |
| `drive_download` | `{ fileId, destPath }` | `{ localPath }` |
| `drive_ensure_folder` | `{ folderPath }` | `{ folderId }` |
| `calendar_check` | `{ startDate, endDate }` | `{ busySlots[], freeSlots[] }` |
| `calendar_create` | `{ title, start, end, attendees[], description }` | `{ eventId, eventLink }` |
| `gmail_send_reply` | `{ threadId, to, subject, body }` | `{ messageId }` |

Each tool writes an IPC task file and polls for a result (same pattern as X integration).

### host.ts — IPC handler (host-side)

```typescript
export async function handleGoogleWorkspaceIpc(
  data: Record<string, unknown>,
  sourceGroup: string,
  isMain: boolean,
  dataDir: string,
): Promise<boolean> {
  const type = data.type as string;
  if (!type?.startsWith('gw_')) return false;

  const requestId = data.requestId as string;
  let result;

  switch (type) {
    case 'gw_drive_upload':
      result = await runScript('drive-upload', data);
      break;
    case 'gw_drive_download':
      result = await runScript('drive-download', data);
      break;
    case 'gw_drive_ensure_folder':
      result = await runScript('drive-ensure-folder', data);
      break;
    case 'gw_calendar_check':
      result = await runScript('calendar-check', data);
      break;
    case 'gw_calendar_create':
      result = await runScript('calendar-create', data);
      break;
    case 'gw_gmail_send_reply':
      result = await runScript('gmail-send-reply', data);
      break;
    default:
      return false;
  }

  writeResult(dataDir, sourceGroup, requestId, result);
  return true;
}
```

### Integration points (code modifications)

**`src/ipc.ts`** — Add to `processTaskIpc()` switch:
```typescript
default:
  // Try google-workspace handler
  const handled = await handleGoogleWorkspaceIpc(data, sourceGroup, isMain, dataDir);
  if (!handled) {
    logger.warn({ type: data.type }, 'Unknown IPC task type');
  }
```

**`container/agent-runner/src/ipc-mcp-stdio.ts`** — Register new tools from `agent.ts`

**`container/Dockerfile`** — COPY google-workspace agent files into container

## Skill 3: `email-research-workflow` (Container-Level — NEW)

A container skill — just a `SKILL.md` file that gets synced into every agent container via `container-runner.ts`. The agent reads it and follows the workflow when processing Gmail messages.

### Directory structure

```
container/skills/email-research-workflow/
└── SKILL.md
```

### SKILL.md content (agent instructions)

The SKILL.md tells the agent exactly what to do when it receives a Gmail message. It covers:

**1. Email classification**

| Type | Detection Signals |
|------|------------------|
| Pitch deck | Attachment is PDF/PPTX, subject contains "deck", "pitch", "investment", "series" |
| Vendor/sales proposal | Subject contains "proposal", "quote", "pricing", "demo" |
| Client brief/RFP | Subject contains "RFP", "brief", "requirements", "project" |
| Meeting request | Subject contains "meeting", "call", "sync", "catch up", calendar attachment |
| General business query | Everything else that passes the filter |

**2. Research protocol per type**

For each email type, the SKILL.md specifies:
- What to WebSearch for (company name, sender name + LinkedIn, market terms)
- What dimensions to analyze (varies by type)
- How to fact-check claims from attachments
- What social context to gather

**3. XLSX generation instructions**

Step-by-step for the agent:
1. Call `mcp__nanoclaw__drive_ensure_folder` for current month folder
2. Call `mcp__nanoclaw__drive_download` for existing workbook (if any)
3. Generate xlsx using `exceljs` via Bash tool (Node.js script in workspace)
4. Master index sheet: append row with email summary
5. Detail sheet: create new sheet with full analysis
6. Call `mcp__nanoclaw__drive_upload` to push updated workbook

**4. Calendar check**

If email implies a meeting:
1. Call `mcp__nanoclaw__calendar_check` for next 7 days
2. Include free slots in WhatsApp summary

**5. WhatsApp summary template**

Exact format the agent should use when sending the summary via `mcp__nanoclaw__send_message`.

**6. Confirmation handling**

How to interpret user responses (SEND, EDIT, SCHEDULE, SKIP) and which IPC tools to call for each.

### XLSX helper script

The container skill includes a reference Node.js script pattern for the agent to use via Bash:

```javascript
// Agent writes this to /workspace/group/generate-report.js and runs via Bash
const ExcelJS = require('exceljs');
const workbook = new ExcelJS.Workbook();
// ... agent fills in the logic based on analysis results
```

The `exceljs` package needs to be added to the agent container's `package.json`.

## Email Filtering

**Process:** Everything in Primary inbox.

**Skip:**
- Labels: Promotions, Social, Updates, Spam
- Patterns: "verification code", "OTP", "no-reply@", newsletter unsubscribes

## Email Classification

| Type | Research Dimensions |
|------|-------------------|
| Pitch deck | Company analysis, market size, competitors, founding team, traction metrics |
| Vendor/sales proposal | Competitive alternatives, pricing comparison, reviews, case studies |
| Client brief/RFP | Industry context, similar projects, scope feasibility, timeline benchmarks |
| Meeting request | Attendee background, agenda context, calendar availability |
| General business query | Topic research, relevant context from previous interactions |

## End-to-End Processing Pipeline

```
1. Email arrives in Gmail
   └─ gmail.ts polls, picks it up, delivers as message

2. Container spawns for Gmail group
   └─ Agent reads email-research-workflow SKILL.md

3. Agent classifies email type
   └─ Based on subject, body, attachment types

4. Agent parses attachments
   └─ Bash: node script using pdf-parse for PDFs
   └─ Bash: agent-browser for complex PPTX/HTML

5. Agent performs deep research
   └─ WebSearch: company, sender, market, competitors
   └─ WebFetch: specific URLs found during search
   └─ WebSearch: sender LinkedIn profile, X presence

6. Agent generates xlsx
   └─ Bash: node script using exceljs
   └─ IPC: drive_download (get existing month workbook)
   └─ IPC: drive_ensure_folder (create month folder)
   └─ IPC: drive_upload (push updated workbook)

7. Agent checks calendar (if meeting implied)
   └─ IPC: calendar_check (get free/busy)

8. Agent sends WhatsApp summary
   └─ IPC: send_message (to WhatsApp main group)

9. User responds in WhatsApp
   └─ Container receives via IPC input

10. Agent executes confirmation
    └─ SEND: IPC gmail_send_reply
    └─ EDIT: modify draft, then IPC gmail_send_reply
    └─ SCHEDULE: IPC gmail_send_reply + IPC calendar_create
    └─ SKIP: no action, container closes
```

## XLSX Report Structure

### Master Index Sheet ("Dashboard")

One row per processed email, sorted by date descending.

| Column | Description |
|--------|-------------|
| Date | Email received date |
| Sender | Name + email |
| Company | Sender's company |
| Email Type | Classification |
| Subject | Email subject line |
| Research Score | 1-10 rating |
| Key Takeaway | One-line summary |
| Risk Flags | Notable concerns |
| Suggested Action | Recommended next step |
| Detail Sheet | Internal sheet reference |

### Per-Email Detail Sheet (named: "YYYY-MM-DD Sender")

- **Header block:** Sender, company, date, subject, email type
- **Email Summary:** 3-5 sentence distillation
- **Attachment Analysis:** Key points with page/slide references
- **Research Findings:** Organized by dimension (varies by type)
- **Social Context:** Sender role, company size, LinkedIn/X activity
- **Calendar Context:** Availability if meeting implied
- **Draft Response:** Suggested reply text
- **Metadata:** Sources, confidence level, timestamp

### Drive Organization

```
Google Drive/
  2026-03/Reports/
    2026-03-research-report.xlsx
  2026-04/Reports/
    2026-04-research-report.xlsx
```

## WhatsApp Summary Format

```
New Email Analyzed

From: [Sender] ([Company])
Type: [Classification]
Subject: [Subject]

Key Takeaway: [2-3 sentences]

Risk Flags: [Notable concerns or "None"]

Research Score: [X/10]

Full Report: [Drive Link]

Calendar: [Availability or "No meeting requested"]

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

## Container Changes

### Agent container packages

Add to `container/agent-runner/package.json`:
- `exceljs` - xlsx generation and reading
- `pdf-parse` - PDF text extraction

Note: `googleapis` is NOT in the container. All Google API calls go through IPC to the host.

### Container Dockerfile changes

- Add `COPY` for google-workspace agent files
- No new system dependencies needed

## Security

### Token handling
- Google OAuth tokens stored in `.env` on host only
- Tokens read by `host.ts` scripts via `readEnvFile()` (never `process.env`)
- Container never sees OAuth tokens directly
- All Google API calls happen on host via IPC

### Group isolation
- Per-group IPC namespace prevents cross-group access
- Only main group can use `gmail_send_reply` (configurable)
- Drive/Calendar access available to all registered groups

## Edge Cases

| Scenario | Handling |
|----------|----------|
| Large attachments (50+ slides) | Agent summarizes in chunks via pdf-parse |
| Multiple emails quickly | GroupQueue processes sequentially |
| No response within 30 min | Container closes, report already on Drive |
| Same sender follow-up | Agent checks existing xlsx for prior analysis |
| Unsupported attachment format | Notes in report, analyzes email body only |
| Drive upload fails | Saves xlsx locally in group folder, notifies via WhatsApp |
| IPC timeout (Google API slow) | 120 second timeout per IPC call, agent retries once |

## Implementation Order

1. **Apply `add-gmail` skill** — Set up GCP project, OAuth, Gmail channel
2. **Build `google-workspace` skill** — host.ts, agent.ts, scripts, IPC integration
3. **Build `email-research-workflow` skill** — SKILL.md with full agent instructions
4. **Add `exceljs` + `pdf-parse` to container** — Rebuild container image
5. **Test end-to-end** — Send test email, verify full pipeline
6. **Refine** — Adjust filtering, research prompts, xlsx format based on real results

## Out of Scope

- Email thread tracking (each email is independent)
- Auto-labeling processed emails in Gmail
- Multi-language support
- Slack/Telegram forwarding
- Full LinkedIn OAuth (web search suffices)
- Auto-posting to socials
