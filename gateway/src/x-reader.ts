import crypto from 'crypto';
import {
  X_API_KEY,
  X_API_SECRET,
  X_ACCESS_TOKEN,
  X_ACCESS_TOKEN_SECRET,
  X_USER_ID,
} from './config.js';

const SEARCH_URL = 'https://api.x.com/2/tweets/search/recent';
const MENTIONS_URL = (userId: string) =>
  `https://api.x.com/2/users/${userId}/mentions`;

export interface Tweet {
  id: string;
  text: string;
  author_id: string;
  author_username?: string;
  created_at?: string;
  public_metrics?: {
    like_count: number;
    retweet_count: number;
    reply_count: number;
  };
}

function percentEncode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function buildOAuthHeader(
  method: string,
  url: string,
  queryParams: Record<string, string> = {},
): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: X_API_KEY,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_token: X_ACCESS_TOKEN,
    oauth_version: '1.0',
  };

  // For GET requests, query params are included in the signature base string
  const allParams = { ...oauthParams, ...queryParams };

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

export async function searchRecentTweets(
  query: string,
  maxResults = 10,
): Promise<Tweet[]> {
  const params: Record<string, string> = {
    query,
    max_results: String(Math.min(maxResults, 100)),
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username',
  };

  const queryString = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const authHeader = buildOAuthHeader('GET', SEARCH_URL, params);

  try {
    const res = await fetch(`${SEARCH_URL}?${queryString}`, {
      method: 'GET',
      headers: { Authorization: authHeader },
    });

    if (res.status === 429) {
      console.warn('[x-reader] Rate limited');
      return [];
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-reader] Search failed (${res.status}): ${errBody}`);
      return [];
    }

    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        text: string;
        author_id: string;
        created_at?: string;
        public_metrics?: Tweet['public_metrics'];
      }>;
      includes?: { users?: Array<{ id: string; username: string }> };
    };

    if (!data.data) return [];

    const userMap = new Map<string, string>();
    for (const u of data.includes?.users || []) {
      userMap.set(u.id, u.username);
    }

    return data.data.map((t) => ({
      id: t.id,
      text: t.text,
      author_id: t.author_id,
      author_username: userMap.get(t.author_id),
      created_at: t.created_at,
      public_metrics: t.public_metrics,
    }));
  } catch (err) {
    console.error('[x-reader] Search error:', err);
    return [];
  }
}

export async function getUserMentions(sinceId?: string): Promise<Tweet[]> {
  if (!X_USER_ID) {
    console.warn('[x-reader] X_USER_ID not configured — cannot read mentions');
    return [];
  }

  const url = MENTIONS_URL(X_USER_ID);
  const params: Record<string, string> = {
    max_results: '10',
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username',
  };
  if (sinceId) params.since_id = sinceId;

  const queryString = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const authHeader = buildOAuthHeader('GET', url, params);

  try {
    const res = await fetch(`${url}?${queryString}`, {
      method: 'GET',
      headers: { Authorization: authHeader },
    });

    if (res.status === 429) {
      console.warn('[x-reader] Mentions rate limited');
      return [];
    }

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[x-reader] Mentions failed (${res.status}): ${errBody}`);
      return [];
    }

    const data = (await res.json()) as {
      data?: Array<{
        id: string;
        text: string;
        author_id: string;
        created_at?: string;
        public_metrics?: Tweet['public_metrics'];
      }>;
      includes?: { users?: Array<{ id: string; username: string }> };
    };

    if (!data.data) return [];

    const userMap = new Map<string, string>();
    for (const u of data.includes?.users || []) {
      userMap.set(u.id, u.username);
    }

    return data.data.map((t) => ({
      id: t.id,
      text: t.text,
      author_id: t.author_id,
      author_username: userMap.get(t.author_id),
      created_at: t.created_at,
      public_metrics: t.public_metrics,
    }));
  } catch (err) {
    console.error('[x-reader] Mentions error:', err);
    return [];
  }
}
