/**
 * Scan Google Calendar: recurring events, attendees, schedule density.
 * Read-only — no modifications.
 *
 * Input (stdin JSON): {} (empty object)
 * Output (stdout JSON): { success, message, data: ScanCalendarResult }
 */
import { getCalendarClient, readInput, writeResult } from '../lib/auth.js';

interface EventInfo {
  title: string;
  recurrence?: string;
  attendees: string[];
  dayOfWeek?: string;
  timeOfDay?: string;
}

interface ScanCalendarResult {
  events: EventInfo[];
  scannedAt: string;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function formatTimeOfDay(dateStr: string): string {
  const d = new Date(dateStr);
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const period = hours >= 12 ? 'PM' : 'AM';
  const h = hours % 12 || 12;
  return `${h}:${String(minutes).padStart(2, '0')} ${period}`;
}

function getDayOfWeek(dateStr: string): string {
  const d = new Date(dateStr);
  return DAY_NAMES[d.getDay()];
}

/**
 * Summarize an RRULE into a human-readable string.
 * e.g. "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR" -> "WEEKLY on MO,WE,FR"
 */
function summarizeRecurrence(rules: string[]): string {
  for (const rule of rules) {
    if (rule.startsWith('RRULE:')) {
      const parts = rule.slice(6).split(';');
      const freq = parts.find((p) => p.startsWith('FREQ='))?.split('=')[1] || '';
      const byDay = parts.find((p) => p.startsWith('BYDAY='))?.split('=')[1] || '';
      if (byDay) return `${freq} on ${byDay}`;
      return freq;
    }
  }
  return rules[0] || '';
}

async function main() {
  readInput<Record<string, never>>();

  const calendar = getCalendarClient();

  const now = new Date();
  const thirtyDaysFromNow = new Date();
  thirtyDaysFromNow.setDate(thirtyDaysFromNow.getDate() + 30);

  const results: EventInfo[] = [];
  let pageToken: string | undefined;

  do {
    const res = await calendar.events.list({
      calendarId: 'primary',
      timeMin: now.toISOString(),
      timeMax: thirtyDaysFromNow.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 250,
      pageToken,
    });

    for (const event of res.data.items || []) {
      if (results.length >= 50) break;

      const title = event.summary || '(no title)';
      const attendees = (event.attendees || [])
        .filter((a) => a.email && !a.self)
        .map((a) => a.email!);

      const startStr = event.start?.dateTime || event.start?.date || '';

      const info: EventInfo = {
        title,
        attendees,
      };

      // Recurrence: when singleEvents=true, recurringEventId indicates it's part of a series
      if (event.recurringEventId) {
        // Fetch the parent event to get the recurrence rule
        try {
          const parent = await calendar.events.get({
            calendarId: 'primary',
            eventId: event.recurringEventId,
          });
          if (parent.data.recurrence) {
            info.recurrence = summarizeRecurrence(parent.data.recurrence);
          } else {
            info.recurrence = 'recurring';
          }
        } catch {
          info.recurrence = 'recurring';
        }
      }

      if (event.start?.dateTime) {
        info.dayOfWeek = getDayOfWeek(event.start.dateTime);
        info.timeOfDay = formatTimeOfDay(event.start.dateTime);
      } else if (event.start?.date) {
        info.dayOfWeek = getDayOfWeek(event.start.date);
        info.timeOfDay = 'all-day';
      }

      results.push(info);
    }

    pageToken = res.data.nextPageToken || undefined;
    if (results.length >= 50) break;
  } while (pageToken);

  const recurringCount = results.filter((e) => e.recurrence).length;

  const data: ScanCalendarResult = {
    events: results,
    scannedAt: new Date().toISOString(),
  };

  writeResult({
    success: true,
    message: `Found ${results.length} events (${recurringCount} recurring) in next 30 days`,
    data,
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Calendar scan failed: ${err.message}` });
});
