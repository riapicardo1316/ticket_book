/**
 * TTS MCP Tool
 *
 * Text-to-speech using OpenAI TTS API.
 * Generates audio files that can be sent via send_message.
 *
 * Tools:
 *   tts - Convert text to speech audio
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';

const AUDIO_DIR = '/workspace/group/audio';

export function registerTtsTools(server: McpServer): void {
  server.tool(
    'tts',
    'Convert text to speech audio. Generates an audio file you can send to the user via send_message with file_path. Requires OPENAI_API_KEY in environment.',
    {
      text: z.string().describe('Text to convert to speech'),
      voice: z
        .enum(['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'])
        .optional()
        .describe('Voice to use (default: "nova")'),
      speed: z
        .number()
        .optional()
        .describe('Speed multiplier 0.25-4.0 (default: 1.0)'),
    },
    async (args) => {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'TTS unavailable: OPENAI_API_KEY not set.',
            },
          ],
          isError: true,
        };
      }

      try {
        fs.mkdirSync(AUDIO_DIR, { recursive: true });
        const filename = `tts-${Date.now()}.mp3`;
        const filepath = path.join(AUDIO_DIR, filename);

        const response = await fetch('https://api.openai.com/v1/audio/speech', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'tts-1',
            input: args.text.slice(0, 4096), // API limit
            voice: args.voice || 'nova',
            speed: args.speed || 1.0,
            response_format: 'mp3',
          }),
        });

        if (!response.ok) {
          const err = await response.text();
          return {
            content: [
              {
                type: 'text' as const,
                text: `TTS API error: ${response.status} ${err}`,
              },
            ],
            isError: true,
          };
        }

        const buffer = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(filepath, buffer);

        return {
          content: [
            {
              type: 'text' as const,
              text: `Audio generated: ${filepath}\nUse send_message with file_path="${filepath}" and file_type="document" to send it.`,
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `TTS failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
