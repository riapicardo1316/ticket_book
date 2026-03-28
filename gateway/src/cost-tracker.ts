/**
 * Cost/Usage Tracking
 *
 * Records token usage per user per session and calculates costs.
 * Prices are fetched from the LiteLLM model pricing JSON at startup
 * and refreshed every 24 hours. Falls back to hardcoded values on
 * fetch failure.
 *
 * Data stored in SQLite via db.ts.
 */

import { trackUsage, getUserUsage } from './db.js';

const LITELLM_PRICES_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Fallback prices (USD per 1M tokens) used when fetch fails
const FALLBACK_COSTS: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-5-20250929': { input: 3.0, output: 15.0 },
  'claude-opus-4-6': { input: 15.0, output: 75.0 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gemini-2.5-pro': { input: 1.25, output: 5.0 },
  // Bedrock models
  'zai.glm-5': { input: 0.14, output: 0.14 },
  'zai.glm-4.7': { input: 0.07, output: 0.07 },
  'zai.glm-4.7-flash': { input: 0.014, output: 0.014 },
  'amazon.nova-lite-v1:0': { input: 0.06, output: 0.24 },
  'amazon.nova-pro-v1:0': { input: 0.8, output: 3.2 },
  'amazon.nova-micro-v1:0': { input: 0.035, output: 0.14 },
  'meta.llama3-70b-instruct-v1:0': { input: 0.99, output: 0.99 },
  'mistral.mistral-large-2402-v1:0': { input: 4.0, output: 12.0 },
  // Groq models (free tier — $0 but track for awareness)
  'llama-3.3-70b-versatile': { input: 0.0, output: 0.0 },
  'llama3-8b-8192': { input: 0.0, output: 0.0 },
  'deepseek-r1-distill-llama-70b': { input: 0.0, output: 0.0 },
  'qwen-qwq-32b': { input: 0.0, output: 0.0 },
  'mixtral-8x7b-32768': { input: 0.0, output: 0.0 },
};

// Live price cache populated by initPriceCache()
let priceCache: Record<string, { input: number; output: number }> = {
  ...FALLBACK_COSTS,
};

/**
 * Fetch the LiteLLM pricing JSON and populate priceCache.
 * The JSON maps model IDs to objects with `input_cost_per_token` and
 * `output_cost_per_token` (in USD per token, not per 1M).
 */
async function fetchPrices(): Promise<void> {
  try {
    const res = await fetch(LITELLM_PRICES_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as Record<
      string,
      { input_cost_per_token?: number; output_cost_per_token?: number }
    >;

    const updated: Record<string, { input: number; output: number }> = {
      ...FALLBACK_COSTS, // always keep fallbacks
    };
    for (const [modelId, info] of Object.entries(raw)) {
      if (info.input_cost_per_token != null && info.output_cost_per_token != null) {
        updated[modelId] = {
          input: info.input_cost_per_token * 1_000_000,
          output: info.output_cost_per_token * 1_000_000,
        };
      }
    }
    priceCache = updated;
    console.log(`[cost-tracker] Loaded ${Object.keys(updated).length} model prices from LiteLLM`);
  } catch (err) {
    console.warn('[cost-tracker] Failed to fetch LiteLLM prices, using fallbacks:', err);
  }
}

/**
 * Initialise the price cache and schedule periodic refreshes.
 * Call once at gateway startup.
 */
export async function initPriceCache(): Promise<void> {
  await fetchPrices();
  setInterval(() => {
    fetchPrices().catch(() => {/* already logged inside */});
  }, REFRESH_INTERVAL_MS);
}

/**
 * Record token usage for a user session.
 */
export function recordUsage(
  userId: string,
  sessionId: string | undefined,
  tokensIn: number,
  tokensOut: number,
  model: string,
): void {
  const costs = priceCache[model] ?? { input: 3.0, output: 15.0 };
  const costUsd =
    (tokensIn * costs.input + tokensOut * costs.output) / 1_000_000;

  trackUsage(userId, sessionId || null, tokensIn, tokensOut, model, costUsd);
}

/**
 * Get aggregated usage summary for a user.
 */
export function getUsageSummary(userId: string): {
  today: { tokens_in: number; tokens_out: number; cost_usd: number };
  week: { tokens_in: number; tokens_out: number; cost_usd: number };
  month: { tokens_in: number; tokens_out: number; cost_usd: number };
  all_time: { tokens_in: number; tokens_out: number; cost_usd: number };
} {
  return getUserUsage(userId);
}
