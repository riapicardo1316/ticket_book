/**
 * Send a reply to a Gmail thread.
 * Input (stdin JSON): { threadId, to, subject, body }
 * Output (stdout JSON): { success, message, data: { messageId } }
 */
import { getGmailClient, readInput, writeResult } from '../lib/auth.js';

interface Input {
  threadId: string;
  to: string;
  subject: string;
  body: string;
}

function createRawEmail(to: string, subject: string, body: string, threadId: string): string {
  const lines = [
    `To: ${to}`,
    `Subject: Re: ${subject}`,
    `In-Reply-To: ${threadId}`,
    `References: ${threadId}`,
    'Content-Type: text/plain; charset=UTF-8',
    '',
    body,
  ];
  return Buffer.from(lines.join('\r\n')).toString('base64url');
}

async function main() {
  const input = readInput<Input>();
  const gmail = getGmailClient();

  const raw = createRawEmail(input.to, input.subject, input.body, input.threadId);

  const res = await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw, threadId: input.threadId },
  });

  writeResult({
    success: true,
    message: `Reply sent to ${input.to}`,
    data: { messageId: res.data.id },
  });
}

main().catch((err) => {
  writeResult({ success: false, message: `Gmail send failed: ${err.message}` });
});
