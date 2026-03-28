/**
 * Auto-Reply Rules
 *
 * Pattern-matching rules that send automatic responses
 * without invoking the agent. Useful for FAQ, greetings, etc.
 */

import { getAutoReplyRules } from './db.js';

interface AutoReplyRule {
  id: number;
  user_id: string;
  pattern: string;
  response: string;
  enabled: number;
}

/**
 * Check if an inbound message matches any auto-reply rules.
 * Returns the response text if matched, null otherwise.
 */
export function checkAutoReply(userId: string, text: string): string | null {
  const rules = getAutoReplyRules(userId);

  for (const rule of rules) {
    if (!rule.enabled) continue;
    try {
      const regex = new RegExp(rule.pattern, 'i');
      if (regex.test(text)) {
        return rule.response;
      }
    } catch {
      // Invalid regex — skip
      console.warn(`Invalid auto-reply pattern: ${rule.pattern}`);
    }
  }

  return null;
}
