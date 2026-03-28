/**
 * Interactive OAuth setup for Google Workspace integration.
 * Generates auth URL, user pastes the code back.
 *
 * Usage: npx tsx .claude/skills/google-workspace/scripts/setup.ts
 */
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { google } from 'googleapis';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.modify',
];

const REDIRECT_URI = 'http://localhost:3847';

function ask(prompt: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function main(): Promise<void> {
  const envFile = path.join(process.cwd(), '.env');
  let clientId = '';
  let clientSecret = '';

  if (fs.existsSync(envFile)) {
    const content = fs.readFileSync(envFile, 'utf-8');
    for (const line of content.split('\n')) {
      if (line.startsWith('GOOGLE_CLIENT_ID=')) clientId = line.split('=').slice(1).join('=').trim();
      if (line.startsWith('GOOGLE_CLIENT_SECRET=')) clientSecret = line.split('=').slice(1).join('=').trim();
    }
  }

  if (!clientId || !clientSecret) {
    console.error('Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET in .env');
    process.exit(1);
  }

  const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI);

  // Build auth URL manually to avoid any library quirks
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
  });
  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;

  console.log('\n=== Google Workspace OAuth Setup ===\n');
  console.log('Open this URL in your browser:\n');
  console.log(authUrl);
  console.log('\nAfter granting access, you\'ll be redirected to a page that may not load.');
  console.log('Copy the FULL URL from your browser\'s address bar and paste it below.\n');

  const response = await ask('Paste the redirect URL here: ');

  let code: string;
  try {
    // Extract code from the redirect URL
    const url = new URL(response);
    code = url.searchParams.get('code') || '';
  } catch {
    // Maybe they pasted just the code
    code = response;
  }

  if (!code) {
    console.error('No authorization code found. Please try again.');
    process.exit(1);
  }

  try {
    const { tokens } = await oauth2Client.getToken(code);
    const refreshToken = tokens.refresh_token;

    if (!refreshToken) {
      console.error('No refresh token received. Try revoking app access at https://myaccount.google.com/permissions and re-run.');
      process.exit(1);
    }

    let envContent = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf-8') : '';

    if (envContent.includes('GOOGLE_REFRESH_TOKEN=')) {
      envContent = envContent.replace(/GOOGLE_REFRESH_TOKEN=.*/, `GOOGLE_REFRESH_TOKEN=${refreshToken}`);
    } else {
      envContent += `\nGOOGLE_REFRESH_TOKEN=${refreshToken}\n`;
    }
    fs.writeFileSync(envFile, envContent);

    console.log('\n✓ OAuth successful! Refresh token saved to .env');
    console.log('  GOOGLE_REFRESH_TOKEN has been added/updated.\n');
  } catch (err: any) {
    console.error('OAuth token exchange failed:', err.message);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Setup failed:', err.message);
  process.exit(1);
});
