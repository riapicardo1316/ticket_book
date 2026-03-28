import { Bot, InputFile } from 'grammy';
import fs from 'fs';
import path from 'path';
import { TELEGRAM_BOT_TOKEN, ENABLE_VOICE } from './config.js';
import { consumeLinkToken, getUserByTelegramId, updateUser } from './db.js';
import { DATA_DIR } from './containers.js';
import { checkAccessGate } from './access-gate.js';
import {
  appendUploadEntry,
  generateUploadId,
  type UploadEntry,
} from './uploads-manager.js';

// ─── File handling constants ────────────────────────────────────────────────

const TELEGRAM_MAX_FILE_BYTES = 20 * 1024 * 1024; // 20 MB — Telegram bot API limit
const PDF_MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB — ~100 pages
const TEXT_INLINE_LIMIT = 20 * 1024; // 20 KB — inline content directly, skip saving

// ─── File handling helpers ───────────────────────────────────────────────────

async function downloadTelegramFile(
  filePath: string,
): Promise<Buffer | null> {
  try {
    const url = `https://api.telegram.org/file/bot${TELEGRAM_BOT_TOKEN}/${filePath}`;
    const response = await fetch(url);
    if (!response.ok) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

type FileCategory = 'image' | 'pdf' | 'audio' | 'video' | 'text' | 'other';

function classifyFile(ext: string): {
  category: FileCategory;
  hint: string;
  maxBytes: number;
} {
  const IMAGE_EXTS = [
    '.jpg',
    '.jpeg',
    '.png',
    '.gif',
    '.webp',
    '.bmp',
    '.tiff',
  ];
  const AUDIO_EXTS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'];
  const VIDEO_EXTS = ['.mp4', '.mov', '.avi', '.mkv', '.webm'];
  const TEXT_EXTS = [
    '.csv',
    '.md',
    '.txt',
    '.json',
    '.yaml',
    '.yml',
    '.xml',
    '.html',
    '.log',
    '.ts',
    '.js',
    '.py',
  ];

  if (IMAGE_EXTS.includes(ext))
    return {
      category: 'image',
      hint: 'Use image_describe to analyse this image.',
      maxBytes: TELEGRAM_MAX_FILE_BYTES,
    };
  if (ext === '.pdf')
    return {
      category: 'pdf',
      hint: 'Use pdf_extract_text to read this document.',
      maxBytes: PDF_MAX_FILE_BYTES,
    };
  if (AUDIO_EXTS.includes(ext))
    return {
      category: 'audio',
      hint: 'Use audio_transcribe to transcribe this audio.',
      maxBytes: TELEGRAM_MAX_FILE_BYTES,
    };
  if (VIDEO_EXTS.includes(ext))
    return {
      category: 'video',
      hint: 'Use video_extract_audio then audio_transcribe, or video_extract_frame to get a frame.',
      maxBytes: TELEGRAM_MAX_FILE_BYTES,
    };
  if (TEXT_EXTS.includes(ext))
    return {
      category: 'text',
      hint: '',
      maxBytes: TELEGRAM_MAX_FILE_BYTES,
    };
  return { category: 'other', hint: '', maxBytes: TELEGRAM_MAX_FILE_BYTES };
}

type OnLinked = (
  userId: string,
  telegramUserId: string,
) => void | Promise<void>;
type OnTelegramMessage = (
  userId: string,
  telegramUserId: string,
  text: string,
) => void;

let onLinkedCallback: OnLinked | undefined;
let onMessageCallback: OnTelegramMessage | undefined;

export function setOnLinkedCallback(cb: OnLinked): void {
  onLinkedCallback = cb;
}

export function setOnMessageCallback(cb: OnTelegramMessage): void {
  onMessageCallback = cb;
}

let bot: Bot;

// ─── Typing indicator management ───
const typingIntervals = new Map<string, ReturnType<typeof setInterval>>();

function startTypingIndicator(chatId: number): void {
  const key = String(chatId);
  if (typingIntervals.has(key)) return; // already typing
  // Send immediately, then repeat every 4.5s (Telegram clears after 5s)
  bot.api.sendChatAction(chatId, 'typing').catch(() => {});
  const interval = setInterval(() => {
    bot.api.sendChatAction(chatId, 'typing').catch(() => {});
  }, 4500);
  typingIntervals.set(key, interval);
}

function stopTypingIndicator(chatId: number): void {
  const key = String(chatId);
  const interval = typingIntervals.get(key);
  if (interval) {
    clearInterval(interval);
    typingIntervals.delete(key);
  }
}

export async function startBot(): Promise<Bot> {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN not set');
  }

  bot = new Bot(TELEGRAM_BOT_TOKEN);

  bot.command('start', async (ctx) => {
    const payload = ctx.match;
    if (!payload) {
      await ctx.reply(
        'Welcome! Please sign up through getsynth.io to get started.',
      );
      return;
    }

    const user = consumeLinkToken(payload);
    if (!user) {
      await ctx.reply(
        'This link has expired or is invalid. Please try again from the setup page.',
      );
      return;
    }

    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) {
      await ctx.reply(
        'Could not identify your Telegram account. Please try again.',
      );
      return;
    }

    updateUser(user.id, { telegram_user_id: telegramUserId });

    const firstName = ctx.from?.first_name || 'there';

    await ctx.reply(`Hey ${firstName}! I'm Synth, your personal assistant.`);
    await new Promise((r) => setTimeout(r, 1000));
    await ctx.reply(
      `I'd love to get to know what you're building so I can actually be useful. ` +
        `Drop me your website or company URL and I'll take a look!`,
    );

    if (onLinkedCallback) {
      await onLinkedCallback(user.id, telegramUserId);
    }
  });

  bot.on('message:text', async (ctx) => {
    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) return;

    const user = getUserByTelegramId(telegramUserId);
    if (!user) {
      await ctx.reply(
        'Your assistant is not set up yet. Please sign up through getsynth.io to get started.',
      );
      return;
    }

    const gate = checkAccessGate(user);
    if (!gate.allowed) {
      await ctx.reply(gate.message);
      return;
    }

    // Show "typing..." while bot processes
    startTypingIndicator(ctx.from.id);

    if (onMessageCallback) {
      onMessageCallback(user.id, telegramUserId, ctx.message.text);
    }
  });

  // Voice message handler (feature-flagged)
  if (ENABLE_VOICE) {
    bot.on('message:voice', async (ctx) => {
      const telegramUserId = ctx.from?.id?.toString();
      if (!telegramUserId) return;

      const user = getUserByTelegramId(telegramUserId);
      if (!user) return;

      const gate = checkAccessGate(user);
      if (!gate.allowed) {
        await ctx.reply(gate.message);
        return;
      }

      try {
        const tgFile = await ctx.getFile();
        if (!tgFile.file_path) {
          await ctx.reply('Could not download voice message.');
          return;
        }

        const buffer = await downloadTelegramFile(tgFile.file_path);
        if (!buffer) {
          await ctx.reply('Could not download voice message.');
          return;
        }

        // Save to uploads/ (persistent — not /tmp/)
        const uploadsDir = path.join(
          DATA_DIR,
          'users',
          user.id,
          'group',
          'uploads',
        );
        fs.mkdirSync(uploadsDir, { recursive: true });
        const filename = `voice-${Date.now()}.ogg`;
        const savedPath = path.join(uploadsDir, filename);
        fs.writeFileSync(savedPath, buffer);

        const uploadId = generateUploadId();
        const workspacePath = `/workspace/group/uploads/${filename}`;
        const entry: UploadEntry = {
          id: uploadId,
          filename,
          originalName: 'voice.ogg',
          workspacePath,
          category: 'audio',
          sizeBytes: buffer.length,
          uploadedAt: new Date().toISOString(),
          status: 'active',
        };
        appendUploadEntry(user.id, DATA_DIR, entry);

        // Attempt transcription — forward path regardless of outcome
        const { transcribeAudio } = await import('./voice/transcription.js');
        const transcript = await transcribeAudio(savedPath);

        startTypingIndicator(ctx.from.id);

        const text = transcript
          ? `[Voice — id: ${uploadId}]\nTranscription: ${transcript}`
          : `[Voice — id: ${uploadId}]\nPath: ${workspacePath}\nTranscription unavailable. Use audio_transcribe if needed.`;

        onMessageCallback?.(user.id, telegramUserId, text);
      } catch (err) {
        console.error('Voice message handling failed:', err);
        await ctx.reply('Failed to process voice message.');
      }
    });
  }

  // ─── Photo handler ──────────────────────────────────────────────────────────

  bot.on('message:photo', async (ctx) => {
    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) return;
    const user = getUserByTelegramId(telegramUserId);
    if (!user) return;
    const gate = checkAccessGate(user);
    if (!gate.allowed) {
      await ctx.reply(gate.message);
      return;
    }

    try {
      const photos = ctx.message.photo;
      const photo = photos[photos.length - 1]; // highest resolution
      const fileSize = photo.file_size ?? 0;

      if (fileSize > TELEGRAM_MAX_FILE_BYTES) {
        await ctx.reply(
          `Photo is too large (${(fileSize / 1024 / 1024).toFixed(1)} MB). Maximum is 20 MB.`,
        );
        return;
      }

      let tgFile;
      try {
        tgFile = await ctx.api.getFile(photo.file_id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.reply(
          msg.includes('file is too big')
            ? 'This photo is too large to download (exceeds Telegram\'s 20 MB bot limit).'
            : 'Could not download photo.',
        );
        return;
      }
      if (!tgFile.file_path) {
        await ctx.reply('Could not download photo.');
        return;
      }

      const buffer = await downloadTelegramFile(tgFile.file_path);
      if (!buffer) {
        await ctx.reply('Could not download photo.');
        return;
      }

      const uploadsDir = path.join(
        DATA_DIR,
        'users',
        user.id,
        'group',
        'uploads',
      );
      fs.mkdirSync(uploadsDir, { recursive: true });
      const filename = `photo-${Date.now()}.jpg`;
      fs.writeFileSync(path.join(uploadsDir, filename), buffer);

      const uploadId = generateUploadId();
      const workspacePath = `/workspace/group/uploads/${filename}`;
      const entry: UploadEntry = {
        id: uploadId,
        filename,
        originalName: 'photo.jpg',
        workspacePath,
        category: 'image',
        sizeBytes: buffer.length,
        uploadedAt: new Date().toISOString(),
        status: 'active',
      };
      appendUploadEntry(user.id, DATA_DIR, entry);

      const caption = ctx.message.caption ? `\n${ctx.message.caption}` : '';
      const sizeMb = (buffer.length / 1024 / 1024).toFixed(1);
      const text =
        `[Photo — id: ${uploadId}, ${sizeMb} MB]${caption}\n` +
        `Path: ${workspacePath}\n` +
        `Use image_describe to analyse this image.`;

      startTypingIndicator(ctx.from.id);
      onMessageCallback?.(user.id, telegramUserId, text);
    } catch (err) {
      console.error('Photo handling failed:', err);
      await ctx.reply('Failed to process photo.');
    }
  });

  // ─── Document handler ────────────────────────────────────────────────────────

  bot.on('message:document', async (ctx) => {
    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) return;
    const user = getUserByTelegramId(telegramUserId);
    if (!user) return;
    const gate = checkAccessGate(user);
    if (!gate.allowed) {
      await ctx.reply(gate.message);
      return;
    }

    try {
      const doc = ctx.message.document;
      const fileSize = doc.file_size ?? 0;
      const originalName = doc.file_name
        ? doc.file_name.replace(/[^a-zA-Z0-9._-]/g, '_')
        : `file-${Date.now()}`;
      const ext = path.extname(originalName).toLowerCase();
      const { category, hint, maxBytes } = classifyFile(ext);

      // Size check before downloading
      if (fileSize > 0 && fileSize > maxBytes) {
        const sizeMb = (fileSize / 1024 / 1024).toFixed(1);
        const limitMb = (maxBytes / 1024 / 1024).toFixed(0);
        await ctx.reply(
          category === 'pdf'
            ? `PDF is too large (${sizeMb} MB). Maximum is ${limitMb} MB. Please send a smaller file or paste the relevant section as text.`
            : `File is too large (${sizeMb} MB). Maximum is ${limitMb} MB.`,
        );
        return;
      }

      let tgFile;
      try {
        tgFile = await ctx.api.getFile(doc.file_id);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const limitMb = (maxBytes / 1024 / 1024).toFixed(0);
        await ctx.reply(
          msg.includes('file is too big')
            ? category === 'pdf'
              ? `PDF is too large to download. Maximum supported size is ${limitMb} MB.`
              : `File is too large to download. Maximum is ${limitMb} MB.`
            : 'Could not download file.',
        );
        return;
      }
      if (!tgFile.file_path) {
        await ctx.reply('Could not download file.');
        return;
      }

      const buffer = await downloadTelegramFile(tgFile.file_path);
      if (!buffer) {
        await ctx.reply('Could not download file.');
        return;
      }

      // Text files ≤ 20 KB: inline content, skip saving to disk
      if (category === 'text' && buffer.length <= TEXT_INLINE_LIMIT) {
        const content = buffer.toString('utf-8');
        const caption = ctx.message.caption ? `\n${ctx.message.caption}` : '';
        const sizeKb = (buffer.length / 1024).toFixed(1);
        const text =
          `[File: ${doc.file_name || originalName} (${ext}, ${sizeKb} KB)]${caption}\n\nContent:\n` +
          (content.length > 8000
            ? content.slice(0, 8000) + '\n...(truncated)'
            : content);
        startTypingIndicator(ctx.from.id);
        onMessageCallback?.(user.id, telegramUserId, text);
        return;
      }

      // Save to uploads/
      const uploadsDir = path.join(
        DATA_DIR,
        'users',
        user.id,
        'group',
        'uploads',
      );
      fs.mkdirSync(uploadsDir, { recursive: true });
      const filename = `${Date.now()}-${originalName}`;
      fs.writeFileSync(path.join(uploadsDir, filename), buffer);

      const uploadId = generateUploadId();
      const workspacePath = `/workspace/group/uploads/${filename}`;
      const entry: UploadEntry = {
        id: uploadId,
        filename,
        originalName: doc.file_name || originalName,
        workspacePath,
        category,
        sizeBytes: buffer.length,
        uploadedAt: new Date().toISOString(),
        status: 'active',
      };
      appendUploadEntry(user.id, DATA_DIR, entry);

      const caption = ctx.message.caption ? `\n${ctx.message.caption}` : '';
      const sizeMb = (buffer.length / 1024 / 1024).toFixed(1);
      const text =
        `[File — id: ${uploadId}, name: ${doc.file_name || originalName}, ${sizeMb} MB]${caption}\n` +
        `Path: ${workspacePath}` +
        (hint ? `\n${hint}` : '');

      startTypingIndicator(ctx.from.id);
      onMessageCallback?.(user.id, telegramUserId, text);
    } catch (err) {
      console.error('Document handling failed:', err);
      await ctx.reply('Failed to process file.');
    }
  });

  // ─── Video note handler ──────────────────────────────────────────────────────

  bot.on('message:video_note', async (ctx) => {
    const telegramUserId = ctx.from?.id?.toString();
    if (!telegramUserId) return;
    const user = getUserByTelegramId(telegramUserId);
    if (!user) return;
    const gate = checkAccessGate(user);
    if (!gate.allowed) {
      await ctx.reply(gate.message);
      return;
    }

    try {
      // Video notes are capped at 1 MB by Telegram — no size check needed
      const tgFile = await ctx.api.getFile(ctx.message.video_note.file_id);
      if (!tgFile.file_path) {
        await ctx.reply('Could not download video note.');
        return;
      }

      const buffer = await downloadTelegramFile(tgFile.file_path);
      if (!buffer) {
        await ctx.reply('Could not download video note.');
        return;
      }

      const uploadsDir = path.join(
        DATA_DIR,
        'users',
        user.id,
        'group',
        'uploads',
      );
      fs.mkdirSync(uploadsDir, { recursive: true });
      const filename = `videonote-${Date.now()}.mp4`;
      fs.writeFileSync(path.join(uploadsDir, filename), buffer);

      const uploadId = generateUploadId();
      const workspacePath = `/workspace/group/uploads/${filename}`;
      const entry: UploadEntry = {
        id: uploadId,
        filename,
        originalName: 'video_note.mp4',
        workspacePath,
        category: 'video',
        sizeBytes: buffer.length,
        uploadedAt: new Date().toISOString(),
        status: 'active',
      };
      appendUploadEntry(user.id, DATA_DIR, entry);

      const sizeMb = (buffer.length / 1024 / 1024).toFixed(1);
      const text =
        `[Video note — id: ${uploadId}, ${sizeMb} MB]\n` +
        `Path: ${workspacePath}\n` +
        `Use video_extract_audio then audio_transcribe, or video_extract_frame to get a frame.`;

      startTypingIndicator(ctx.from.id);
      onMessageCallback?.(user.id, telegramUserId, text);
    } catch (err) {
      console.error('Video note handling failed:', err);
      await ctx.reply('Failed to process video note.');
    }
  });

  // bot.start() runs long-polling and never resolves — fire and forget
  bot.start({
    onStart: () => console.log('Telegram bot started (@SynthAssistBot)'),
  });

  // Wait for bot.init() to verify the token is valid
  await bot.init();
  return bot;
}

/** Convert common Markdown to Telegram HTML */
function markdownToTelegramHtml(text: string): string {
  let html = text;
  // Escape HTML entities first
  html = html
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  // Code blocks: ```lang\ncode\n``` → <pre>code</pre> (before inline patterns)
  html = html.replace(/```(?:\w*)\n([\s\S]*?)```/g, '<pre>$1</pre>');
  html = html.replace(/```([\s\S]*?)```/g, '<pre>$1</pre>');
  // Inline code: `text` → <code>text</code>
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold: **text** or *text* → <b>text</b>
  html = html.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  html = html.replace(/(?<!\w)\*(.+?)\*(?!\w)/g, '<b>$1</b>');
  // Italic: _text_ → <i>text</i>
  html = html.replace(/(?<!\w)_(.+?)_(?!\w)/g, '<i>$1</i>');
  // Strikethrough: ~text~ → <s>text</s>
  html = html.replace(/(?<!\w)~(.+?)~(?!\w)/g, '<s>$1</s>');
  // Links: [text](url) → <a href="url">text</a>
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  return html;
}

/**
 * Split text into chunks that fit Telegram's 4096-char limit.
 * Tries to split at paragraph boundaries, then sentence boundaries, then hard-cuts.
 */
function splitMessage(text: string, maxLen = 4000): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) {
      chunks.push(remaining);
      break;
    }
    let splitAt = -1;
    // Try paragraph break
    const paraIdx = remaining.lastIndexOf('\n\n', maxLen);
    if (paraIdx > maxLen * 0.3) {
      splitAt = paraIdx;
    } else {
      // Try newline
      const nlIdx = remaining.lastIndexOf('\n', maxLen);
      if (nlIdx > maxLen * 0.3) {
        splitAt = nlIdx;
      } else {
        // Try sentence end
        const sentIdx = remaining.lastIndexOf('. ', maxLen);
        if (sentIdx > maxLen * 0.3) {
          splitAt = sentIdx + 1;
        } else {
          // Hard cut at space
          const spaceIdx = remaining.lastIndexOf(' ', maxLen);
          splitAt = spaceIdx > 0 ? spaceIdx : maxLen;
        }
      }
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  return chunks;
}

export async function sendTelegramMessage(
  telegramUserId: string,
  text: string,
): Promise<void> {
  const chatId = parseInt(telegramUserId);
  stopTypingIndicator(chatId);

  const chunks = splitMessage(text);
  for (const chunk of chunks) {
    const html = markdownToTelegramHtml(chunk);
    try {
      await bot.api.sendMessage(chatId, html, { parse_mode: 'HTML' });
    } catch {
      // HTML parse failed — send as plain text
      try {
        await bot.api.sendMessage(chatId, chunk);
      } catch (err) {
        console.error(`Failed to send chunk to ${telegramUserId}:`, err);
      }
    }
  }
}

export async function sendTelegramFile(
  telegramUserId: string,
  hostFilePath: string,
  fileType: string,
  caption?: string,
): Promise<void> {
  const chatId = parseInt(telegramUserId);
  stopTypingIndicator(chatId);

  if (!fs.existsSync(hostFilePath)) {
    await sendTelegramMessage(
      telegramUserId,
      caption || 'File could not be found.',
    );
    return;
  }

  const htmlCaption = caption ? markdownToTelegramHtml(caption) : undefined;
  try {
    if (fileType === 'photo') {
      await bot.api.sendPhoto(chatId, new InputFile(hostFilePath), {
        caption: htmlCaption,
        parse_mode: 'HTML',
      });
    } else {
      await bot.api.sendDocument(chatId, new InputFile(hostFilePath), {
        caption: htmlCaption,
        parse_mode: 'HTML',
      });
    }
  } catch (err) {
    console.warn('Failed to send file via Telegram:', err);
    await sendTelegramMessage(
      telegramUserId,
      caption || 'Failed to send file.',
    );
  }
}

/**
 * Send a message and return the Telegram message IDs (for later deletion).
 * Used by admin instruction approve flow.
 */
export async function sendTelegramMessageWithIds(
  telegramUserId: string,
  text: string,
): Promise<number[]> {
  const chatId = parseInt(telegramUserId);
  stopTypingIndicator(chatId);

  const chunks = splitMessage(text);
  const messageIds: number[] = [];
  for (const chunk of chunks) {
    const html = markdownToTelegramHtml(chunk);
    try {
      const msg = await bot.api.sendMessage(chatId, html, { parse_mode: 'HTML' });
      messageIds.push(msg.message_id);
    } catch {
      try {
        const msg = await bot.api.sendMessage(chatId, chunk);
        messageIds.push(msg.message_id);
      } catch (err) {
        console.error(`Failed to send chunk to ${telegramUserId}:`, err);
      }
    }
  }
  return messageIds;
}

/**
 * Delete a message from a Telegram chat.
 */
export async function deleteTelegramMessage(
  telegramUserId: string,
  messageId: number,
): Promise<boolean> {
  const chatId = parseInt(telegramUserId);
  try {
    await bot.api.deleteMessage(chatId, messageId);
    return true;
  } catch (err) {
    console.error(`Failed to delete message ${messageId} for ${telegramUserId}:`, err);
    return false;
  }
}

export function stopBot(): void {
  bot?.stop();
}

/**
 * Get the bot API reference (for streaming/reactions).
 */
export function getBotApi(): any {
  return bot?.api || null;
}
