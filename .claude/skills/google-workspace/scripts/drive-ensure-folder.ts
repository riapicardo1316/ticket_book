/**
 * Ensure a folder path exists on Google Drive.
 * Input (stdin JSON): { folderPath }
 * Output (stdout JSON): { success, message, data: { folderId } }
 */
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  folderPath: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  let folderId = 'root';
  const parts = input.folderPath.split('/').filter(Boolean);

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

  writeResult({
    success: true,
    message: `Folder ensured: ${input.folderPath}`,
    data: { folderId },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive folder creation failed: ${err.message}` });
});
