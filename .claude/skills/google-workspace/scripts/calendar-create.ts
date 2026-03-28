/**
 * Create a calendar event.
 * Input (stdin JSON): { title, start, end, attendees?, description? }
 * Output (stdout JSON): { success, message, data: { eventId, eventLink } }
 */
import { getCalendarClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  title: string;
  start: string;
  end: string;
  attendees?: string[];
  description?: string;
}

async function main() {
  const input = readInput<Input>();
  const calendar = getCalendarClient();

  const event = await calendar.events.insert({
    calendarId: 'primary',
    requestBody: {
      summary: input.title,
      description: input.description,
      start: { dateTime: new Date(input.start).toISOString() },
      end: { dateTime: new Date(input.end).toISOString() },
      attendees: input.attendees?.map((email) => ({ email })),
    },
  });

  writeResult({
    success: true,
    message: `Event created: ${input.title}`,
    data: {
      eventId: event.data.id,
      eventLink: event.data.htmlLink,
    },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Calendar event creation failed: ${err.message}` });
});
