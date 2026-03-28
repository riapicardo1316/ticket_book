/**
 * Credit Gate — Per-user spending limits
 *
 * Reads cumulative cost from usage_tracking (via cost-tracker / db.ts)
 * and blocks messages when a user exceeds their configured daily or monthly budget.
 *
 * Limits (USD) read from env:
 *   CREDIT_GATE_DAILY_LIMIT   — default: 5.00
 *   CREDIT_GATE_MONTHLY_LIMIT — default: 50.00
 *
 * Enable with: ENABLE_CREDIT_GATE=true
 */

import { getUsageSummary } from './cost-tracker.js';

const DAILY_LIMIT = parseFloat(process.env.CREDIT_GATE_DAILY_LIMIT ?? '5.00');
const MONTHLY_LIMIT = parseFloat(process.env.CREDIT_GATE_MONTHLY_LIMIT ?? '50.00');

export interface CreditCheckResult {
  allowed: boolean;
  message?: string;
}

export function checkCredit(userId: string): CreditCheckResult {
  try {
    const usage = getUsageSummary(userId);

    if (usage.month.cost_usd >= MONTHLY_LIMIT) {
      const spent = usage.month.cost_usd.toFixed(2);
      return {
        allowed: false,
        message: `Monthly budget ($${MONTHLY_LIMIT.toFixed(2)}) reached ($${spent} used). Contact admin to increase limit.`,
      };
    }

    if (usage.today.cost_usd >= DAILY_LIMIT) {
      const spent = usage.today.cost_usd.toFixed(2);
      return {
        allowed: false,
        message: `Daily budget ($${DAILY_LIMIT.toFixed(2)}) reached ($${spent} used). Try again tomorrow.`,
      };
    }

    return { allowed: true };
  } catch {
    // Never block on error — cost tracking is best-effort
    return { allowed: true };
  }
}
