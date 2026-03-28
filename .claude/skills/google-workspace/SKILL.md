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

This opens a browser for OAuth consent, then saves the refresh token to `.env`.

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
