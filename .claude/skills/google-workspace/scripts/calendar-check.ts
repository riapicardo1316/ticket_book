/**
 * Check calendar availability.
 * Input (stdin JSON): { startDate, endDate }
 * Output (stdout JSON): { success, message, data: { busySlots[], freeSlots[] } }
 */
import { getCalendarClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  startDate: string;
  endDate: string;
}

interface TimeSlot {
  start: string;
  end: string;
}

async function main() {
  const input = readInput<Input>();
  const calendar = getCalendarClient();

  const timeMin = new Date(input.startDate).toISOString();
  const timeMax = new Date(input.endDate).toISOString();

  const res = await calendar.events.list({
    calendarId: 'primary',
    timeMin,
    timeMax,
    singleEvents: true,
    orderBy: 'startTime',
  });

  const events = res.data.items || [];
  const busySlots: TimeSlot[] = events
    .filter((e) => e.start?.dateTime && e.end?.dateTime)
    .map((e) => ({
      start: e.start!.dateTime!,
      end: e.end!.dateTime!,
    }));

  const freeSlots: TimeSlot[] = [];
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);

  for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    const dayStart = new Date(d);
    dayStart.setHours(9, 0, 0, 0);
    const dayEnd = new Date(d);
    dayEnd.setHours(18, 0, 0, 0);

    if (dayStart.getDay() === 0 || dayStart.getDay() === 6) continue;

    let cursor = dayStart.getTime();
    const dayBusy = busySlots.filter((b) => {
      const bs = new Date(b.start).getTime();
      const be = new Date(b.end).getTime();
      return bs < dayEnd.getTime() && be > dayStart.getTime();
    });

    for (const busy of dayBusy) {
      const bs = Math.max(new Date(busy.start).getTime(), dayStart.getTime());
      if (cursor < bs) {
        freeSlots.push({
          start: new Date(cursor).toISOString(),
          end: new Date(bs).toISOString(),
        });
      }
      cursor = Math.max(cursor, new Date(busy.end).getTime());
    }

    if (cursor < dayEnd.getTime()) {
      freeSlots.push({
        start: new Date(cursor).toISOString(),
        end: dayEnd.toISOString(),
      });
    }
  }

  writeResult({
    success: true,
    message: `Found ${busySlots.length} busy slots and ${freeSlots.length} free slots`,
    data: { busySlots, freeSlots },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Calendar check failed: ${err.message}` });
});
