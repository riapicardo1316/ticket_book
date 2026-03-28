/**
 * Google Workspace task handler for the gateway.
 * Processes gw_*, discovery_scan_*, discovery_signal, and behavioral_signal
 * IPC tasks from containers using user-specific OAuth tokens from the database.
 */
import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } from './config.js';
import { getUserById } from './db.js';
import { DATA_DIR } from './containers.js';

interface TaskResult {
  success: boolean;
  message: string;
  data?: unknown;
}

function getAuthClient(userId: string) {
  const user = getUserById(userId);
  if (!user?.google_refresh_token) {
    throw new Error('No Google refresh token for user');
  }
  const oauth2 = new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
  oauth2.setCredentials({
    refresh_token: user.google_refresh_token,
    access_token: user.google_access_token || undefined,
  });
  return oauth2;
}

// ─── Sheets Helpers ───

function columnLetterToIndex(col: string): number {
  let index = 0;
  for (let i = 0; i < col.length; i++) {
    index = index * 26 + (col.charCodeAt(i) - 64);
  }
  return index - 1; // 0-based
}

interface GridRange {
  sheetId: number;
  startRowIndex: number;
  endRowIndex: number;
  startColumnIndex: number;
  endColumnIndex: number;
}

async function parseA1Range(
  userId: string,
  spreadsheetId: string,
  range: string,
): Promise<GridRange> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });

  let tabName = 'Sheet1';
  let cellRange = range;
  if (range.includes('!')) {
    const parts = range.split('!');
    tabName = parts[0].replace(/^'+|'+$/g, '');
    cellRange = parts[1];
  }

  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(sheetId,title))',
  });
  const tab = (meta.data.sheets || []).find(
    (s) => s.properties?.title === tabName,
  );
  if (!tab?.properties?.sheetId && tab?.properties?.sheetId !== 0) {
    throw new Error(`Tab "${tabName}" not found`);
  }

  const match = cellRange.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!match) {
    throw new Error(
      `Invalid range format: "${cellRange}". Use bounded ranges like "A1:D10" (full-column ranges like "A:A" are not supported for formatting).`,
    );
  }

  const startCol = columnLetterToIndex(match[1]);
  const startRow = parseInt(match[2], 10) - 1;
  const endCol = match[3] ? columnLetterToIndex(match[3]) + 1 : startCol + 1;
  const endRow = match[4] ? parseInt(match[4], 10) : startRow + 1;

  return {
    sheetId: tab.properties.sheetId,
    startRowIndex: startRow,
    endRowIndex: endRow,
    startColumnIndex: startCol,
    endColumnIndex: endCol,
  };
}

// ─── Sheets ───

async function sheetsReadRange(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;
  const range = data.range as string;

  if (!spreadsheetId || !range) {
    return { success: false, message: 'Missing spreadsheetId or range' };
  }

  const res = await sheets.spreadsheets.values.get({ spreadsheetId, range });
  return {
    success: true,
    message: `Read ${res.data.values?.length || 0} rows`,
    data: { values: res.data.values || [] },
  };
}

async function sheetsGetMetadata(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;

  if (!spreadsheetId) {
    return { success: false, message: 'Missing spreadsheetId' };
  }

  const res = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'spreadsheetUrl,sheets(properties),namedRanges',
  });

  const tabs = (res.data.sheets || []).map((s) => ({
    sheetId: s.properties?.sheetId,
    title: s.properties?.title,
    rowCount: s.properties?.gridProperties?.rowCount,
    columnCount: s.properties?.gridProperties?.columnCount,
    frozenRowCount: s.properties?.gridProperties?.frozenRowCount || 0,
    frozenColumnCount: s.properties?.gridProperties?.frozenColumnCount || 0,
  }));

  return {
    success: true,
    message: `Spreadsheet has ${tabs.length} tabs`,
    data: {
      spreadsheetUrl: res.data.spreadsheetUrl,
      tabs,
      namedRanges: res.data.namedRanges || [],
    },
  };
}

async function sheetsWriteRange(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;
  const range = data.range as string;
  const values = data.values as unknown[][];

  if (!spreadsheetId || !range || !values) {
    return {
      success: false,
      message: 'Missing spreadsheetId, range, or values',
    };
  }

  const res = await sheets.spreadsheets.values.update({
    spreadsheetId,
    range,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values },
  });

  return {
    success: true,
    message: `Updated ${res.data.updatedCells} cells`,
    data: {
      updatedCells: res.data.updatedCells,
      updatedRange: res.data.updatedRange,
    },
  };
}

async function sheetsAppendRows(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;
  const tabName = data.tabName as string;
  const values = data.values as unknown[][];

  if (!spreadsheetId || !tabName || !values) {
    return {
      success: false,
      message: 'Missing spreadsheetId, tabName, or values',
    };
  }

  const range = `'${tabName}'!A:A`;
  const res = await sheets.spreadsheets.values.append({
    spreadsheetId,
    range,
    valueInputOption: 'USER_ENTERED',
    requestBody: { values },
  });

  return {
    success: true,
    message: `Appended ${values.length} rows`,
    data: {
      updatedRange: res.data.updates?.updatedRange,
      updatedRows: res.data.updates?.updatedRows,
    },
  };
}

async function sheetsCreate(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const title = data.title as string;
  const tabNames = (data.tabNames as string[]) || ['Sheet1'];

  if (!title) {
    return { success: false, message: 'Missing title' };
  }

  const res = await sheets.spreadsheets.create({
    requestBody: {
      properties: { title },
      sheets: tabNames.map((name) => ({ properties: { title: name } })),
    },
  });

  return {
    success: true,
    message: `Created spreadsheet "${title}"`,
    data: {
      spreadsheetId: res.data.spreadsheetId,
      spreadsheetUrl: res.data.spreadsheetUrl,
    },
  };
}

async function sheetsAddTab(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;
  const tabName = data.tabName as string;

  if (!spreadsheetId || !tabName) {
    return { success: false, message: 'Missing spreadsheetId or tabName' };
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{ addSheet: { properties: { title: tabName } } }],
    },
  });

  return { success: true, message: `Added tab "${tabName}"` };
}

async function sheetsDeleteTab(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });
  const spreadsheetId = data.spreadsheetId as string;
  const tabName = data.tabName as string;

  if (!spreadsheetId || !tabName) {
    return { success: false, message: 'Missing spreadsheetId or tabName' };
  }

  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets(properties(sheetId,title))',
  });
  const tab = (meta.data.sheets || []).find(
    (s) => s.properties?.title === tabName,
  );
  if (!tab?.properties?.sheetId && tab?.properties?.sheetId !== 0) {
    return { success: false, message: `Tab "${tabName}" not found` };
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{ deleteSheet: { sheetId: tab.properties.sheetId } }],
    },
  });

  return { success: true, message: `Deleted tab "${tabName}"` };
}

function hexToRgb(hex: string): { red: number; green: number; blue: number } {
  const h = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) {
    throw new Error(`Invalid hex color: ${hex}. Use format "#RRGGBB".`);
  }
  return {
    red: parseInt(h.substring(0, 2), 16) / 255,
    green: parseInt(h.substring(2, 4), 16) / 255,
    blue: parseInt(h.substring(4, 6), 16) / 255,
  };
}

async function sheetsFormatRange(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const spreadsheetId = data.spreadsheetId as string;
  const range = data.range as string;
  const format = data.format as Record<string, unknown>;

  if (!spreadsheetId || !range || !format) {
    return {
      success: false,
      message: 'Missing spreadsheetId, range, or format',
    };
  }

  const gridRange = await parseA1Range(userId, spreadsheetId, range);

  const cellFormat: Record<string, unknown> = {};
  const fields: string[] = [];

  if (
    format.bold !== undefined ||
    format.italic !== undefined ||
    format.font_size !== undefined ||
    format.text_color
  ) {
    const textFormat: Record<string, unknown> = {};
    if (format.bold !== undefined) {
      textFormat.bold = format.bold;
      fields.push('userEnteredFormat.textFormat.bold');
    }
    if (format.italic !== undefined) {
      textFormat.italic = format.italic;
      fields.push('userEnteredFormat.textFormat.italic');
    }
    if (format.font_size !== undefined) {
      textFormat.fontSize = format.font_size;
      fields.push('userEnteredFormat.textFormat.fontSize');
    }
    if (format.text_color) {
      textFormat.foregroundColorStyle = {
        rgbColor: hexToRgb(format.text_color as string),
      };
      fields.push('userEnteredFormat.textFormat.foregroundColorStyle');
    }
    cellFormat.textFormat = textFormat;
  }

  if (format.bg_color) {
    cellFormat.backgroundColorStyle = {
      rgbColor: hexToRgb(format.bg_color as string),
    };
    fields.push('userEnteredFormat.backgroundColorStyle');
  }

  if (format.number_format) {
    cellFormat.numberFormat = {
      type: 'NUMBER',
      pattern: format.number_format as string,
    };
    fields.push('userEnteredFormat.numberFormat');
  }

  if (format.horizontal_alignment) {
    cellFormat.horizontalAlignment = (
      format.horizontal_alignment as string
    ).toUpperCase();
    fields.push('userEnteredFormat.horizontalAlignment');
  }

  if (fields.length === 0) {
    return { success: false, message: 'No format fields specified' };
  }

  const auth = getAuthClient(userId);
  const sheets = google.sheets({ version: 'v4', auth });

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          repeatCell: {
            range: gridRange,
            cell: { userEnteredFormat: cellFormat },
            fields: fields.join(','),
          },
        },
      ],
    },
  });

  return { success: true, message: `Formatted range ${range}` };
}

async function withSheetsErrorHandling(
  fn: () => Promise<TaskResult>,
): Promise<TaskResult> {
  try {
    return await fn();
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (
      message.includes('insufficientPermissions') ||
      message.includes('403')
    ) {
      return {
        success: false,
        message:
          'Google Sheets write access required. Please re-authenticate at getsynth.io to grant permission.',
      };
    }
    throw err;
  }
}

// ─── Gmail ───

async function gmailList(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });
  const query = (data.query as string) || '';
  const maxResults = (data.maxResults as number) || 20;

  const res = await gmail.users.messages.list({
    userId: 'me',
    q: query,
    maxResults,
  });

  if (!res.data.messages?.length) {
    return {
      success: true,
      message: 'No messages found',
      data: { messages: [] },
    };
  }

  // Fetch headers for each message
  const messages = await Promise.all(
    res.data.messages.slice(0, maxResults).map(async (msg) => {
      const full = await gmail.users.messages.get({
        userId: 'me',
        id: msg.id!,
        format: 'metadata',
        metadataHeaders: ['From', 'To', 'Subject', 'Date'],
      });
      const headers: Record<string, string> = {};
      for (const h of full.data.payload?.headers || []) {
        headers[h.name!.toLowerCase()] = h.value!;
      }
      return {
        id: msg.id,
        threadId: msg.threadId,
        snippet: full.data.snippet,
        from: headers.from,
        to: headers.to,
        subject: headers.subject,
        date: headers.date,
        labelIds: full.data.labelIds,
      };
    }),
  );

  return {
    success: true,
    message: `Found ${messages.length} messages`,
    data: { messages },
  };
}

async function gmailSearch(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  return gmailList(userId, data); // Same implementation, search is via query param
}

async function gmailSendReply(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });

  const to = data.to as string;
  const subject = data.subject as string;
  const body = data.body as string;
  const threadId = data.threadId as string;

  const raw = Buffer.from(
    `To: ${to}\r\nSubject: Re: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`,
  ).toString('base64url');

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw, threadId },
  });

  return {
    success: true,
    message: 'Reply sent',
    data: { messageId: res.data.id },
  };
}

type AttachmentPart = {
  filename?: string | null;
  mimeType?: string | null;
  body?: { attachmentId?: string | null; size?: number | null } | null;
  parts?: AttachmentPart[];
};
type BodyPart = {
  mimeType?: string | null;
  body?: { data?: string | null } | null;
  parts?: BodyPart[];
};

function extractAttachments(
  payload: AttachmentPart | null | undefined,
): Array<{ id: string; filename: string; mimeType: string; size: number }> {
  const attachments: Array<{
    id: string;
    filename: string;
    mimeType: string;
    size: number;
  }> = [];
  if (!payload) return attachments;

  function walk(parts: AttachmentPart[] | undefined) {
    for (const part of parts || []) {
      if (part.filename && part.body?.attachmentId) {
        attachments.push({
          id: part.body.attachmentId,
          filename: part.filename,
          mimeType: part.mimeType || 'application/octet-stream',
          size: part.body.size || 0,
        });
      }
      if (part.parts) {
        walk(part.parts);
      }
    }
  }

  // Check top-level body
  if (payload.filename && payload.body?.attachmentId) {
    attachments.push({
      id: payload.body.attachmentId,
      filename: payload.filename,
      mimeType: payload.mimeType || 'application/octet-stream',
      size: payload.body.size || 0,
    });
  }
  walk(payload.parts);
  return attachments;
}

function extractBodyText(payload: BodyPart | null | undefined): string {
  if (!payload) return '';

  // Direct body (no parts)
  if (!payload.parts?.length && payload.body?.data) {
    return Buffer.from(payload.body.data, 'base64url').toString('utf-8');
  }

  // Walk parts looking for text/plain first, then text/html
  let plain = '';
  let html = '';

  function walk(parts: BodyPart[] | undefined) {
    for (const part of parts || []) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        plain += Buffer.from(part.body.data, 'base64url').toString('utf-8');
      } else if (part.mimeType === 'text/html' && part.body?.data) {
        html += Buffer.from(part.body.data, 'base64url').toString('utf-8');
      }
      if (part.parts) {
        walk(part.parts);
      }
    }
  }

  walk(payload.parts);
  return plain || html || '';
}

async function gmailGetThread(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });
  const threadId = data.threadId as string;

  const res = await gmail.users.threads.get({
    userId: 'me',
    id: threadId,
    format: 'full',
  });

  const messages = (res.data.messages || []).map((msg) => {
    const headers: Record<string, string> = {};
    for (const h of msg.payload?.headers || []) {
      headers[h.name!.toLowerCase()] = h.value!;
    }
    const attachments = extractAttachments(msg.payload as AttachmentPart);
    return {
      id: msg.id,
      snippet: msg.snippet,
      from: headers.from,
      to: headers.to,
      subject: headers.subject,
      date: headers.date,
      attachments: attachments.length > 0 ? attachments : undefined,
    };
  });

  return {
    success: true,
    message: `Thread has ${messages.length} messages`,
    data: { messages },
  };
}

async function gmailGetMessage(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });
  const messageId = data.messageId as string;

  if (!messageId) {
    return { success: false, message: 'Missing messageId' };
  }

  const res = await gmail.users.messages.get({
    userId: 'me',
    id: messageId,
    format: 'full',
  });

  const headers: Record<string, string> = {};
  for (const h of res.data.payload?.headers || []) {
    headers[h.name!.toLowerCase()] = h.value!;
  }

  const body = extractBodyText(res.data.payload as BodyPart);
  const attachments = extractAttachments(res.data.payload as AttachmentPart);

  return {
    success: true,
    message: 'Message retrieved',
    data: {
      id: res.data.id,
      threadId: res.data.threadId,
      from: headers.from,
      to: headers.to,
      subject: headers.subject,
      date: headers.date,
      body: body.slice(0, 50000), // Cap body size
      attachments,
    },
  };
}

async function gmailDownloadAttachment(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });
  const messageId = data.messageId as string;
  const attachmentId = data.attachmentId as string;
  const rawFilename = data.filename as string;

  if (!messageId || !attachmentId || !rawFilename) {
    return {
      success: false,
      message: 'Missing messageId, attachmentId, or filename',
    };
  }

  // Sanitize filename to prevent path traversal
  const filename = path.basename(rawFilename).replace(/[^\w.\-() ]/g, '_');
  if (!filename) {
    return { success: false, message: 'Invalid filename' };
  }

  const res = await gmail.users.messages.attachments.get({
    userId: 'me',
    messageId,
    id: attachmentId,
  });

  if (!res.data.data) {
    return { success: false, message: 'Attachment data is empty' };
  }

  const fileData = Buffer.from(res.data.data, 'base64url');

  // Write to user's group/downloads directory (maps to /workspace/group/downloads/ in container)
  const downloadsDir = path.join(
    DATA_DIR,
    'users',
    userId,
    'group',
    'downloads',
  );
  fs.mkdirSync(downloadsDir, { recursive: true });

  // Deduplicate filename if it already exists
  let finalFilename = filename;
  let counter = 1;
  while (fs.existsSync(path.join(downloadsDir, finalFilename))) {
    const ext = path.extname(filename);
    const base = path.basename(filename, ext);
    finalFilename = `${base}_${counter}${ext}`;
    counter++;
  }

  fs.writeFileSync(path.join(downloadsDir, finalFilename), fileData);

  const containerPath = `/workspace/group/downloads/${finalFilename}`;
  return {
    success: true,
    message: `Attachment saved (${fileData.length} bytes)`,
    data: { filePath: containerPath, size: fileData.length },
  };
}

// ─── Calendar ───

async function calendarCheck(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  try {
    const auth = getAuthClient(userId);
    const calendar = google.calendar({ version: 'v3', auth });

    const res = await calendar.events.list({
      calendarId: 'primary',
      timeMin: data.startDate as string,
      timeMax: data.endDate as string,
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 50,
    });

    const events = (res.data.items || []).map((e) => ({
      id: e.id,
      summary: e.summary,
      start: e.start?.dateTime || e.start?.date,
      end: e.end?.dateTime || e.end?.date,
      attendees: e.attendees?.map((a) => a.email),
      location: e.location,
      description: e.description?.slice(0, 200),
    }));

    return {
      success: true,
      message: `Found ${events.length} events`,
      data: { events },
    };
  } catch (err: unknown) {
    const gaxiosErr = err as { code?: number; errors?: unknown[]; response?: { status?: number; data?: unknown } };
    console.error(`Calendar check failed for user ${userId.slice(0, 8)}:`, {
      message: err instanceof Error ? err.message : String(err),
      code: gaxiosErr.code,
      status: gaxiosErr.response?.status,
      errors: gaxiosErr.errors,
      responseData: gaxiosErr.response?.data,
    });
    return {
      success: false,
      message: `Calendar access failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function calendarCreate(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  try {
    const auth = getAuthClient(userId);
    const calendar = google.calendar({ version: 'v3', auth });

    const res = await calendar.events.insert({
      calendarId: 'primary',
      requestBody: {
        summary: data.title as string,
        start: { dateTime: data.start as string },
        end: { dateTime: data.end as string },
        attendees: ((data.attendees as string[]) || []).map((e) => ({
          email: e,
        })),
        description: data.description as string,
      },
    });

    return {
      success: true,
      message: 'Event created',
      data: { eventId: res.data.id },
    };
  } catch (err: unknown) {
    const gaxiosErr = err as { code?: number; errors?: unknown[]; response?: { status?: number; data?: unknown } };
    console.error(`Calendar create failed for user ${userId.slice(0, 8)}:`, {
      message: err instanceof Error ? err.message : String(err),
      code: gaxiosErr.code,
      status: gaxiosErr.response?.status,
      errors: gaxiosErr.errors,
    });
    return {
      success: false,
      message: `Calendar create failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ─── Drive ───

async function driveList(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const drive = google.drive({ version: 'v3', auth });
  const query = (data.query as string) || 'trashed = false';

  const res = await drive.files.list({
    q: query,
    pageSize: (data.maxResults as number) || 20,
    fields: 'files(id, name, mimeType, modifiedTime, webViewLink)',
  });

  return {
    success: true,
    message: `Found ${res.data.files?.length || 0} files`,
    data: { files: res.data.files },
  };
}

async function driveEnsureFolder(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const drive = google.drive({ version: 'v3', auth });
  const folderPath = (data.folderPath || data.path) as string;

  if (!folderPath) {
    return { success: false, message: 'Missing folderPath' };
  }

  const parts = folderPath.split('/').filter(Boolean);
  let parentId = 'root';

  for (const name of parts) {
    const res = await drive.files.list({
      q: `name='${name.replace(/'/g, "\\'")}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'files(id, name)',
      pageSize: 1,
    });

    if (res.data.files?.length) {
      parentId = res.data.files[0].id!;
    } else {
      const created = await drive.files.create({
        requestBody: {
          name,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
        },
        fields: 'id',
      });
      parentId = created.data.id!;
    }
  }

  return {
    success: true,
    message: `Folder ready: ${folderPath}`,
    data: { folderId: parentId },
  };
}

async function driveUpload(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const drive = google.drive({ version: 'v3', auth });
  const filePath = (data.filePath || data.file_path) as string;
  const drivePath = (data.driveFolderPath || data.drive_path) as string;
  const filenameOverride = (data.fileName || data.filename) as
    | string
    | undefined;

  if (!filePath) {
    return { success: false, message: 'Missing filePath' };
  }

  // Resolve actual host path from container path
  const hostPath = filePath.startsWith('/workspace/group/')
    ? path.join(
        DATA_DIR,
        'users',
        userId,
        'group',
        filePath.replace('/workspace/group/', ''),
      )
    : filePath.startsWith('/workspace/global/')
      ? path.join(
          DATA_DIR,
          '..',
          'groups',
          'global',
          filePath.replace('/workspace/global/', ''),
        )
      : filePath;

  if (!fs.existsSync(hostPath)) {
    return { success: false, message: `File not found: ${filePath}` };
  }

  const filename = filenameOverride || path.basename(hostPath);

  // If drivePath specified, ensure parent folder exists
  let parentId: string | undefined;
  if (drivePath) {
    const folderResult = await driveEnsureFolder(userId, { path: drivePath });
    if (!folderResult.success) {
      return folderResult;
    }
    parentId = (folderResult.data as { folderId: string }).folderId;
  }

  const res = await drive.files.create({
    requestBody: {
      name: filename,
      parents: parentId ? [parentId] : undefined,
    },
    media: {
      body: fs.createReadStream(hostPath),
    },
    fields: 'id, name, webViewLink',
  });

  return {
    success: true,
    message: `Uploaded ${filename}`,
    data: {
      fileId: res.data.id,
      name: res.data.name,
      webViewLink: res.data.webViewLink,
    },
  };
}

async function driveDownload(
  userId: string,
  data: Record<string, unknown>,
): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const drive = google.drive({ version: 'v3', auth });
  const fileId = (data.fileId || data.file_id) as string;
  const destPath = (data.destPath || data.dest_path) as string;
  const filename = data.filename as string;

  if (!fileId) {
    return { success: false, message: 'Missing fileId' };
  }

  // Get file metadata for name if not provided
  let saveName = filename || (destPath ? path.basename(destPath) : undefined);
  if (!saveName) {
    const meta = await drive.files.get({ fileId, fields: 'name' });
    saveName = meta.data.name || 'download';
  }

  const downloadsDir = path.join(
    DATA_DIR,
    'users',
    userId,
    'group',
    'downloads',
  );
  fs.mkdirSync(downloadsDir, { recursive: true });

  const savePath = path.join(downloadsDir, path.basename(saveName));
  const dest = fs.createWriteStream(savePath);

  const res = await drive.files.get(
    { fileId, alt: 'media' },
    { responseType: 'stream' },
  );
  await new Promise<void>((resolve, reject) => {
    (res.data as NodeJS.ReadableStream).pipe(dest);
    dest.on('finish', resolve);
    dest.on('error', reject);
  });

  const containerPath = `/workspace/group/downloads/${path.basename(saveName)}`;
  return {
    success: true,
    message: `Downloaded to ${containerPath}`,
    data: { filePath: containerPath },
  };
}

// ─── Discovery Scans ───

async function scanGmail(userId: string): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const gmail = google.gmail({ version: 'v1', auth });

  // Get last 200 received messages for contact analysis
  const received = await gmail.users.messages.list({
    userId: 'me',
    q: 'in:inbox',
    maxResults: 200,
  });

  const contactMap = new Map<
    string,
    { email: string; name: string; count: number }
  >();
  const subjectPrefixes = new Map<string, number>();

  for (const msg of (received.data.messages || []).slice(0, 100)) {
    try {
      const full = await gmail.users.messages.get({
        userId: 'me',
        id: msg.id!,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject'],
      });
      const headers: Record<string, string> = {};
      for (const h of full.data.payload?.headers || []) {
        headers[h.name!.toLowerCase()] = h.value!;
      }
      if (headers.from) {
        const match = headers.from.match(
          /(?:"?([^"<]*)"?\s*)?<?([^>]+@[^>]+)>?/,
        );
        if (match) {
          const email = match[2].toLowerCase();
          const name = (match[1] || '').trim();
          const existing = contactMap.get(email);
          if (existing) {
            existing.count++;
          } else {
            contactMap.set(email, { email, name, count: 1 });
          }
        }
      }
      if (headers.subject) {
        const prefix = headers.subject
          .replace(/^(Re|Fwd|Fw):\s*/gi, '')
          .split(/\s+/)
          .slice(0, 3)
          .join(' ');
        subjectPrefixes.set(prefix, (subjectPrefixes.get(prefix) || 0) + 1);
      }
    } catch {
      /* skip individual message errors */
    }
  }

  const topContacts = [...contactMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);

  const recurringSubjects = [...subjectPrefixes.entries()]
    .filter(([, count]) => count >= 3)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([pattern, count]) => ({ pattern, count }));

  return {
    success: true,
    message: `Scanned inbox: ${topContacts.length} contacts, ${recurringSubjects.length} patterns`,
    data: { topContacts, recurringSubjects },
  };
}

async function scanCalendar(userId: string): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const calendar = google.calendar({ version: 'v3', auth });

  const now = new Date();
  const future = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin: now.toISOString(),
    timeMax: future.toISOString(),
    singleEvents: true,
    orderBy: 'startTime',
    maxResults: 50,
  });

  const events = (res.data.items || []).map((e) => ({
    summary: e.summary,
    start: e.start?.dateTime || e.start?.date,
    end: e.end?.dateTime || e.end?.date,
    attendees: e.attendees?.map((a) => ({
      email: a.email,
      name: a.displayName,
    })),
    recurrence: e.recurrence,
    recurringEventId: e.recurringEventId,
  }));

  return {
    success: true,
    message: `Found ${events.length} upcoming events`,
    data: { events },
  };
}

async function scanSheets(userId: string): Promise<TaskResult> {
  const auth = getAuthClient(userId);
  const drive = google.drive({ version: 'v3', auth });

  const res = await drive.files.list({
    q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
    pageSize: 20,
    fields: 'files(id, name, modifiedTime)',
    orderBy: 'modifiedTime desc',
  });

  const sheets = (res.data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    modifiedTime: f.modifiedTime,
  }));

  return {
    success: true,
    message: `Found ${sheets.length} spreadsheets`,
    data: { sheets },
  };
}

// ─── Signal Storage ───

function storeSignal(
  userId: string,
  signalType: string,
  data: Record<string, unknown>,
): TaskResult {
  const signalsDir = path.join(DATA_DIR, 'users', userId, 'signals');
  fs.mkdirSync(signalsDir, { recursive: true });
  const filename = `${Date.now()}-${signalType}.json`;
  fs.writeFileSync(
    path.join(signalsDir, filename),
    JSON.stringify(data, null, 2),
  );
  return { success: true, message: `Signal stored: ${signalType}` };
}

// ─── Dispatcher ───

export async function handleTask(
  userId: string,
  data: Record<string, unknown>,
): Promise<{
  handled: boolean;
  result?: TaskResult;
  requestId?: string;
  resultDir?: string;
}> {
  const type = data.type as string;
  const requestId = data.requestId as string;

  try {
    let result: TaskResult;
    let resultDir = 'gw_results';

    switch (type) {
      case 'gw_gmail_list':
        result = await gmailList(userId, data);
        break;
      case 'gw_gmail_search':
        result = await gmailSearch(userId, data);
        break;
      case 'gw_gmail_send_reply':
        result = await gmailSendReply(userId, data);
        break;
      case 'gw_gmail_get_thread':
        result = await gmailGetThread(userId, data);
        break;
      case 'gw_gmail_get_message':
        result = await gmailGetMessage(userId, data);
        break;
      case 'gw_gmail_download_attachment':
        result = await gmailDownloadAttachment(userId, data);
        break;
      case 'gw_calendar_check':
        result = await calendarCheck(userId, data);
        break;
      case 'gw_calendar_create':
        result = await calendarCreate(userId, data);
        break;
      case 'gw_drive_list':
        result = await driveList(userId, data);
        break;
      case 'gw_drive_upload':
        result = await driveUpload(userId, data);
        break;
      case 'gw_drive_download':
        result = await driveDownload(userId, data);
        break;
      case 'gw_drive_ensure_folder':
        result = await driveEnsureFolder(userId, data);
        break;
      case 'discovery_scan_gmail':
        result = await scanGmail(userId);
        resultDir = 'discovery_results';
        break;
      case 'discovery_scan_calendar':
        result = await scanCalendar(userId);
        resultDir = 'discovery_results';
        break;
      case 'discovery_scan_sheets':
        result = await scanSheets(userId);
        resultDir = 'discovery_results';
        break;
      case 'gw_sheets_read_range':
        result = await withSheetsErrorHandling(() =>
          sheetsReadRange(userId, data),
        );
        break;
      case 'gw_sheets_get_metadata':
        result = await withSheetsErrorHandling(() =>
          sheetsGetMetadata(userId, data),
        );
        break;
      case 'gw_sheets_write_range':
        result = await withSheetsErrorHandling(() =>
          sheetsWriteRange(userId, data),
        );
        break;
      case 'gw_sheets_append_rows':
        result = await withSheetsErrorHandling(() =>
          sheetsAppendRows(userId, data),
        );
        break;
      case 'gw_sheets_create':
        result = await withSheetsErrorHandling(() =>
          sheetsCreate(userId, data),
        );
        break;
      case 'gw_sheets_add_tab':
        result = await withSheetsErrorHandling(() =>
          sheetsAddTab(userId, data),
        );
        break;
      case 'gw_sheets_delete_tab':
        result = await withSheetsErrorHandling(() =>
          sheetsDeleteTab(userId, data),
        );
        break;
      case 'gw_sheets_format_range':
        result = await withSheetsErrorHandling(() =>
          sheetsFormatRange(userId, data),
        );
        break;
      case 'discovery_signal':
      case 'behavioral_signal':
        result = storeSignal(userId, type, data);
        break;
      default:
        if (type?.startsWith('gw_') || type?.startsWith('discovery_scan_')) {
          result = { success: false, message: `Unknown task type: ${type}` };
        } else {
          return { handled: false };
        }
    }

    return { handled: true, result, requestId, resultDir };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      handled: true,
      result: { success: false, message },
      requestId,
      resultDir: type?.startsWith('discovery_scan_')
        ? 'discovery_results'
        : 'gw_results',
    };
  }
}
