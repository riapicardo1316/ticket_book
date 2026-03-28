/**
 * Scan Gmail metadata: top senders/recipients, recurring subject patterns.
 * Metadata only — NO email body content.
 *
 * Input (stdin JSON): {} (empty object)
 * Output (stdout JSON): { success, message, data: ScanGmailResult }
 */
import { getGmailClient, readInput, writeResult } from '../lib/auth.js';

interface ContactInfo {
  email: string;
  name?: string;
  sentCount: number;
  receivedCount: number;
}

interface SubjectPattern {
  subjectPattern: string;
  frequency: string;
  sampleSubjects: string[];
  recipients: string[];
}

interface ScanGmailResult {
  contacts: ContactInfo[];
  patterns: SubjectPattern[];
  scannedAt: string;
}

function parseEmailAddress(raw: string): { email: string; name?: string } {
  // Handle "Name <email>" or just "email"
  const match = raw.match(/^(.+?)\s*<(.+?)>$/);
  if (match) {
    return { name: match[1].trim().replace(/^"|"$/g, ''), email: match[2].trim().toLowerCase() };
  }
  return { email: raw.trim().toLowerCase() };
}

function getHeader(headers: Array<{ name?: string; value?: string }>, name: string): string {
  const h = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase());
  return h?.value || '';
}

/** Extract a pattern key from a subject line: first 3 words, lowercased */
function subjectPatternKey(subject: string): string {
  // Strip Re:/Fwd: prefixes
  const cleaned = subject.replace(/^(re|fwd|fw):\s*/gi, '').trim();
  const words = cleaned.split(/\s+/).slice(0, 3);
  return words.join(' ').toLowerCase();
}

async function listMessageIds(
  gmail: ReturnType<typeof getGmailClient>,
  query: string,
  maxResults: number,
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;

  while (ids.length < maxResults) {
    const res = await gmail.users.messages.list({
      userId: 'me',
      q: query,
      maxResults: Math.min(100, maxResults - ids.length),
      pageToken,
    });

    for (const msg of res.data.messages || []) {
      if (msg.id) ids.push(msg.id);
    }

    pageToken = res.data.nextPageToken || undefined;
    if (!pageToken) break;
  }

  return ids;
}

async function main() {
  readInput<Record<string, never>>();

  const gmail = getGmailClient();

  // Date 30 days ago
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const dateStr = `${thirtyDaysAgo.getFullYear()}/${String(thirtyDaysAgo.getMonth() + 1).padStart(2, '0')}/${String(thirtyDaysAgo.getDate()).padStart(2, '0')}`;

  // Track contacts: email -> { name, sentCount, receivedCount }
  const contactMap = new Map<string, { name?: string; sentCount: number; receivedCount: number }>();

  // Track subjects for pattern detection
  const subjectEntries: Array<{ subject: string; recipients: string[] }> = [];

  // --- Received messages ---
  const receivedIds = await listMessageIds(gmail, `after:${dateStr} -in:sent`, 500);

  // Fetch metadata in batches
  for (const id of receivedIds) {
    try {
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'To'],
      });

      const headers = msg.data.payload?.headers || [];
      const fromRaw = getHeader(headers, 'From');
      const subject = getHeader(headers, 'Subject');

      if (fromRaw) {
        const { email, name } = parseEmailAddress(fromRaw);
        const existing = contactMap.get(email);
        if (existing) {
          existing.receivedCount++;
          if (name && !existing.name) existing.name = name;
        } else {
          contactMap.set(email, { name, sentCount: 0, receivedCount: 1 });
        }
      }

      if (subject) {
        subjectEntries.push({ subject, recipients: [] });
      }
    } catch {
      // Skip messages we can't access
    }
  }

  // --- Sent messages ---
  const sentIds = await listMessageIds(gmail, `in:sent after:${dateStr}`, 500);

  for (const id of sentIds) {
    try {
      const msg = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'To'],
      });

      const headers = msg.data.payload?.headers || [];
      const toRaw = getHeader(headers, 'To');
      const subject = getHeader(headers, 'Subject');

      const recipientEmails: string[] = [];

      if (toRaw) {
        // To can have multiple comma-separated addresses
        const parts = toRaw.split(',');
        for (const part of parts) {
          const { email, name } = parseEmailAddress(part.trim());
          recipientEmails.push(email);
          const existing = contactMap.get(email);
          if (existing) {
            existing.sentCount++;
            if (name && !existing.name) existing.name = name;
          } else {
            contactMap.set(email, { name, sentCount: 1, receivedCount: 0 });
          }
        }
      }

      if (subject) {
        subjectEntries.push({ subject, recipients: recipientEmails });
      }
    } catch {
      // Skip messages we can't access
    }
  }

  // --- Build contacts list (top 20 by total volume) ---
  const contacts: ContactInfo[] = Array.from(contactMap.entries())
    .map(([email, info]) => ({
      email,
      name: info.name,
      sentCount: info.sentCount,
      receivedCount: info.receivedCount,
    }))
    .sort((a, b) => (b.sentCount + b.receivedCount) - (a.sentCount + a.receivedCount))
    .slice(0, 20);

  // --- Detect recurring subject patterns ---
  // Group by first 3 words of subject
  const patternGroups = new Map<string, { subjects: Set<string>; recipients: Set<string>; count: number }>();

  for (const entry of subjectEntries) {
    const key = subjectPatternKey(entry.subject);
    if (!key) continue;

    const group = patternGroups.get(key);
    if (group) {
      group.count++;
      group.subjects.add(entry.subject);
      for (const r of entry.recipients) group.recipients.add(r);
    } else {
      patternGroups.set(key, {
        subjects: new Set([entry.subject]),
        recipients: new Set(entry.recipients),
        count: 1,
      });
    }
  }

  // Filter to patterns with 3+ messages, sort by frequency, take top 10
  const patterns: SubjectPattern[] = Array.from(patternGroups.entries())
    .filter(([, g]) => g.count >= 3)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([key, g]) => ({
      subjectPattern: key,
      frequency: `${g.count} messages in 30 days`,
      sampleSubjects: Array.from(g.subjects).slice(0, 3),
      recipients: Array.from(g.recipients).slice(0, 5),
    }));

  const data: ScanGmailResult = {
    contacts,
    patterns,
    scannedAt: new Date().toISOString(),
  };

  writeResult({
    success: true,
    message: `Scanned ${receivedIds.length} received and ${sentIds.length} sent messages`,
    data,
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Gmail scan failed: ${err.message}` });
});
