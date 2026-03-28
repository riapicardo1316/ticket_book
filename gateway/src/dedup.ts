/**
 * Message Deduplication
 *
 * Debounce identical messages from the same user within a short window.
 * Prevents double-sends from Telegram retries or user double-taps.
 */

const DEDUP_WINDOW_MS = 2000; // 2 seconds

interface RecentMessage {
  text: string;
  timestamp: number;
}

const recent = new Map<string, RecentMessage>();

/**
 * Returns true if this message is a duplicate (should be dropped).
 */
export function isDuplicate(userId: string, text: string): boolean {
  const now = Date.now();
  const key = userId;
  const prev = recent.get(key);

  if (prev && prev.text === text && now - prev.timestamp < DEDUP_WINDOW_MS) {
    return true;
  }

  recent.set(key, { text, timestamp: now });
  return false;
}

// Periodically clean stale entries (every 30s)
setInterval(() => {
  const cutoff = Date.now() - DEDUP_WINDOW_MS * 2;
  for (const [key, entry] of recent) {
    if (entry.timestamp < cutoff) recent.delete(key);
  }
}, 30_000);
