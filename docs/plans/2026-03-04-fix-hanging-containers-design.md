# Fix Hanging Container Bug

## Problem

The gateway's container timeout kills the local `docker run` CLI process but not the actual Docker container. This causes:

1. Orphaned containers accumulate (observed 4 containers running 2+ hours)
2. On gateway restart, `activeRuns` state is lost but orphaned containers consume resources
3. Users hit "Agent is already processing a message" when their container hangs

## Solution

Three targeted changes in the gateway.

### 1. Fix container kill mechanism

**File:** `gateway/src/containers.ts`

Replace `container.kill('SIGTERM')` with `docker kill <containerName>`. The `docker kill` command sends SIGKILL directly to the container's PID 1. The `--rm` flag on the container handles cleanup. The `close` event on the child process still fires normally.

```typescript
const timeout = setTimeout(() => {
  console.warn(`Container ${containerName} timed out, killing`);
  spawn('docker', ['kill', containerName], { stdio: 'ignore' });
}, containerTimeoutMs);
```

### 2. Configurable timeout

**File:** `gateway/src/config.ts`

Add `CONTAINER_TIMEOUT_MS` env var, defaulting to 300000 (5 minutes).

### 3. Startup cleanup

**File:** `gateway/src/containers.ts`

Add `cleanupStaleContainers()` using `spawnSync` to find and kill any `nanoclaw-tg-*` containers from a previous gateway run.

**File:** `gateway/src/index.ts`

Call `cleanupStaleContainers()` synchronously at startup before accepting messages.

## Files to Modify

- `gateway/src/config.ts` - Add CONTAINER_TIMEOUT_MS
- `gateway/src/containers.ts` - Fix timeout kill, add cleanupStaleContainers()
- `gateway/src/index.ts` - Call cleanupStaleContainers() at startup

## Out of Scope

- Health-check polling of running containers
- Retry/queue for messages hitting the concurrency guard
- Persistent tracking of active containers
- Graceful shutdown handler for the gateway
