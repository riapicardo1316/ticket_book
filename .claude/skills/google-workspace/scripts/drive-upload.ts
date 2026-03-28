/**
 * Upload a file to Google Drive.
 * Input (stdin JSON): { filePath, driveFolderPath, fileName? }
 * Output (stdout JSON): { success, message, data: { fileId, webViewLink } }
 */
import fs from 'fs';
import path from 'path';
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  filePath: string;
  driveFolderPath: string;
  fileName?: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  if (!fs.existsSync(input.filePath)) {
    writeResult({ success: false, message: `File not found: ${input.filePath}` });
    return;
  }

  let folderId = 'root';
  const parts = input.driveFolderPath.split('/').filter(Boolean);

  for (const part of parts) {
    const query = `name='${part}' and '${folderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const res = await drive.files.list({ q: query, fields: 'files(id, name)' });

    if (res.data.files && res.data.files.length > 0) {
      folderId = res.data.files[0].id!;
    } else {
      const folder = await drive.files.create({
        requestBody: {
          name: part,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [folderId],
        },
        fields: 'id',
      });
      folderId = folder.data.id!;
    }
  }

  const fileName = input.fileName || path.basename(input.filePath);

  const existingQuery = `name='${fileName}' and '${folderId}' in parents and trashed=false`;
  const existing = await drive.files.list({ q: existingQuery, fields: 'files(id)' });

  let fileId: string;
  let webViewLink: string | undefined;

  if (existing.data.files && existing.data.files.length > 0) {
    fileId = existing.data.files[0].id!;
    const updated = await drive.files.update({
      fileId,
      media: { body: fs.createReadStream(input.filePath) },
      fields: 'id, webViewLink',
    });
    webViewLink = updated.data.webViewLink || undefined;
  } else {
    const created = await drive.files.create({
      requestBody: { name: fileName, parents: [folderId] },
      media: { body: fs.createReadStream(input.filePath) },
      fields: 'id, webViewLink',
    });
    fileId = created.data.id!;
    webViewLink = created.data.webViewLink || undefined;
  }

  writeResult({
    success: true,
    message: `Uploaded ${fileName} to Drive`,
    data: { fileId, webViewLink },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive upload failed: ${err.message}` });
});
