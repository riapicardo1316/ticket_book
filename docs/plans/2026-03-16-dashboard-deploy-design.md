# Dashboard Deploy Pipeline — Design Doc

**Date:** 2026-03-16
**Status:** Approved
**Goal:** Enable users to deploy dashboards built via the pm-pipeline to persistent, shareable live URLs.

---

## Context

The builder-sandbox infrastructure is live across two EC2 instances:
- **Nanoclaw EC2** (i-060de0f51e4e2f937, `getsynth.io`, IP 13.216.39.10) — runs proactive-agents, Telegram bot, user agent containers
- **Synthcode EC2** (i-0a989af4565d3558e, `app.getsynth.io`, IP 18.212.139.140) — runs synth-code, builder API, Docker-based dashboard builds

The existing pipeline handles: `create_project` → `build_project` → `preview_project` → `stop_project`. Users get screenshots but no live URL. This design adds a deploy phase that gives users persistent, shareable URLs.

---

## Architecture

### URL Pattern

```
https://app.getsynth.io/d/{user-short-id}/{project-slug}/
```

Example: `https://app.getsynth.io/d/a3f8b2c1/sales-dashboard`

- `app.getsynth.io` DNS A-record → `18.212.139.140` (synthcode EC2)
- Caddy on synthcode EC2 reverse-proxies to deployed containers
- Auto-provisioned HTTPS via Let's Encrypt

### Lifecycle

```
Build Phase (existing)              Deploy Phase (new)
──────────────────────              ──────────────────

create_project()
    ↓
build_project(spec)
    ↓
preview_project() → screenshot
    ↓
[iterative feedback loop]
    ↓
User approves
    ↓
                                   deploy_project(name)
                                       ↓
                                   next build (production)
                                       ↓
                                   Create deploy container (lean)
                                       ↓
                                   Register in Caddy → caddy reload
                                       ↓
                                   Return URL to user
                                       ↓
                                   stop_project() → tear down builder
```

### Container Types

| | Builder (during build) | Deployed (serving) |
|---|---|---|
| RAM | 2GB | 512MB |
| CPU | 2 cores | 0.5 cores |
| Idle timeout | 30 min | 7 days no traffic → auto-sleep |
| Restart policy | none | `unless-stopped` |
| Claude Code | yes | no |
| Port range | 3001-3020 | 4001-4050 |
| Max concurrent | 20 | 50 |
| Naming | `builder-{slug}` | `deploy-{userId}-{slug}` |

### Data Persistence

Each deployed app gets a named Docker volume:
```
Volume:    deploy-{userId}-{slug}-data
Mounted:   /app/data/
Contains:  SQLite DB, uploaded files, app state
Survives:  container restarts, re-deploys, EC2 reboots
```

---

## Limits

- **Max 3 deployed dashboards per user**
- **Auto-sleep after 7 days of no traffic** — container stopped, volume preserved, Caddy route removed
- **Wake time:** ~5 seconds (container already built, just restart)
- Agent enforces limits conversationally — asks user which dashboard to replace if at limit

---

## Deploy Flow — `deploy_project()`

1. Check user's deployment count (max 3)
2. Run `next build` inside builder container → production build in `.next/`
3. Allocate persistent port from range 4001-4050
4. Create NEW deploy container from same image:
   - Copy built code from builder container
   - Mount persistent data volume at `/app/data`
   - Run `npm start` (Next.js production server, port 3000)
   - Map container:3000 → host:{allocated-port}
   - Resource limits: 512MB RAM, 0.5 CPU
   - Restart policy: `unless-stopped`
5. Register in `/srv/deploy-registry.json`
6. Regenerate Caddyfile from registry
7. `caddy reload` (zero-downtime)
8. Health check — poll until container responds
9. Return live URL

### Re-deploy Flow

User requests changes after deploy:
1. New builder container → `build_project()` with changes
2. `deploy_project()` stops old deploy container
3. Starts new deploy container on same port, same data volume
4. URL stays the same, data preserved

### Auto-Sleep Watchdog

Hourly cron on synthcode EC2:
1. For each deployed container with status `running`:
2. Check Caddy access logs for that route
3. If no requests in 7 days:
   - `docker stop deploy-{userId}-{slug}`
   - Update registry: `status → "sleeping"`
   - Remove Caddy route, `caddy reload`
4. Container NOT removed — just stopped. Data volume preserved.

### Wake Flow — `wake_project()`

1. Find existing stopped deploy container
2. `docker start deploy-{userId}-{slug}`
3. Re-add Caddy route, `caddy reload`
4. Return URL (same as before)
5. Wake time: ~5 seconds

---

## Deploy Registry

File: `/srv/deploy-registry.json`

```json
{
  "deployments": [
    {
      "userId": "a3f8b2c1",
      "slug": "sales-dashboard",
      "containerName": "deploy-a3f8b2c1-sales-dashboard",
      "hostPort": 4001,
      "url": "https://app.getsynth.io/d/a3f8b2c1/sales-dashboard",
      "volumeName": "deploy-a3f8b2c1-sales-dashboard-data",
      "deployedAt": "2026-03-16T14:30:00Z",
      "lastAccessedAt": "2026-03-20T09:15:00Z",
      "status": "running",
      "resourceLimits": { "memory": "512m", "cpus": "0.5" }
    }
  ]
}
```

---

## Caddy Configuration

Caddyfile on synthcode EC2 is auto-generated from the registry on each deploy/undeploy/wake/sleep:

```
app.getsynth.io {
    handle /d/a3f8b2c1/sales-dashboard/* {
        uri strip_prefix /d/a3f8b2c1/sales-dashboard
        reverse_proxy localhost:4001
    }
    handle /d/b7d2e9f4/ops-metrics/* {
        uri strip_prefix /d/b7d2e9f4/ops-metrics
        reverse_proxy localhost:4002
    }
    handle {
        respond "Dashboard not found" 404
    }
}
```

---

## MCP Tools (Agent-Facing)

| Tool | Purpose | Phase |
|------|---------|-------|
| `create_project` | Spin up builder container | Build |
| `build_project` | Claude Code writes code from spec | Build |
| `preview_project` | Screenshot of running dev server | Build |
| `deploy_project` | Production build → persistent container → live URL | Deploy |
| `wake_project` | Restart a sleeping deployment | Post-deploy |
| `undeploy_project` | Take a dashboard offline permanently | Post-deploy |
| `stop_project` | Tear down builder container | Cleanup |

---

## IPC Flow

```
Agent container (nanoclaw EC2)
    │ writes IPC task file
    ▼
Gateway UserQueue (nanoclaw EC2)
    │ BuilderClient HTTP call
    ▼
Builder API (synthcode EC2, port 4100)
    │ SandboxManager + DeployManager
    ▼
Docker daemon (synthcode EC2)
    │ creates/manages containers
    ▼
Caddy (synthcode EC2, port 443)
    │ reverse-proxies to container ports
    ▼
User browser → https://app.getsynth.io/d/{userId}/{slug}/
```

---

## File Changes

### synth-code repo (synthcode EC2)

| File | Action | What |
|------|--------|------|
| `src/deploy-manager.ts` | NEW | Registry CRUD, Caddyfile generator, auto-sleep watchdog, port allocator (4001-4050) |
| `src/sandbox-manager.ts` | MODIFY | Add `deployProject()`, `wakeProject()`, `undeployProject()` |
| `src/builder-api.ts` | MODIFY | Add `POST /projects/deploy`, `/wake`, `/undeploy` endpoints |
| `container/builder/template/next.config.js` | MODIFY | Ensure compatible with production `npm start` |

### proactive-agents repo (nanoclaw EC2)

| File | Action | What |
|------|--------|------|
| `gateway/src/builder-client.ts` | MODIFY | Add `deployProject()`, `wakeProject()`, `undeployProject()` |
| `gateway/src/user-queue.ts` | MODIFY | Handle 3 new IPC task types |
| `container/agent-runner/src/ipc-mcp-stdio.ts` | MODIFY | Add 3 new MCP tool definitions |
| `container/skills/pm-pipeline/SKILL.md` | MODIFY | Add DEPLOY step after BUILD & PREVIEW |
| `groups/global/CLAUDE.md` | MODIFY | Add new tools to tools list |

### Infrastructure (one-time)

| Task | Where |
|------|-------|
| DNS A-record `app` → `18.212.139.140` | Hostinger (done) |
| Install Caddy on synthcode EC2 | SSM |
| Create `/srv/` directory structure | SSM |
| Assign Elastic IP to synthcode EC2 | AWS Console (recommended) |

---

## Security

- Dashboard URLs are public — anyone with the link can view
- User ID segment (`a3f8b2c1`) makes URLs non-guessable
- Builder API (port 4100) remains private — only accessible from nanoclaw EC2 IP
- Deploy containers have no shell access, no Claude Code, minimal resources
- Future: optional password protection per dashboard when real data is involved

---

## Future Considerations (not in scope)

- Custom domains per dashboard (`sales.clientname.com`)
- Password protection / auth per dashboard
- Real database connections (Postgres, external APIs)
- CDN layer (CloudFront) for static assets
- Usage analytics per dashboard
- Notifications when dashboard goes to sleep
