# Builder Sandbox — Dedicated EC2 Architecture

## Goal

Split the builder sandbox onto a dedicated EC2 instance (`i-0a989af4565d3558e`, "synthcode") to isolate resource-heavy dashboard builds from the main nanoclaw gateway. The nanoclaw EC2 continues handling Telegram, agent containers, and user management. The builder EC2 handles all `create_project`, `build_project`, `preview_project`, and `stop_project` operations.

## Architecture

```
┌─────────────────────────┐         ┌──────────────────────────┐
│  Nanoclaw EC2            │         │  SynthCode EC2 (Builder) │
│  i-060de0f51e4e2f937     │         │  i-0a989af4565d3558e     │
│                          │         │                          │
│  Gateway (Telegram bot)  │  HTTP   │  Builder API (:4100)     │
│  Agent containers        │────────►│  SandboxManager          │
│  IPC watcher             │◄────────│  Builder containers (×5) │
│  User DB, sessions       │  JSON   │  Screenshot (Puppeteer)  │
│                          │         │                          │
└─────────────────────────┘         └──────────────────────────┘
```

## Communication

API-based over HTTP. The nanoclaw IPC watcher forwards sandbox tasks to the builder API instead of calling a local SandboxManager. Auth via shared `Bearer` token on all requests.

## Builder API Endpoints

All endpoints require `Authorization: Bearer <BUILDER_API_TOKEN>`.

| Method | Path | Body | Returns | Purpose |
|--------|------|------|---------|---------|
| POST | /projects/create | `{ projectName, userId }` | `{ projectName, hostPort, status }` | Copy template, install deps, start container |
| POST | /projects/build | `{ projectName, prompt, maxTurns? }` | `{ success, summary, filesChanged, error?, costUsd?, durationMs? }` | docker exec claude inside builder container |
| POST | /projects/preview | `{ projectName }` | `{ screenshot: "<base64>", hostPort }` | Start dev server, take Puppeteer screenshot |
| POST | /projects/stop | `{ projectName }` | `{ success: true }` | Stop container, free port |
| GET | /projects | - | `SandboxState[]` | List active sandboxes |
| GET | /health | - | `{ status, activeSandboxes, availableSlots }` | Health check |

## Nanoclaw-side Changes

### New: `gateway/src/builder-client.ts`

HTTP client wrapping fetch calls to builder API:
- `createProject(projectName, userId)`
- `buildProject(projectName, prompt, maxTurns?)`
- `previewProject(projectName)` — returns screenshot as Buffer
- `stopProject(projectName)`
- `listProjects()`
- `healthCheck()`

### Modified: `gateway/src/ipc.ts`

The four sandbox IPC task handlers swap from `sandboxManager.*()` to `builderClient.*()`. Same interface, different transport.

### Modified: `gateway/src/index.ts`

Remove local SandboxManager initialization. Add BuilderClient initialization with URL + token from env.

### New env vars (nanoclaw `.env`)

```
BUILDER_API_URL=http://<builder-private-ip>:4100
BUILDER_API_TOKEN=<shared-secret>
```

## Builder EC2 Application

### New: `gateway/src/builder-api.ts`

Standalone Express server (not the full gateway). Loads SandboxManager, exposes REST endpoints, validates Bearer token, handles graceful shutdown.

### Systemd service: `synthcode-builder.service`

```
ExecStart=/usr/bin/node /home/ec2-user/synth-code/gateway/dist/builder-api.js
EnvironmentFile=/home/ec2-user/synth-code/.env
```

### Builder `.env`

```
BUILDER_API_PORT=4100
BUILDER_API_TOKEN=<same-shared-secret>
CLAUDE_CODE_OAUTH_TOKEN=<token>
BUILDER_MAX_CONCURRENT=5
BUILDER_PORT_RANGE_START=3001
BUILDER_PORT_RANGE_END=3005
BUILDER_IDLE_TIMEOUT_MS=1800000
BUILDER_BUILD_TIMEOUT_MS=600000
```

## Resource Limits

- 5 concurrent builder containers (conservative, 15.4GB total RAM)
- 2GB RAM + 2 CPU cores + 256 PIDs per container
- Port range: 3001-3005
- Build timeout: 10 minutes
- Dev server ready timeout: 60 seconds
- Idle timeout: 30 minutes (auto-stop)

## Docker Images

Two separate images on builder EC2:
- `nanoclaw-agent:latest` — already built (agent container, not used by builder but present)
- `basethesis-builder:latest` — built via `container/builder/build.sh` (new script)

Builder image contents: Node 22-slim, Claude Code, Next.js+Tailwind template, CLAUDE.md, builder-SKILL.md.

## Screenshot Delivery

Builder takes screenshot locally via Puppeteer (requires Chromium on host). Returns base64-encoded PNG in the API response. Nanoclaw gateway decodes and sends to Telegram. ~100-500KB per screenshot, negligible over internal networking.

## Error Handling

| Scenario | Error Type | User Impact |
|----------|------------|-------------|
| Builder unreachable | `network` | "Builder unavailable, try again later" |
| Build timeout (>10 min) | `timeout` | "Build took too long, try simplifying" |
| All 5 slots full | `capacity` | "Builder busy, try again in a few minutes" |
| Container OOM | `build_fail` | "Build failed, try again" |
| Claude Code auth failure | `claude_api` | "Authentication error" |

## What Stays Unchanged

- Agent container and all MCP tools
- pm-pipeline skill and builder-SKILL.md
- SandboxManager class (reused as-is on builder EC2)
- User-facing Telegram flow
- All existing gateway functionality

## Implementation Files

### Create (synth-code repo, builder EC2):
- `gateway/src/builder-api.ts`
- `container/builder/build.sh`

### Create (proactive-agents repo, nanoclaw EC2):
- `gateway/src/builder-client.ts`

### Modify (proactive-agents repo, nanoclaw EC2):
- `gateway/src/ipc.ts` — swap sandboxManager for builderClient
- `gateway/src/index.ts` — remove SandboxManager, add BuilderClient

### Infrastructure (builder EC2):
1. Install Chromium for Puppeteer
2. Build basethesis-builder Docker image
3. Create .env with builder config
4. Create synthcode-builder.service
5. Generate BUILDER_API_TOKEN
6. Security group: open port 4100 to nanoclaw IP only

### Infrastructure (nanoclaw EC2):
1. Add BUILDER_API_URL and BUILDER_API_TOKEN to .env
2. Rebuild gateway TypeScript
3. Restart nanoclaw-gateway.service
