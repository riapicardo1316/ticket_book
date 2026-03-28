# Dashboard Deploy Pipeline — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Enable users to deploy dashboards to persistent live URLs at `app.getsynth.io/d/{userId}/{slug}/`

**Architecture:** New `DeployManager` on synthcode EC2 handles deploy registry, Caddyfile generation, and auto-sleep watchdog. `SandboxManager` gets `deployProject()`, `wakeProject()`, `undeployProject()` methods. Builder API exposes 3 new endpoints. Proactive-agents gateway gets matching IPC tools and BuilderClient methods.

**Tech Stack:** TypeScript, Docker, Caddy, Next.js static/SSR, Express

**Design Doc:** `docs/plans/2026-03-16-dashboard-deploy-design.md`

---

## Task 1: Install Caddy on Synthcode EC2

**Context:** Synthcode EC2 (i-0a989af4565d3558e) needs Caddy to reverse-proxy deployed dashboards. Currently has no web server.

**Step 1: Install Caddy via SSM**

Run on synthcode EC2:
```bash
sudo yum install -y yum-utils
sudo yum-config-manager --add-repo https://copr.fedorainfracloud.org/coprs/g/caddy/caddy/repo/epel-7/group_caddy-caddy-epel-7.repo
sudo yum install -y caddy || {
  # Fallback: direct binary install
  curl -sS https://caddyserver.com/api/download?os=linux&arch=arm64 -o /usr/local/bin/caddy
  chmod +x /usr/local/bin/caddy
}
caddy version
```

**Step 2: Create directory structure**

```bash
sudo mkdir -p /srv/dashboards
sudo chown ec2-user:ec2-user /srv/dashboards
```

**Step 3: Write initial Caddyfile**

File: `/etc/caddy/Caddyfile`
```
app.getsynth.io {
    handle {
        respond "No dashboards deployed yet" 404
    }
}
```

**Step 4: Enable and start Caddy**

```bash
sudo systemctl enable caddy
sudo systemctl start caddy
sudo systemctl status caddy
```

**Step 5: Verify HTTPS**

```bash
curl -s https://app.getsynth.io/
# Expected: "No dashboards deployed yet" (after DNS propagates)
```

---

## Task 2: Create DeployManager on Synthcode EC2

**Files:**
- Create: `synth-code/src/deploy-manager.ts`

**Context:** This manages the deploy registry, port allocation (4001-4050), Caddyfile generation, and auto-sleep watchdog. It does NOT manage Docker containers — SandboxManager does that.

**Step 1: Create `src/deploy-manager.ts`**

```typescript
/**
 * deploy-manager.ts
 *
 * Manages deployed dashboard lifecycle:
 * - Registry (JSON file tracking all deployments)
 * - Port allocation (4001-4050)
 * - Caddyfile generation and reload
 * - Auto-sleep watchdog (7 days no traffic)
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import net from 'net';

// ─── Config ──────────────────────────────────────────────────────────────────

const REGISTRY_PATH = process.env.DEPLOY_REGISTRY_PATH ?? '/srv/deploy-registry.json';
const CADDYFILE_PATH = process.env.DEPLOY_CADDYFILE_PATH ?? '/etc/caddy/Caddyfile';
const DEPLOY_PORT_START = 4001;
const DEPLOY_PORT_END = 4050;
const MAX_PER_USER = 3;
const SLEEP_AFTER_DAYS = 7;
const CADDY_LOG_PATH = '/var/log/caddy/access.log';
const DEPLOY_DOMAIN = process.env.DEPLOY_DOMAIN ?? 'app.getsynth.io';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Deployment {
  userId: string;
  slug: string;
  containerName: string;
  hostPort: number;
  url: string;
  volumeName: string;
  deployedAt: string;
  lastAccessedAt: string;
  status: 'running' | 'sleeping';
  resourceLimits: { memory: string; cpus: string };
}

interface DeployRegistry {
  deployments: Deployment[];
}

// ─── Registry CRUD ───────────────────────────────────────────────────────────

function readRegistry(): DeployRegistry {
  try {
    if (fs.existsSync(REGISTRY_PATH)) {
      return JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf-8'));
    }
  } catch { /* ignore corrupt file */ }
  return { deployments: [] };
}

function writeRegistry(registry: DeployRegistry): void {
  fs.writeFileSync(REGISTRY_PATH, JSON.stringify(registry, null, 2));
}

export function getDeployment(userId: string, slug: string): Deployment | undefined {
  const registry = readRegistry();
  return registry.deployments.find(d => d.userId === userId && d.slug === slug);
}

export function getUserDeployments(userId: string): Deployment[] {
  const registry = readRegistry();
  return registry.deployments.filter(d => d.userId === userId);
}

export function getUserDeploymentCount(userId: string): number {
  return getUserDeployments(userId).length;
}

export function addDeployment(deployment: Deployment): void {
  const registry = readRegistry();
  // Remove existing entry for same user+slug (re-deploy)
  registry.deployments = registry.deployments.filter(
    d => !(d.userId === deployment.userId && d.slug === deployment.slug),
  );
  registry.deployments.push(deployment);
  writeRegistry(registry);
}

export function updateDeploymentStatus(userId: string, slug: string, status: 'running' | 'sleeping'): void {
  const registry = readRegistry();
  const dep = registry.deployments.find(d => d.userId === userId && d.slug === slug);
  if (dep) {
    dep.status = status;
    if (status === 'running') dep.lastAccessedAt = new Date().toISOString();
    writeRegistry(registry);
  }
}

export function removeDeployment(userId: string, slug: string): Deployment | undefined {
  const registry = readRegistry();
  const idx = registry.deployments.findIndex(d => d.userId === userId && d.slug === slug);
  if (idx === -1) return undefined;
  const [removed] = registry.deployments.splice(idx, 1);
  writeRegistry(registry);
  return removed;
}

// ─── Port allocation ─────────────────────────────────────────────────────────

export function allocateDeployPort(): number {
  const registry = readRegistry();
  const usedPorts = new Set(registry.deployments.map(d => d.hostPort));
  for (let port = DEPLOY_PORT_START; port <= DEPLOY_PORT_END; port++) {
    if (!usedPorts.has(port)) return port;
  }
  throw new Error('No available deploy ports (4001-4050 exhausted)');
}

// ─── Caddyfile generation ────────────────────────────────────────────────────

export function regenerateCaddyfile(): void {
  const registry = readRegistry();
  const running = registry.deployments.filter(d => d.status === 'running');

  let caddyfile = `${DEPLOY_DOMAIN} {\n`;

  if (running.length > 0) {
    // Enable access logging for auto-sleep tracking
    caddyfile += `    log {\n        output file ${CADDY_LOG_PATH}\n        format json\n    }\n\n`;

    for (const dep of running) {
      const pathPrefix = `/d/${dep.userId}/${dep.slug}`;
      caddyfile += `    handle ${pathPrefix}/* {\n`;
      caddyfile += `        uri strip_prefix ${pathPrefix}\n`;
      caddyfile += `        reverse_proxy localhost:${dep.hostPort}\n`;
      caddyfile += `    }\n\n`;
      // Also handle exact path (no trailing slash)
      caddyfile += `    handle ${pathPrefix} {\n`;
      caddyfile += `        redir ${pathPrefix}/ permanent\n`;
      caddyfile += `    }\n\n`;
    }
  }

  caddyfile += `    handle {\n        respond "Dashboard not found" 404\n    }\n`;
  caddyfile += `}\n`;

  fs.writeFileSync(CADDYFILE_PATH, caddyfile);
}

export function reloadCaddy(): void {
  try {
    execSync('systemctl reload caddy', { timeout: 10000 });
    console.log('[deploy-manager] Caddy reloaded');
  } catch (err: any) {
    console.error('[deploy-manager] Caddy reload failed:', err.message);
    // Fallback: try caddy reload directly
    try {
      execSync('caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile', { timeout: 10000 });
    } catch (e: any) {
      console.error('[deploy-manager] Caddy reload fallback also failed:', e.message);
    }
  }
}

// ─── Limits ──────────────────────────────────────────────────────────────────

export function checkDeployLimit(userId: string): { allowed: boolean; current: number; max: number; deployments: Deployment[] } {
  const userDeps = getUserDeployments(userId);
  return {
    allowed: userDeps.length < MAX_PER_USER,
    current: userDeps.length,
    max: MAX_PER_USER,
    deployments: userDeps,
  };
}

// ─── Auto-sleep watchdog ─────────────────────────────────────────────────────

export function checkSleepCandidates(): Deployment[] {
  const registry = readRegistry();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - SLEEP_AFTER_DAYS);
  const cutoffStr = cutoff.toISOString();

  return registry.deployments.filter(
    d => d.status === 'running' && d.lastAccessedAt < cutoffStr,
  );
}

// ─── Exports ─────────────────────────────────────────────────────────────────

export const DEPLOY_MAX_PER_USER = MAX_PER_USER;
export const DEPLOY_SLEEP_AFTER_DAYS = SLEEP_AFTER_DAYS;
```

**Step 2: Compile and verify**

```bash
cd /Users/sidgraph/synth-code
npx tsc --noEmit src/deploy-manager.ts
```

**Step 3: Commit**

```bash
git add src/deploy-manager.ts
git commit -m "feat: add DeployManager for dashboard deploy registry and Caddy routing"
```

---

## Task 3: Add Deploy Methods to SandboxManager

**Files:**
- Modify: `synth-code/src/sandbox-manager.ts`

**Context:** SandboxManager already manages builder Docker containers. We add `deployProject()`, `wakeProject()`, and `undeployProject()` methods that create lightweight production containers and wire them through DeployManager.

**Step 1: Add imports to sandbox-manager.ts**

After existing imports (around line 5), add:
```typescript
import {
  addDeployment,
  removeDeployment,
  getDeployment,
  getUserDeployments,
  allocateDeployPort,
  updateDeploymentStatus,
  checkDeployLimit,
  regenerateCaddyfile,
  reloadCaddy,
  checkSleepCandidates,
  type Deployment,
} from './deploy-manager.js';
```

**Step 2: Add `deployProject()` method**

Add after `stopProject()` method:
```typescript
async deployProject(
  projectName: string,
  userId: string,
): Promise<{ url: string; status: string; deployment: Deployment }> {
  const sanitized = this.sanitizeProjectName(projectName);
  const userShortId = userId.slice(0, 8);

  // Check per-user limit
  const limitCheck = checkDeployLimit(userId);
  if (!limitCheck.allowed) {
    const existing = limitCheck.deployments.map(d => `${d.slug} (${d.status})`).join(', ');
    throw new Error(
      `Deploy limit reached (${limitCheck.max}). Current: ${existing}. ` +
      `Undeploy one first with undeploy_project.`,
    );
  }

  // Find the builder container to copy built files from
  const builderState = this.sandboxes.get(sanitized);
  if (!builderState) {
    throw new Error(`No builder container found for "${projectName}". Run create_project + build_project first.`);
  }

  // Run production build inside builder container
  console.log(`[sandbox] Running production build for ${sanitized}...`);
  await this.execInContainer(builderState.containerName, ['npm', 'run', 'build'], 120000);

  // Allocate deploy port
  const hostPort = allocateDeployPort();
  const containerName = `deploy-${userShortId}-${sanitized}`;
  const volumeName = `deploy-${userShortId}-${sanitized}-data`;
  const url = `https://${process.env.DEPLOY_DOMAIN ?? 'app.getsynth.io'}/d/${userShortId}/${sanitized}`;

  // Check if re-deploying (stop old container)
  const existing = getDeployment(userId, sanitized);
  if (existing) {
    try {
      execSync(`docker stop ${existing.containerName}`, { timeout: 15000 });
      execSync(`docker rm ${existing.containerName}`, { timeout: 15000 });
    } catch { /* container may already be gone */ }
  }

  // Create deploy container
  // Copy the workspace from builder, but run in production mode
  const builderWorkspace = path.join(this.projectsDir, sanitized, 'workspace');

  execSync(
    `docker create --name ${containerName} ` +
    `--restart unless-stopped ` +
    `--memory 512m --cpus 0.5 ` +
    `--pids-limit 128 ` +
    `-p ${hostPort}:3000 ` +
    `-v ${volumeName}:/app/data ` +
    `-e NODE_ENV=production ` +
    `-e PORT=3000 ` +
    `-e HOSTNAME=0.0.0.0 ` +
    `${process.env.BUILDER_IMAGE ?? 'basethesis-builder:latest'} ` +
    `node_modules/.bin/next start -p 3000`,
    { timeout: 30000 },
  );

  // Copy built files from builder workspace to deploy container
  execSync(`docker cp ${builderWorkspace}/. ${containerName}:/app/`, { timeout: 60000 });

  // Start the deploy container
  execSync(`docker start ${containerName}`, { timeout: 15000 });

  // Register in deploy registry
  const deployment: Deployment = {
    userId,
    slug: sanitized,
    containerName,
    hostPort,
    url,
    volumeName,
    deployedAt: new Date().toISOString(),
    lastAccessedAt: new Date().toISOString(),
    status: 'running',
    resourceLimits: { memory: '512m', cpus: '0.5' },
  };
  addDeployment(deployment);

  // Update Caddy
  regenerateCaddyfile();
  reloadCaddy();

  // Health check — wait for container to respond
  await this.waitForPort(hostPort, 30000);

  console.log(`[sandbox] Deployed ${sanitized} → ${url} (port ${hostPort})`);
  return { url, status: 'deployed', deployment };
}

async wakeProject(
  projectName: string,
  userId: string,
): Promise<{ url: string; status: string }> {
  const sanitized = this.sanitizeProjectName(projectName);
  const dep = getDeployment(userId, sanitized);
  if (!dep) {
    throw new Error(`No deployment found for "${projectName}"`);
  }
  if (dep.status === 'running') {
    return { url: dep.url, status: 'already_running' };
  }

  // Start the stopped container
  execSync(`docker start ${dep.containerName}`, { timeout: 15000 });
  updateDeploymentStatus(userId, sanitized, 'running');

  // Update Caddy
  regenerateCaddyfile();
  reloadCaddy();

  // Wait for it to respond
  await this.waitForPort(dep.hostPort, 30000);

  console.log(`[sandbox] Woke ${sanitized} → ${dep.url}`);
  return { url: dep.url, status: 'running' };
}

async undeployProject(
  projectName: string,
  userId: string,
): Promise<{ success: boolean }> {
  const sanitized = this.sanitizeProjectName(projectName);
  const dep = removeDeployment(userId, sanitized);
  if (!dep) {
    throw new Error(`No deployment found for "${projectName}"`);
  }

  // Stop and remove container
  try {
    execSync(`docker stop ${dep.containerName}`, { timeout: 15000 });
    execSync(`docker rm ${dep.containerName}`, { timeout: 15000 });
  } catch { /* container may already be gone */ }

  // Keep data volume (user might re-deploy) — only remove if explicitly asked
  // execSync(`docker volume rm ${dep.volumeName}`);

  // Update Caddy
  regenerateCaddyfile();
  reloadCaddy();

  console.log(`[sandbox] Undeployed ${sanitized}`);
  return { success: true };
}

private async waitForPort(port: number, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection(port, 'localhost', () => {
          sock.destroy();
          resolve();
        });
        sock.on('error', reject);
        sock.setTimeout(2000, () => { sock.destroy(); reject(new Error('timeout')); });
      });
      return;
    } catch {
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  console.warn(`[sandbox] Port ${port} did not respond within ${timeoutMs}ms`);
}
```

**Step 3: Add auto-sleep watchdog to SandboxManager**

Add a method and call it from constructor or startup:
```typescript
startDeployWatchdog(): void {
  // Run every hour
  setInterval(async () => {
    const candidates = checkSleepCandidates();
    for (const dep of candidates) {
      console.log(`[sandbox] Auto-sleeping ${dep.slug} (no traffic for ${DEPLOY_SLEEP_AFTER_DAYS}+ days)`);
      try {
        execSync(`docker stop ${dep.containerName}`, { timeout: 15000 });
        updateDeploymentStatus(dep.userId, dep.slug, 'sleeping');
      } catch (err: any) {
        console.warn(`[sandbox] Failed to sleep ${dep.containerName}:`, err.message);
      }
    }
    if (candidates.length > 0) {
      regenerateCaddyfile();
      reloadCaddy();
    }
  }, 60 * 60 * 1000); // every hour
}
```

**Step 4: Compile and verify**

```bash
cd /Users/sidgraph/synth-code
npx tsc --noEmit src/sandbox-manager.ts
```

**Step 5: Commit**

```bash
git add src/sandbox-manager.ts
git commit -m "feat: add deployProject, wakeProject, undeployProject to SandboxManager"
```

---

## Task 4: Add Deploy Endpoints to Builder API

**Files:**
- Modify: `synth-code/gateway/src/builder-api.ts` (add after line 168, before GET `/projects`)

**Step 1: Add deploy endpoint**

Insert after the `POST /projects/stop` handler (after line 168):

```typescript
app.post('/projects/deploy', requireAuth, async (req: Request, res: Response) => {
  const { projectName, userId } = req.body as {
    projectName?: string;
    userId?: string;
  };

  if (!projectName || !userId) {
    res.status(400).json({ error: 'projectName and userId are required' });
    return;
  }

  console.log(`[builder-api] deploy project=${projectName} user=${userId}`);

  try {
    const sm = await getSandboxManager();
    const result = await sm.deployProject(projectName, userId);
    res.json(result);
  } catch (err: any) {
    console.error('[builder-api] deploy error:', err);
    res.status(500).json({ error: err.message ?? 'Internal error' });
  }
});

app.post('/projects/wake', requireAuth, async (req: Request, res: Response) => {
  const { projectName, userId } = req.body as {
    projectName?: string;
    userId?: string;
  };

  if (!projectName || !userId) {
    res.status(400).json({ error: 'projectName and userId are required' });
    return;
  }

  console.log(`[builder-api] wake project=${projectName} user=${userId}`);

  try {
    const sm = await getSandboxManager();
    const result = await sm.wakeProject(projectName, userId);
    res.json(result);
  } catch (err: any) {
    console.error('[builder-api] wake error:', err);
    res.status(500).json({ error: err.message ?? 'Internal error' });
  }
});

app.post('/projects/undeploy', requireAuth, async (req: Request, res: Response) => {
  const { projectName, userId } = req.body as {
    projectName?: string;
    userId?: string;
  };

  if (!projectName || !userId) {
    res.status(400).json({ error: 'projectName and userId are required' });
    return;
  }

  console.log(`[builder-api] undeploy project=${projectName} user=${userId}`);

  try {
    const sm = await getSandboxManager();
    const result = await sm.undeployProject(projectName, userId);
    res.json(result);
  } catch (err: any) {
    console.error('[builder-api] undeploy error:', err);
    res.status(500).json({ error: err.message ?? 'Internal error' });
  }
});
```

**Step 2: Start deploy watchdog on startup**

In the `start()` function (line 185), after SandboxManager initialization (line 189), add:
```typescript
sandboxManager.startDeployWatchdog();
console.log('[builder-api] Deploy watchdog started');
```

**Step 3: Compile and verify**

```bash
cd /Users/sidgraph/synth-code
npx tsc --noEmit gateway/src/builder-api.ts
```

**Step 4: Commit**

```bash
git add gateway/src/builder-api.ts
git commit -m "feat: add deploy/wake/undeploy endpoints to builder API"
```

---

## Task 5: Add Deploy Methods to BuilderClient (synth-code)

**Files:**
- Modify: `synth-code/gateway/src/builder-client.ts` (add after `stopProject()` at line 153)

**Step 1: Add deploy methods**

Insert after `stopProject()` method (after line 153):

```typescript
  async deployProject(
    name: string,
    userId: string,
  ): Promise<{ url: string; status: string; deployment: any }> {
    const url = `${this.baseUrl}/projects/deploy`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name, userId }),
      },
      BUILD_TIMEOUT_MS, // deploy can take a while (production build)
    );
    return handleResponse<{ url: string; status: string; deployment: any }>(response, url);
  }

  async wakeProject(
    name: string,
    userId: string,
  ): Promise<{ url: string; status: string }> {
    const url = `${this.baseUrl}/projects/wake`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name, userId }),
      },
      DEFAULT_TIMEOUT_MS,
    );
    return handleResponse<{ url: string; status: string }>(response, url);
  }

  async undeployProject(
    name: string,
    userId: string,
  ): Promise<{ success: boolean }> {
    const url = `${this.baseUrl}/projects/undeploy`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name, userId }),
      },
      DEFAULT_TIMEOUT_MS,
    );
    return handleResponse<{ success: boolean }>(response, url);
  }
```

**Step 2: Commit**

```bash
git add gateway/src/builder-client.ts
git commit -m "feat: add deployProject, wakeProject, undeployProject to BuilderClient"
```

---

## Task 6: Add Deploy Methods to BuilderClient (proactive-agents)

**Files:**
- Modify: `proactive-agents/gateway/src/builder-client.ts` (add after `stopProject()` at line 153)

**Context:** This is a copy of the same client in the proactive-agents repo. Must stay in sync.

**Step 1: Add the same 3 methods from Task 5**

Insert after `stopProject()` (line 153), identical code to Task 5 Step 1.

**Step 2: Update `SandboxManagerLike` type**

In `proactive-agents/gateway/src/user-queue.ts`, update the type at line 28:
```typescript
type SandboxManagerLike = {
  createProject(name: string, description: string): Promise<any>;
  buildProject(name: string, prompt: string): Promise<any>;
  previewProject(name: string): Promise<any>;
  stopProject(name: string): Promise<void>;
  deployProject(name: string, userId: string): Promise<any>;
  wakeProject(name: string, userId: string): Promise<any>;
  undeployProject(name: string, userId: string): Promise<any>;
};
```

**Step 3: Add sandbox task handling**

In `proactive-agents/gateway/src/user-queue.ts`, update the task type check at line 719:
```typescript
if (this.sandboxManager && ['create_project', 'build_project', 'preview_project', 'stop_project', 'deploy_project', 'wake_project', 'undeploy_project'].includes(type)) {
```

Add handlers after the `stop_project` handler (after line 748):
```typescript
        } else if (type === 'deploy_project') {
          sandboxResult = await this.sandboxManager.deployProject(
            data.project_name as string,
            userId,
          );
        } else if (type === 'wake_project') {
          sandboxResult = await this.sandboxManager.wakeProject(
            data.project_name as string,
            userId,
          );
        } else if (type === 'undeploy_project') {
          sandboxResult = await this.sandboxManager.undeployProject(
            data.project_name as string,
            userId,
          );
```

**Step 4: Compile and verify**

```bash
cd /Users/sidgraph/proactive-agents
npx tsc --noEmit gateway/src/user-queue.ts gateway/src/builder-client.ts
```

**Step 5: Commit**

```bash
git add gateway/src/builder-client.ts gateway/src/user-queue.ts
git commit -m "feat: add deploy/wake/undeploy to BuilderClient and UserQueue task routing"
```

---

## Task 7: Add MCP Tool Definitions for Agent Container

**Files:**
- Modify: `proactive-agents/container/agent-runner/src/ipc-mcp-stdio.ts` (add after `stop_project` tool at line 530)

**Step 1: Add `deploy_project` MCP tool**

Insert after the `stop_project` tool (after line 530):

```typescript
server.tool(
  'deploy_project',
  'Deploy a built dashboard to a live public URL. The dashboard will be accessible at https://app.getsynth.io/d/{userId}/{slug}/. Requires the project to be built first with build_project. Each user can have max 3 deployed dashboards.',
  {
    project_name: z.string().describe('Name of the project to deploy'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-deploy');
    writeIpcFile(TASKS_DIR, {
      type: 'deploy_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Deploy failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard deployed!\n\nLive URL: ${result.url}\nStatus: ${result.status}\n\nShare this link with anyone — it works in any browser. The dashboard auto-sleeps after 7 days of no traffic and can be woken with wake_project.` }],
    };
  },
);

server.tool(
  'wake_project',
  'Wake a sleeping deployed dashboard. Dashboards auto-sleep after 7 days of no traffic. Waking takes ~5 seconds.',
  {
    project_name: z.string().describe('Name of the deployed project to wake'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-wake');
    writeIpcFile(TASKS_DIR, {
      type: 'wake_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Wake failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard is live again!\n\nURL: ${result.url}\nStatus: ${result.status}` }],
    };
  },
);

server.tool(
  'undeploy_project',
  'Permanently take a deployed dashboard offline. Removes it from the live URL. Data volume is preserved for potential re-deploy.',
  {
    project_name: z.string().describe('Name of the deployed project to undeploy'),
  },
  async (args) => {
    const requestId = generateRequestId('sandbox-undeploy');
    writeIpcFile(TASKS_DIR, {
      type: 'undeploy_project',
      project_name: args.project_name,
      requestId,
      groupFolder,
      timestamp: new Date().toISOString(),
    });

    const result = await waitForSandboxResult(requestId);
    if (result.error) {
      return { content: [{ type: 'text' as const, text: `Undeploy failed: ${result.error}` }], isError: true };
    }
    return {
      content: [{ type: 'text' as const, text: `Dashboard "${args.project_name}" has been taken offline. Data preserved — you can re-deploy anytime.` }],
    };
  },
);
```

**Step 2: Compile and verify**

```bash
cd /Users/sidgraph/proactive-agents
npx tsc --noEmit container/agent-runner/src/ipc-mcp-stdio.ts
```

**Step 3: Commit**

```bash
git add container/agent-runner/src/ipc-mcp-stdio.ts
git commit -m "feat: add deploy_project, wake_project, undeploy_project MCP tools"
```

---

## Task 8: Update Agent Instructions (CLAUDE.md + SKILL.md)

**Files:**
- Modify: `proactive-agents/groups/global/CLAUDE.md` (line 72-76, tools section)
- Modify: `proactive-agents/container/skills/pm-pipeline/SKILL.md` (line 76, step 12)

**Step 1: Update global CLAUDE.md dashboard builder tools**

Replace the Dashboard Builder section (lines 72-76) with:
```markdown
*Dashboard Builder:*
• `create_project` — Spin up a builder sandbox for a dashboard project
• `build_project` — Send a technical spec to the builder sandbox to compile into a working dashboard
• `preview_project` — Take a screenshot of the running dashboard and return it
• `deploy_project` — Deploy a built dashboard to a live public URL (max 3 per user)
• `wake_project` — Wake a sleeping deployed dashboard (~5 seconds)
• `undeploy_project` — Take a deployed dashboard offline permanently
• `stop_project` — Tear down the builder sandbox (not the deployed version)
```

**Step 2: Update pm-pipeline SKILL.md step 12**

In the pipeline checklist (line 76), update step 12:
```markdown
12. **BUILD & PREVIEW** — CHECKPOINT: "Want me to build it?" — If yes: `create_project()` → `build_project(spec)` → `preview_project()` → send screenshot — enter iterative feedback mode — when approved: `deploy_project()` → send live URL
```

Also update the detailed BUILD & PREVIEW section (around line 1596) to add a deploy sub-step after the iterative loop:

```markdown
### Step 6: Deploy to Live URL

After the user approves the final preview ("looks good", "perfect", "done", "ship it"):

1. Call `deploy_project` with the project name
2. Receive the live URL (e.g. `https://app.getsynth.io/d/a3f8b2c1/sales-dashboard`)
3. Send to user:

```
Your dashboard is live!

🔗 {url}

Share this link with anyone — it works in any browser.

Notes:
• The dashboard auto-sleeps after 7 days of no visits — just ask me to wake it
• You can have up to 3 live dashboards — ask me to see or manage them
• Want changes? Just tell me what to update and I'll re-deploy
```

4. Call `stop_project` to tear down the builder container (deploy container stays running)
5. Update `state.json` → `status: "deployed"`, add `url` field
```

**Step 3: Commit**

```bash
git add groups/global/CLAUDE.md container/skills/pm-pipeline/SKILL.md
git commit -m "feat: add deploy tools to agent instructions and pm-pipeline skill"
```

---

## Task 9: Rebuild Container Image & Deploy to EC2s

**Step 1: Rebuild the agent container image (proactive-agents)**

```bash
cd /Users/sidgraph/proactive-agents
./container/build.sh
```

This recompiles `ipc-mcp-stdio.ts` with the new MCP tools into the container image.

**Step 2: Deploy synth-code changes to synthcode EC2**

Push changes to synth-code repo, then on the EC2:
```bash
cd /home/ec2-user/synth-code
git pull
npm run build
sudo systemctl restart synthcode-builder
```

**Step 3: Deploy proactive-agents changes to nanoclaw EC2**

Push changes, then on the EC2:
```bash
cd /home/ec2-user/nanoclaw
git pull
npm run build
./container/build.sh
sudo systemctl restart nanoclaw-gateway
```

**Step 4: Verify Caddy on synthcode EC2**

```bash
curl -s https://app.getsynth.io/
# Expected: "Dashboard not found" (404) — Caddy is running
```

**Step 5: End-to-end test**

1. Send "Build me a test dashboard" via Telegram
2. Agent should activate pm-pipeline, ask clarification questions
3. After build + preview, say "looks good, deploy it"
4. Agent calls `deploy_project` → returns live URL
5. Open URL in browser → dashboard loads

---

## Task Summary

| Task | Repo | What |
|------|------|------|
| 1 | Infrastructure | Install Caddy on synthcode EC2 |
| 2 | synth-code | Create DeployManager (registry, Caddy, watchdog) |
| 3 | synth-code | Add deploy/wake/undeploy to SandboxManager |
| 4 | synth-code | Add 3 new API endpoints to builder-api |
| 5 | synth-code | Add 3 methods to BuilderClient (synth-code copy) |
| 6 | proactive-agents | Add 3 methods to BuilderClient + UserQueue routing |
| 7 | proactive-agents | Add 3 MCP tool definitions for agent container |
| 8 | proactive-agents | Update CLAUDE.md + pm-pipeline SKILL.md |
| 9 | Both | Rebuild, deploy, verify end-to-end |

**Dependency order:** Tasks 1 → 2 → 3 → 4 → 5 (synth-code side). Tasks 6 → 7 → 8 (proactive-agents side, can run in parallel with synth-code tasks). Task 9 depends on all others.
