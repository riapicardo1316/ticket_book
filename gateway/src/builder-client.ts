import fs from 'fs/promises';

// ── Types mirrored from src/types.ts ────────────────────────────────────────
// These are duplicated here because the gateway's rootDir is gateway/src and
// cannot import from the monorepo root src/. Keep in sync with src/types.ts.

export interface SandboxState {
  projectName: string;
  containerId: string;
  containerName: string;
  hostPort: number;
  status: 'creating' | 'ready' | 'building' | 'running' | 'stopped' | 'error';
  sessionId: string;
  createdAt: string;
  lastActivityAt: string;
  devServerPid?: number;
  error?: string;
}

export interface BuildResult {
  success: boolean;
  summary: string;
  filesChanged: string[];
  error?: string;
  errorType?: 'claude_api' | 'npm_install' | 'build_fail' | 'timeout' | 'unknown';
  costUsd?: number;
  durationMs?: number;
}

export interface PreviewResult {
  screenshotPath: string;
}

export interface CreateProjectResult {
  projectName: string;
  hostPort: number;
  status: 'ready';
}

// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_TIMEOUT_MS = 60_000;
const BUILD_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes — builds can take up to 10 min

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    return response;
  } catch (err: any) {
    if (err.name === 'AbortError') {
      throw new Error(`Request to ${url} timed out after ${timeoutMs}ms`);
    }
    throw new Error(`Network error reaching ${url}: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

async function handleResponse<T>(response: Response, url: string): Promise<T> {
  if (!response.ok) {
    let errorMessage = `HTTP ${response.status} from ${url}`;
    try {
      const body = await response.json() as { error?: string; message?: string };
      errorMessage += `: ${body.error ?? body.message ?? JSON.stringify(body)}`;
    } catch {
      // ignore JSON parse errors on error body
    }
    throw new Error(errorMessage);
  }
  return response.json() as Promise<T>;
}

export class BuilderClient {
  private baseUrl: string;
  private headers: Record<string, string>;

  constructor(baseUrl: string, apiToken: string) {
    // Strip trailing slash for consistent URL construction
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.headers = {
      'Authorization': `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    };
  }

  async createProject(name: string, _description: string): Promise<CreateProjectResult> {
    const url = `${this.baseUrl}/projects/create`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name }),
      },
      DEFAULT_TIMEOUT_MS,
    );
    return handleResponse<CreateProjectResult>(response, url);
  }

  async buildProject(name: string, prompt: string): Promise<BuildResult> {
    const url = `${this.baseUrl}/projects/build`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name, prompt }),
      },
      BUILD_TIMEOUT_MS,
    );
    return handleResponse<BuildResult>(response, url);
  }

  async previewProject(name: string): Promise<PreviewResult> {
    const url = `${this.baseUrl}/projects/preview`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name }),
      },
      DEFAULT_TIMEOUT_MS,
    );
    const data = await handleResponse<{ screenshot: string; hostPort: number }>(response, url);

    // Decode base64 screenshot and write to a timestamped temp path for concurrency safety
    const screenshotPath = `/tmp/builder-preview-${name}-${Date.now()}.png`;
    const imageBuffer = Buffer.from(data.screenshot, 'base64');
    await fs.writeFile(screenshotPath, imageBuffer);

    return { screenshotPath };
  }

  async stopProject(name: string): Promise<void> {
    const url = `${this.baseUrl}/projects/stop`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({ projectName: name }),
      },
      DEFAULT_TIMEOUT_MS,
    );
    await handleResponse<unknown>(response, url);
  }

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
      BUILD_TIMEOUT_MS,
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

  async listProjects(): Promise<SandboxState[]> {
    const url = `${this.baseUrl}/projects`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: this.headers,
      },
      DEFAULT_TIMEOUT_MS,
    );
    return handleResponse<SandboxState[]>(response, url);
  }

  async healthCheck(): Promise<{ status: string; activeSandboxes: number; availableSlots: number }> {
    const url = `${this.baseUrl}/health`;
    const response = await fetchWithTimeout(
      url,
      {
        method: 'GET',
        headers: this.headers,
      },
      DEFAULT_TIMEOUT_MS,
    );
    return handleResponse<{ status: string; activeSandboxes: number; availableSlots: number }>(response, url);
  }
}
