# Token Usage Estimation + User Ranking — Design Spec

**Date:** 2026-03-17
**Status:** Approved
**Author:** Sarthak + Claude

## Problem

The admin dashboard shows 0 for all token/cost metrics because the Claude Agent SDK with OAuth tokens reports `model: "<synthetic>"` and `tokens: 0`. Account managers need visibility into per-user usage and cost to understand who's using Synth most.

## Solution

Estimate tokens from the actual text content in traces (trigger_text + final_output) using a word-based formula. Show estimated values clearly labeled. Add sidebar sorting to rank users by usage/cost. Temporary measure until API migration provides real token counts.

## Estimation Approach

### Why estimation is hard with OAuth

The Claude Agent SDK with OAuth reports `tokens: 0`. The real input token count per turn includes system prompt, full conversation history, tool results (before truncation), memory files, CLAUDE.md — none of which are captured in the DB. What we store (trigger_text, final_output, tool input/output) is roughly 10-20% of what Claude actually processes.

### Two-layer estimation

**Layer 1 — Visible text tokens (what we can measure):**

Compute tokens from all text stored in the DB for each trace:
```
visible_tokens = word_count(trigger_text) × 1.3
               + word_count(final_output) × 1.3
               + word_count(tool_inputs) × 1.3     -- Claude-generated tool arguments
               + word_count(tool_outputs) × 1.3     -- Tool results fed back to Claude
```

Where `word_count(text) = (LENGTH(text) - LENGTH(REPLACE(text, ' ', '')) + 1)`

**Layer 2 — Context multiplier (accounts for hidden context):**

```
est_total_tokens = visible_tokens × CONTEXT_MULTIPLIER
```

`CONTEXT_MULTIPLIER = 5` (default). This accounts for:
- System prompt / CLAUDE.md (~2-5K tokens, sent every turn)
- Conversation history (grows with session length — multi-turn sessions can accumulate 50-100K tokens)
- Full tool result bodies before DB truncation (tool outputs are truncated to 2000 chars in spans, but Claude sees the full result which could be 10-50K chars for emails/web pages)
- Memory files and session context

The multiplier is a configurable constant. Admin can adjust it. Label clearly: "×5 context multiplier applied".

**Per trace:**
- `est_input_tokens = (visible_input_tokens) × CONTEXT_MULTIPLIER`
- `est_output_tokens = visible_output_tokens` (output tokens are NOT multiplied — Claude's output is fully captured in final_output + tool inputs)
- Where `visible_input_tokens = word_tokens(trigger_text) + word_tokens(tool_outputs)`
- Where `visible_output_tokens = word_tokens(final_output) + word_tokens(tool_inputs)`

**Per user (lifetime):**
- Sum across ALL traces for that user (no date filter — from first interaction)

**Cost estimation (Sonnet 4 pricing):**
- Input: $3 per 1M tokens
- Output: $15 per 1M tokens
- `est_cost = (est_input_tokens × 3 + est_output_tokens × 15) / 1000000`

**Today's cost (header metric):**
- Same formula but filtered to `started_at >= today_midnight_IST`

## Display Format

All estimated values are clearly labeled with both the tilde prefix AND a tooltip/subtitle explaining the methodology:

- Token counts: `~12.4K tokens (est.)` — tilde prefix + "(est.)" suffix
- Cost: `~$0.42 (est.)` — tilde prefix + "(est.)" suffix
- On hover/tooltip: "Estimated from visible text × 5 context multiplier. Actual usage may be higher or lower."
- Never display bare numbers that could be mistaken for real usage data

## Where Estimates Show

### 1. Header Metric Bar

The "Cost" metric becomes estimated:
- Label: "Cost (est.)"
- Value: `~$X.XX` — today's estimated cost across all users

### 2. User Profile KPI Strip

When a user is selected, the KPI strip shows:
- **Tokens In/Out**: `~{in} / ~{out} (est.)` — lifetime totals
- **Cost**: `~$X.XX (est.)` — lifetime total

### 3. Sidebar User Cards

Each user card shows estimated cost alongside existing message count:
- Current: `[64 msgs]`
- New: `[64 msgs] [~$0.42]`

The cost badge uses muted styling to not compete with message count.

### 4. Chat Bubbles (per trace)

Each Synth response bubble already shows token counts in the metadata. Update to show estimates:
- Current: shows "0 / 0" (broken)
- New: `~{in} / ~{out} tok` — estimated from that trace's trigger_text + final_output

## Sidebar Sort

Add a sort dropdown below the filter tabs in the sidebar header:

```
[Search users...]
[All] [Active] [Errors] [New]
[Sort: Most Recent ▾]
```

**Sort options:**
| Option | Sort Field | Direction |
|--------|-----------|-----------|
| Most Recent | `last_active` | DESC (default, current behavior) |
| Most Messages | `message_count` | DESC |
| Highest Cost (est.) | `est_cost` | DESC |
| Most Errors | `error_count` | DESC |

The dropdown is a `<select>` element, 36px height, styled to match the filter tabs area. Changing the sort option re-renders the user list immediately.

## Backend Changes

### dashboard-server.js — Enrich `/api/users` response

The `getUsers()` function currently joins `gateway.db` users with `observability.db` trace stats (message_count, error_count, last_active). Add estimated token/cost computation:

```sql
-- Visible text tokens from traces + tool calls, per user (lifetime)
SELECT t.user_id,
  -- Visible input tokens: trigger_text + tool outputs (results fed back to Claude)
  -- Then multiplied by CONTEXT_MULTIPLIER (5) in JS for hidden context
  SUM(
    CASE WHEN t.trigger_text IS NOT NULL AND LENGTH(t.trigger_text) > 0 THEN
      (LENGTH(t.trigger_text) - LENGTH(REPLACE(t.trigger_text, ' ', '')) + 1) * 1.3
    ELSE 0 END
  ) + COALESCE(tool_stats.tool_output_tokens, 0) as visible_input_tokens,
  -- Visible output tokens: final_output + tool inputs (Claude-generated arguments)
  -- NOT multiplied — Claude's output is fully captured
  SUM(
    CASE WHEN t.final_output IS NOT NULL AND LENGTH(t.final_output) > 0 THEN
      (LENGTH(t.final_output) - LENGTH(REPLACE(t.final_output, ' ', '')) + 1) * 1.3
    ELSE 0 END
  ) + COALESCE(tool_stats.tool_input_tokens, 0) as visible_output_tokens,
  COUNT(*) as trace_count,
  SUM(t.tool_call_count) as total_tool_calls
FROM traces t
LEFT JOIN (
  SELECT s.trace_id,
    SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
      (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
    ELSE 0 END) as tool_output_tokens,
    SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
      (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
    ELSE 0 END) as tool_input_tokens
  FROM spans s
  WHERE s.span_type = 'tool_call'
  GROUP BY s.trace_id
) tool_stats ON tool_stats.trace_id = t.trace_id
GROUP BY t.user_id
```

In JS, apply the multiplier:
```javascript
const CONTEXT_MULTIPLIER = 5;
const est_input = row.visible_input_tokens * CONTEXT_MULTIPLIER;
const est_output = row.visible_output_tokens;  // Not multiplied
const est_cost = (est_input * 3 + est_output * 15) / 1000000;
```

Tool inputs/outputs are truncated to 2000 chars in the DB, so the visible text is already conservative. The ×5 multiplier compensates for this plus system prompt, conversation history, memory files, and full untruncated tool results.

Each user object in the response gains:
- `est_tokens_in`: number
- `est_tokens_out`: number
- `est_cost`: number (computed from tokens × pricing)

### dashboard-server.js — Enrich `/api/stats` response

Add today's estimated cost to the stats endpoint (filtered to today's traces):
- `estCostToday`: number

### dashboard-server.js — Enrich `/api/user/:userId` response

The user profile endpoint gains estimated lifetime tokens and cost:
- `estTokensIn`: number
- `estTokensOut`: number
- `estCost`: number

## Frontend Changes

### dashboard-v2.html

1. **Header**: Update "Cost" metric to show `~$X.XX (est.)` from `stats.estCostToday`
2. **Sidebar user cards**: Add `~$X.XX` cost badge from `user.est_cost`
3. **Sidebar sort dropdown**: New `<select>` element, sort options change the order of the rendered user list
4. **User profile KPI strip**: Update tokens and cost KPIs to show estimated values with labels
5. **Chat bubbles**: Estimate tokens per-trace in `renderTraceBubbles()` from `trigger_text` and `final_output` character/word counts

## What Changes When API Migration Happens

1. Agent-runner reports real `usage.input_tokens` / `usage.output_tokens` → written to `traces.tokens_in_total` / `tokens_out_total`
2. Dashboard checks: if `tokens_in_total > 0`, use real data; else use estimation
3. Remove `~` and `(est.)` labels for traces with real data
4. Mixed display during transition: old traces show estimated, new traces show real

## Files Changed

| File | Change |
|------|--------|
| `gateway/dashboard-server.js` | Add token estimation SQL to `getUsers()`, `getStats()`, `getUserProfile()` |
| `gateway/dashboard-v2.html` | CSS for cost badges + sort dropdown; JS for rendering estimates, sort logic, per-bubble estimates |

No gateway (admin.ts, user-queue.ts, etc.) changes. No DB schema changes.
