/**
 * ACP Integration (External Agent Spawning)
 *
 * Spawns external agent processes (claude, codex) as subprocesses.
 * Returns their output after completion or timeout.
 *
 * Tools:
 *   spawn_agent - Spawn an external agent process
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { spawn } from 'child_process';

const DEFAULT_TIMEOUT_MS = 120_000; // 2 minutes

export function registerAcpTools(server: McpServer): void {
  server.tool(
    'spawn_agent',
    'Spawn an external agent (claude or codex) as a subprocess. The agent runs in the workspace and returns its output. Useful for delegating complex tasks to a specialized agent.',
    {
      agent: z.enum(['claude', 'codex']).describe('Which agent to spawn'),
      prompt: z.string().describe('The prompt/instruction for the agent'),
      timeout_ms: z
        .number()
        .optional()
        .describe('Timeout in milliseconds (default: 120000)'),
    },
    async (args) => {
      const timeout = args.timeout_ms || DEFAULT_TIMEOUT_MS;
      const cwd = '/workspace/group';

      return new Promise((resolve) => {
        const chunks: string[] = [];
        let finished = false;

        const proc = spawn(args.agent, ['--print', args.prompt], {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout,
          env: { ...process.env, CI: '1' },
        });

        proc.stdout?.on('data', (data) => chunks.push(data.toString()));
        proc.stderr?.on('data', (data) => chunks.push(data.toString()));

        const timer = setTimeout(() => {
          if (!finished) {
            finished = true;
            proc.kill('SIGTERM');
            resolve({
              content: [
                {
                  type: 'text' as const,
                  text: `Agent timeout after ${timeout}ms. Partial output:\n${chunks.join('')}`,
                },
              ],
              isError: true,
            });
          }
        }, timeout);

        proc.on('close', (code) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          const output = chunks.join('');

          if (code !== 0) {
            resolve({
              content: [
                {
                  type: 'text' as const,
                  text: `Agent exited with code ${code}.\nOutput:\n${output}`,
                },
              ],
              isError: true,
            });
          } else {
            resolve({
              content: [
                { type: 'text' as const, text: output || '(no output)' },
              ],
            });
          }
        });

        proc.on('error', (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve({
            content: [
              {
                type: 'text' as const,
                text: `Failed to spawn ${args.agent}: ${err.message}`,
              },
            ],
            isError: true,
          });
        });
      });
    },
  );
}
