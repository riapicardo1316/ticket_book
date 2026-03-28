import crypto from 'crypto';
import {
  X_API_KEY,
  X_API_SECRET,
  X_ACCESS_TOKEN,
  X_ACCESS_TOKEN_SECRET,
} from './config.js';

const TWEETS_URL = 'https://api.x.com/2/tweets';

function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function buildOAuthHeader(method: string, url: string): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: X_API_KEY,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: X_ACCESS_TOKEN,
    oauth_version: '1.0',
  };

  const allParams = { ...oauthParams };

  const paramString = Object.keys(allParams)
    .sort()
    .map((k) => `${percentEncode(k)}=${percentEncode(allParams[k])}`)
    .join('&');

  const baseString = `${method}&${percentEncode(url)}&${percentEncode(paramString)}`;
  const signingKey = `${percentEncode(X_API_SECRET)}&${percentEncode(X_ACCESS_TOKEN_SECRET)}`;

  oauthParams.oauth_signature = crypto
    .createHmac('sha1', signingKey)
    .update(baseString)
    .digest('base64');

  const header = Object.keys(oauthParams)
    .sort()
    .map((k) => `${percentEncode(k)}="${percentEncode(oauthParams[k])}"`)
    .join(', ');

  return `OAuth ${header}`;
}

export async function postTweet(
  text: string,
  options?: { replyToTweetId?: string; quoteTweetId?: string },
): Promise<string | null> {
  const bodyObj: Record<string, unknown> = { text };

  if (options?.replyToTweetId) {
    bodyObj.reply = { in_reply_to_tweet_id: options.replyToTweetId };
  }
  if (options?.quoteTweetId) {
    bodyObj.quote_tweet_id = options.quoteTweetId;
  }

  const body = JSON.stringify(bodyObj);
  const authHeader = buildOAuthHeader('POST', TWEETS_URL);

  try {
    const res = await fetch(TWEETS_URL, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
      },
      body,
    });

    if (res.status === 429) {
      console.warn('[x-bot] Rate limited by X API');
      return null;
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-bot] Post failed (${res.status}): ${errBody}`);
      return null;
    }

    const data = (await res.json()) as { data?: { id?: string } };
    const tweetId = data?.data?.id;
    if (tweetId) {
      const typeLabel = options?.replyToTweetId
        ? 'reply'
        : options?.quoteTweetId
          ? 'quote'
          : 'tweet';
      console.log(
        `[x-bot] Posted ${typeLabel} ${tweetId}: ${text.slice(0, 50)}...`,
      );
    }
    return tweetId || null;
  } catch (err) {
    console.error('[x-bot] Post error:', err);
    return null;
  }
}

export function verifyXCredentials(): boolean {
  if (
    !X_API_KEY ||
    !X_API_SECRET ||
    !X_ACCESS_TOKEN ||
    !X_ACCESS_TOKEN_SECRET
  ) {
    console.warn(
      '[x-bot] X API credentials not configured — X posting disabled',
    );
    return false;
  }

  // Free tier doesn't support GET /2/users/me, so we just check that
  // all 4 credential strings are present. Actual auth errors will surface
  // on the first post attempt.
  console.log('[x-bot] X API credentials configured');
  return true;
}
