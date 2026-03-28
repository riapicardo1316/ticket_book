/**
 * Download a file from Google Drive.
 * Input (stdin JSON): { fileId, destPath }
 * Output (stdout JSON): { success, message, data: { localPath } }
 */
import fs from 'fs';
import path from 'path';
import { getDriveClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  fileId: string;
  destPath: string;
}

async function main() {
  const input = readInput<Input>();
  const drive = getDriveClient();

  fs.mkdirSync(path.dirname(input.destPath), { recursive: true });

  const res = await drive.files.get(
    { fileId: input.fileId, alt: 'media' },
    { responseType: 'stream' },
  );

  const dest = fs.createWriteStream(input.destPath);
  await new Promise<void>((resolve, reject) => {
    (res.data as NodeJS.ReadableStream).pipe(dest);
    dest.on('finish', resolve);
    dest.on('error', reject);
  });

  writeResult({
    success: true,
    message: `Downloaded to ${input.destPath}`,
    data: { localPath: input.destPath },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Drive download failed: ${err.message}` });
});
