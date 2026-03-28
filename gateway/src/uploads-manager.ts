/**
 * Uploads Manager
 *
 * Manifest-based tracking of user file uploads with configurable TTL cleanup.
 * Manifest lives at: data/users/{userId}/group/uploads/index.jsonl
 *
 * Each entry tracks id, filename, category, size, upload time, status, and
 * an optional agent-written summary that survives file expiry.
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

export interface UploadEntry {
  id: string;
  filename: string;
  originalName: string;
  workspacePath: string;
  category: 'image' | 'pdf' | 'audio' | 'video' | 'text' | 'other';
  sizeBytes: number;
  uploadedAt: string;
  status: 'active' | 'expired';
  expiredAt?: string;
  summary?: string;
}

export function generateUploadId(): string {
  return `upl_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function getManifestPath(userId: string, dataDir: string): string {
  return path.join(dataDir, 'users', userId, 'group', 'uploads', 'index.jsonl');
}

/** Append a new entry to the user's upload manifest. */
export function appendUploadEntry(
  userId: string,
  dataDir: string,
  entry: UploadEntry,
): void {
  const manifestPath = getManifestPath(userId, dataDir);
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.appendFileSync(manifestPath, JSON.stringify(entry) + '\n', 'utf-8');
}

/** Update the summary field for a specific upload entry. */
export function updateUploadSummary(
  userId: string,
  dataDir: string,
  uploadId: string,
  summary: string,
): void {
  const manifestPath = getManifestPath(userId, dataDir);
  if (!fs.existsSync(manifestPath)) return;

  const lines = fs
    .readFileSync(manifestPath, 'utf-8')
    .trim()
    .split('\n')
    .filter(Boolean);
  const updated = lines.map((line) => {
    try {
      const entry = JSON.parse(line) as UploadEntry;
      if (entry.id === uploadId) return JSON.stringify({ ...entry, summary });
      return line;
    } catch {
      return line;
    }
  });
  fs.writeFileSync(manifestPath, updated.join('\n') + '\n', 'utf-8');
}

/** Read all entries from the user's upload manifest. */
export function readUploadManifest(
  userId: string,
  dataDir: string,
): UploadEntry[] {
  const manifestPath = getManifestPath(userId, dataDir);
  if (!fs.existsSync(manifestPath)) return [];
  return fs
    .readFileSync(manifestPath, 'utf-8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as UploadEntry;
      } catch {
        return null;
      }
    })
    .filter((e): e is UploadEntry => e !== null);
}

/** Delete files older than ttlDays and mark their manifest entries as expired. */
export function cleanUserUploads(
  userId: string,
  dataDir: string,
  ttlDays: number,
): void {
  const manifestPath = getManifestPath(userId, dataDir);
  if (!fs.existsSync(manifestPath)) return;

  const uploadsDir = path.join(
    dataDir,
    'users',
    userId,
    'group',
    'uploads',
  );
  const cutoff = new Date(Date.now() - ttlDays * 24 * 60 * 60 * 1000);

  const lines = fs
    .readFileSync(manifestPath, 'utf-8')
    .trim()
    .split('\n')
    .filter(Boolean);
  let changed = false;

  const updated = lines.map((line) => {
    try {
      const entry = JSON.parse(line) as UploadEntry;
      if (
        entry.status === 'active' &&
        new Date(entry.uploadedAt) < cutoff
      ) {
        const filePath = path.join(uploadsDir, entry.filename);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
          console.log(
            `Uploads cleanup: deleted ${entry.filename} for user ${userId.slice(0, 8)}`,
          );
        }
        changed = true;
        return JSON.stringify({
          ...entry,
          status: 'expired',
          expiredAt: new Date().toISOString(),
        });
      }
      return line;
    } catch {
      return line;
    }
  });

  if (changed) {
    fs.writeFileSync(manifestPath, updated.join('\n') + '\n', 'utf-8');
  }
}

/**
 * Run TTL cleanup across all users.
 * Call on gateway startup and once every 24 hours.
 */
export function runUploadsCleanup(dataDir: string, ttlDays = 7): void {
  const usersDir = path.join(dataDir, 'users');
  if (!fs.existsSync(usersDir)) return;
  try {
    const userIds = fs.readdirSync(usersDir);
    for (const userId of userIds) {
      try {
        cleanUserUploads(userId, dataDir, ttlDays);
      } catch (err) {
        console.warn(
          `Uploads cleanup failed for ${userId.slice(0, 8)}:`,
          err,
        );
      }
    }
  } catch (err) {
    console.warn('Uploads cleanup scan failed:', err);
  }
}
