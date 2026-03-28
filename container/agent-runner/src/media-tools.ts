/**
 * Media Processing MCP Tools
 *
 * PDF text extraction, video/audio processing using system tools.
 * Requires poppler-utils and ffmpeg installed in the container.
 *
 * Tools:
 *   pdf_extract_text - Extract text from PDF using pdftotext
 *   video_extract_frame - Extract a frame from video at timestamp
 *   video_extract_audio - Extract audio track from video
 *   audio_transcribe - Transcribe audio using Whisper API
 *   image_describe - Describe an image (returns base64 for Claude Vision)
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const MEDIA_DIR = '/workspace/group/media';

export function registerMediaTools(server: McpServer): void {
  server.tool(
    'pdf_extract_text',
    'Extract text content from a PDF file. Uses pdftotext (poppler-utils). Returns the full text content.',
    {
      file_path: z.string().describe('Path to the PDF file'),
      first_page: z
        .number()
        .optional()
        .describe('First page to extract (default: 1)'),
      last_page: z
        .number()
        .optional()
        .describe('Last page to extract (default: all)'),
    },
    async (args) => {
      try {
        if (!fs.existsSync(args.file_path)) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `File not found: ${args.file_path}`,
              },
            ],
            isError: true,
          };
        }

        let cmd = `pdftotext -layout "${args.file_path}" -`;
        if (args.first_page)
          cmd = `pdftotext -f ${args.first_page} -layout "${args.file_path}" -`;
        if (args.last_page)
          cmd = `pdftotext -f ${args.first_page || 1} -l ${args.last_page} -layout "${args.file_path}" -`;

        const text = execSync(cmd, {
          maxBuffer: 10 * 1024 * 1024,
          timeout: 30000,
        }).toString();
        const truncated =
          text.length > 50000
            ? text.slice(0, 50000) + '\n...(truncated at 50K chars)'
            : text;

        return { content: [{ type: 'text' as const, text: truncated }] };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `PDF extraction failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'video_extract_frame',
    'Extract a single frame from a video file at a specific timestamp. Uses ffmpeg.',
    {
      file_path: z.string().describe('Path to the video file'),
      timestamp: z
        .string()
        .describe('Timestamp to extract frame (e.g., "00:01:30" or "90")'),
    },
    async (args) => {
      try {
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const output = path.join(MEDIA_DIR, `frame-${Date.now()}.png`);
        execSync(
          `ffmpeg -ss ${args.timestamp} -i "${args.file_path}" -frames:v 1 -q:v 2 "${output}" -y`,
          { timeout: 30000 },
        );
        return {
          content: [
            { type: 'text' as const, text: `Frame extracted: ${output}` },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Frame extraction failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'video_extract_audio',
    'Extract the audio track from a video file. Uses ffmpeg. Returns path to the audio file.',
    {
      file_path: z.string().describe('Path to the video file'),
      format: z
        .enum(['mp3', 'wav', 'ogg'])
        .optional()
        .describe('Output audio format (default: mp3)'),
    },
    async (args) => {
      try {
        fs.mkdirSync(MEDIA_DIR, { recursive: true });
        const fmt = args.format || 'mp3';
        const output = path.join(MEDIA_DIR, `audio-${Date.now()}.${fmt}`);
        execSync(
          `ffmpeg -i "${args.file_path}" -vn -acodec ${fmt === 'mp3' ? 'libmp3lame' : fmt === 'ogg' ? 'libvorbis' : 'pcm_s16le'} "${output}" -y`,
          { timeout: 120000 },
        );
        return {
          content: [
            { type: 'text' as const, text: `Audio extracted: ${output}` },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Audio extraction failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'audio_transcribe',
    'Transcribe an audio file to text using OpenAI Whisper API. Requires OPENAI_API_KEY.',
    {
      file_path: z
        .string()
        .describe('Path to the audio file (mp3, wav, ogg, m4a)'),
    },
    async (args) => {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) {
        return {
          content: [
            {
              type: 'text' as const,
              text: 'Transcription unavailable: OPENAI_API_KEY not set.',
            },
          ],
          isError: true,
        };
      }

      try {
        const file = fs.readFileSync(args.file_path);
        const filename = path.basename(args.file_path);
        const formData = new FormData();
        formData.append('file', new Blob([file]), filename);
        formData.append('model', 'whisper-1');

        const response = await fetch(
          'https://api.openai.com/v1/audio/transcriptions',
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}` },
            body: formData,
          },
        );

        if (!response.ok) {
          const err = await response.text();
          return {
            content: [
              {
                type: 'text' as const,
                text: `Whisper API error: ${response.status} ${err}`,
              },
            ],
            isError: true,
          };
        }

        const result = (await response.json()) as { text: string };
        return {
          content: [
            { type: 'text' as const, text: `Transcription:\n${result.text}` },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Transcription failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'image_describe',
    'Get the file path and metadata for an image, ready for Claude Vision analysis. Returns the path you can reference in your response.',
    {
      file_path: z.string().describe('Path to the image file'),
    },
    async (args) => {
      try {
        if (!fs.existsSync(args.file_path)) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `File not found: ${args.file_path}`,
              },
            ],
            isError: true,
          };
        }

        const stats = fs.statSync(args.file_path);
        const ext = path.extname(args.file_path).toLowerCase();
        const sizeMb = (stats.size / (1024 * 1024)).toFixed(2);

        return {
          content: [
            {
              type: 'text' as const,
              text: `Image: ${args.file_path}\nFormat: ${ext}\nSize: ${sizeMb} MB\nUse send_message with file_path to share with user, or reference in your analysis.`,
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Image describe failed: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'list_uploads',
    'List all uploaded files for this user — active (available on disk) and expired (summary only). Use this to see what files you have access to or recall past uploads.',
    {},
    async () => {
      const manifestPath = '/workspace/group/uploads/index.jsonl';
      try {
        if (!fs.existsSync(manifestPath)) {
          return {
            content: [{ type: 'text' as const, text: 'No uploads found.' }],
          };
        }

        interface ManifestEntry {
          id: string;
          originalName: string;
          category: string;
          sizeBytes: number;
          uploadedAt: string;
          status: 'active' | 'expired';
          expiredAt?: string;
          workspacePath: string;
          summary?: string;
        }

        const lines = fs
          .readFileSync(manifestPath, 'utf-8')
          .trim()
          .split('\n')
          .filter(Boolean);
        const entries: ManifestEntry[] = lines
          .map((l) => {
            try {
              return JSON.parse(l) as ManifestEntry;
            } catch {
              return null;
            }
          })
          .filter((e): e is ManifestEntry => e !== null);

        if (entries.length === 0) {
          return {
            content: [{ type: 'text' as const, text: 'No uploads found.' }],
          };
        }

        const active = entries.filter((e) => e.status === 'active');
        const expired = entries.filter((e) => e.status === 'expired');
        const out: string[] = [];

        if (active.length > 0) {
          out.push('[active]');
          for (const e of active) {
            const sizeMb = (e.sizeBytes / 1024 / 1024).toFixed(1);
            const date = e.uploadedAt.split('T')[0];
            out.push(
              `• ${e.id} — ${e.originalName} (${e.category}, ${sizeMb} MB) — uploaded ${date}`,
            );
            out.push(`  Path: ${e.workspacePath}`);
          }
        }

        if (expired.length > 0) {
          out.push('\n[expired — summary only]');
          for (const e of expired) {
            const date = e.expiredAt?.split('T')[0] ?? 'unknown';
            out.push(
              `• ${e.id} — ${e.originalName} (${e.category}) — expired ${date}`,
            );
            if (e.summary) out.push(`  Summary: ${e.summary}`);
          }
        }

        return {
          content: [{ type: 'text' as const, text: out.join('\n') }],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Failed to read uploads: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'index_file_summary',
    'Save a summary of an uploaded file to the uploads manifest. Call this after processing a file so the summary survives after the file is cleaned up (7-day TTL).',
    {
      upload_id: z
        .string()
        .describe('The upload ID (e.g. "upl_abc123") from the file notification'),
      summary: z
        .string()
        .describe(
          'A brief summary of the file contents (1-3 sentences)',
        ),
    },
    async (args) => {
      const manifestPath = '/workspace/group/uploads/index.jsonl';
      try {
        if (!fs.existsSync(manifestPath)) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Upload ${args.upload_id} not found in manifest.`,
              },
            ],
            isError: true,
          };
        }

        interface ManifestEntry {
          id: string;
          summary?: string;
          [key: string]: unknown;
        }

        const lines = fs
          .readFileSync(manifestPath, 'utf-8')
          .trim()
          .split('\n')
          .filter(Boolean);
        let found = false;
        const updated = lines.map((line) => {
          try {
            const entry = JSON.parse(line) as ManifestEntry;
            if (entry.id === args.upload_id) {
              found = true;
              return JSON.stringify({ ...entry, summary: args.summary });
            }
            return line;
          } catch {
            return line;
          }
        });

        if (!found) {
          return {
            content: [
              {
                type: 'text' as const,
                text: `Upload ID ${args.upload_id} not found.`,
              },
            ],
            isError: true,
          };
        }

        fs.writeFileSync(manifestPath, updated.join('\n') + '\n', 'utf-8');
        return {
          content: [
            {
              type: 'text' as const,
              text: `Summary saved for ${args.upload_id}.`,
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Failed to save summary: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );
}
