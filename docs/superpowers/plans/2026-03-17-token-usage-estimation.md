# Token Usage Estimation + User Ranking Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show estimated token usage and cost per user (lifetime + today) with a ×5 context multiplier, and add sidebar sorting to rank users by usage/cost.

**Architecture:** Backend (`dashboard-server.js`) gets a new SQL query joining traces + spans to compute visible text tokens per user, then applies a context multiplier in JS. Frontend (`dashboard-v2.html`) renders estimates with `~` and `(est.)` labels, and adds a sort dropdown to the sidebar.

**Tech Stack:** SQLite (better-sqlite3), vanilla JS

**Spec:** `docs/superpowers/specs/2026-03-17-token-usage-estimation-design.md`

---

## File Structure

| File | Change |
|------|--------|
| `gateway/dashboard-server.js` | Add token estimation query to `getUsers()`, `getStats()`, `getUserProfile()` |
| `gateway/dashboard-v2.html` | Render estimated tokens/cost in header, sidebar, profile KPIs, chat bubbles; add sort dropdown |

---

## Chunk 1: Backend — Token Estimation Queries

### Task 1: Add token estimation to `getUsers()`, `getStats()`, `getUserProfile()`

**Files:**
- Modify: `gateway/dashboard-server.js`

- [ ] **Step 1: Add token estimation query to `getUsers()` (line 73)**

After the existing `traceStats` query (line 80-87), add a second query for token estimation:

```javascript
  // Estimated token usage per user (visible text × word-based formula)
  const tokenEstimates = observabilityDb.prepare(`
    SELECT t.user_id,
      SUM(
        CASE WHEN t.trigger_text IS NOT NULL AND LENGTH(t.trigger_text) > 0 THEN
          (LENGTH(t.trigger_text) - LENGTH(REPLACE(t.trigger_text, ' ', '')) + 1) * 1.3
        ELSE 0 END
      ) as visible_input_tokens,
      SUM(
        CASE WHEN t.final_output IS NOT NULL AND LENGTH(t.final_output) > 0 THEN
          (LENGTH(t.final_output) - LENGTH(REPLACE(t.final_output, ' ', '')) + 1) * 1.3
        ELSE 0 END
      ) as visible_output_tokens
    FROM traces t
    GROUP BY t.user_id
  `).all();

  // Add tool call tokens per user
  const toolTokens = observabilityDb.prepare(`
    SELECT t.user_id,
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_output_tokens,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_input_tokens
    FROM spans s
    JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call'
    GROUP BY t.user_id
  `).all();

  const tokenMap = {};
  for (const t of tokenEstimates) {
    tokenMap[t.user_id] = { visible_in: t.visible_input_tokens || 0, visible_out: t.visible_output_tokens || 0 };
  }
  for (const t of toolTokens) {
    if (!tokenMap[t.user_id]) tokenMap[t.user_id] = { visible_in: 0, visible_out: 0 };
    tokenMap[t.user_id].visible_in += (t.tool_output_tokens || 0);   // tool outputs → input tokens
    tokenMap[t.user_id].visible_out += (t.tool_input_tokens || 0);   // tool inputs → output tokens
  }

  const CONTEXT_MULTIPLIER = 5;
```

Then update the `result` mapping (line 94-99) to include estimates:

```javascript
  const result = users.map(u => {
    const tok = tokenMap[u.id] || { visible_in: 0, visible_out: 0 };
    const est_tokens_in = Math.round(tok.visible_in * CONTEXT_MULTIPLIER);
    const est_tokens_out = Math.round(tok.visible_out);
    const est_cost = (est_tokens_in * 3 + est_tokens_out * 15) / 1000000;
    return {
      ...u,
      last_active: statsMap[u.id]?.last_active || null,
      message_count: statsMap[u.id]?.message_count || 0,
      error_count: statsMap[u.id]?.error_count || 0,
      est_tokens_in,
      est_tokens_out,
      est_cost,
    };
  });
```

- [ ] **Step 2: Add estimated cost to `getStats()` (line 112)**

Replace the `costToday` line (line 122-124) that queries the empty `usage_tracking` table:

```javascript
  // Estimated cost today (from trace text, not usage_tracking which is empty with OAuth)
  const todayTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN trigger_text IS NOT NULL AND LENGTH(trigger_text) > 0 THEN
        (LENGTH(trigger_text) - LENGTH(REPLACE(trigger_text, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_in,
      SUM(CASE WHEN final_output IS NOT NULL AND LENGTH(final_output) > 0 THEN
        (LENGTH(final_output) - LENGTH(REPLACE(final_output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_out
    FROM traces WHERE started_at >= ?
  `).get(midnight);

  const todayToolTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_out,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_in
    FROM spans s
    JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call' AND t.started_at >= ?
  `).get(midnight);

  const CONTEXT_MULTIPLIER = 5;
  const estInputToday = ((todayTokens.visible_in || 0) + (todayToolTokens.tool_out || 0)) * CONTEXT_MULTIPLIER;
  const estOutputToday = (todayTokens.visible_out || 0) + (todayToolTokens.tool_in || 0);
  const estCostToday = (estInputToday * 3 + estOutputToday * 15) / 1000000;
```

Update the return to replace `costToday`:

```javascript
  return { totalUsers, activeToday, messagesToday, estCostToday };
```

- [ ] **Step 3: Add estimated tokens to `getUserProfile()` (line 129)**

Replace the `usageStats` query (lines 152-159) that reads from empty `usage_tracking`:

```javascript
  // Estimated tokens from trace text (usage_tracking is empty with OAuth)
  const visibleTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN trigger_text IS NOT NULL AND LENGTH(trigger_text) > 0 THEN
        (LENGTH(trigger_text) - LENGTH(REPLACE(trigger_text, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_in,
      SUM(CASE WHEN final_output IS NOT NULL AND LENGTH(final_output) > 0 THEN
        (LENGTH(final_output) - LENGTH(REPLACE(final_output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as visible_out
    FROM traces WHERE user_id = ?
  `).get(userId);

  const userToolTokens = observabilityDb.prepare(`
    SELECT
      SUM(CASE WHEN s.output IS NOT NULL AND LENGTH(s.output) > 0 THEN
        (LENGTH(s.output) - LENGTH(REPLACE(s.output, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_out,
      SUM(CASE WHEN s.input IS NOT NULL AND LENGTH(s.input) > 0 THEN
        (LENGTH(s.input) - LENGTH(REPLACE(s.input, ' ', '')) + 1) * 1.3
      ELSE 0 END) as tool_in
    FROM spans s
    JOIN traces t ON s.trace_id = t.trace_id
    WHERE s.span_type = 'tool_call' AND t.user_id = ?
  `).get(userId);

  const CONTEXT_MULTIPLIER = 5;
  const estTokensIn = Math.round(((visibleTokens.visible_in || 0) + (userToolTokens.tool_out || 0)) * CONTEXT_MULTIPLIER);
  const estTokensOut = Math.round((visibleTokens.visible_out || 0) + (userToolTokens.tool_in || 0));
  const estCost = (estTokensIn * 3 + estTokensOut * 15) / 1000000;
```

Update the return (lines 161-174) to use estimated values:

```javascript
  return {
    ...user,
    channels,
    scheduledTasks,
    messageCount: traceStats.message_count,
    avgResponseMs: traceStats.avg_response_ms,
    errorCount: traceStats.error_count,
    errorRate: traceStats.message_count > 0
      ? ((traceStats.error_count / traceStats.message_count) * 100)
      : 0,
    estTokensIn: estTokensIn,
    estTokensOut: estTokensOut,
    estCost: estCost,
  };
```

- [ ] **Step 4: Commit**

```bash
git add gateway/dashboard-server.js
git commit -m "feat(dashboard-server): add token estimation from trace text + tool calls"
```

---

## Chunk 2: Frontend — Render Estimates + Sort Dropdown

### Task 2: Update frontend to show estimates and add sort

**Files:**
- Modify: `gateway/dashboard-v2.html`

- [ ] **Step 1: Update header cost metric**

Find `st-cost` rendering in `refreshStats()` (around line 1636). Change:

```javascript
// Old:
document.getElementById('st-cost').textContent = fmtCost(s.costToday);
// New:
document.getElementById('st-cost').textContent = '~' + fmtCost(s.estCostToday);
```

Also update the header metric label. Find the HTML `<span class="m-label">Cost</span>` (around line 1450) and change to:
```html
<span class="m-label">Cost (est.)</span>
```

- [ ] **Step 2: Add estimated cost badge to sidebar user cards**

In `renderUserList()`, find where user card HTML is generated. Add a cost badge after the existing badges. Find the line that builds `badgesHtml` and add:

```javascript
if (u.est_cost > 0) {
  badgesHtml += `<span class="pill pill-cost" title="Estimated from visible text ×5 context multiplier">~${fmtCost(u.est_cost)}</span>`;
}
```

Add CSS for the cost badge:
```css
.pill-cost { background: var(--bg-elevated); color: var(--text-secondary); }
```

- [ ] **Step 3: Add sort dropdown to sidebar**

Find the `sidebar-header` section in the HTML (after the filter-tabs div). Add:

```html
<div class="sort-bar">
  <select id="sort-select" class="sort-select">
    <option value="recent">Most Recent</option>
    <option value="messages">Most Messages</option>
    <option value="cost">Highest Cost (est.)</option>
    <option value="errors">Most Errors</option>
  </select>
</div>
```

Add CSS:
```css
.sort-bar {
  padding: 0 14px 8px;
}
.sort-select {
  width: 100%;
  height: 36px;
  background: var(--bg-surface);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: 12px;
  padding: 0 12px;
  outline: none;
  cursor: pointer;
  -webkit-appearance: none;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='%236b6e7d'%3E%3Cpath d='M6 8L1 3h10z'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
}
.sort-select:focus {
  border-color: var(--blue);
}
```

Add JS: declare a `sortMode` state variable (near other state vars), add event listener, and update `renderUserList()` to sort:

```javascript
let sortMode = 'recent';

document.getElementById('sort-select').addEventListener('change', (e) => {
  sortMode = e.target.value;
  renderUserList();
});
```

In `renderUserList()`, after `filterUsers(users)`, add sorting:

```javascript
// Sort filtered list
filtered.sort((a, b) => {
  if (sortMode === 'recent') {
    if (!a.last_active && !b.last_active) return 0;
    if (!a.last_active) return 1;
    if (!b.last_active) return -1;
    return b.last_active.localeCompare(a.last_active);
  }
  if (sortMode === 'messages') return (b.message_count || 0) - (a.message_count || 0);
  if (sortMode === 'cost') return (b.est_cost || 0) - (a.est_cost || 0);
  if (sortMode === 'errors') return (b.error_count || 0) - (a.error_count || 0);
  return 0;
});
```

Remove the old hardcoded sort in `getUsers()` backend (the `result.sort(...)` block at lines 101-107 in dashboard-server.js) since sorting is now done client-side.

- [ ] **Step 4: Update profile KPI strip with estimates**

In `renderPanel()`, find where tokens and cost KPIs are rendered (around line 1838-1839). Replace:

```javascript
// Old:
<div class="kpi"><span class="kpi-val">${fmtTokens(p.totalTokensIn)} / ${fmtTokens(p.totalTokensOut)}</span><span class="kpi-label">Tokens In/Out</span></div>
<div class="kpi"><span class="kpi-val">${fmtCost(p.totalCost)}</span><span class="kpi-label">Total Cost</span></div>
// New:
<div class="kpi" title="Estimated from visible text ×5 context multiplier"><span class="kpi-val">~${fmtTokens(p.estTokensIn)} / ~${fmtTokens(p.estTokensOut)}</span><span class="kpi-label">Tokens (est.)</span></div>
<div class="kpi" title="Estimated from visible text ×5 context multiplier"><span class="kpi-val">~${fmtCost(p.estCost)}</span><span class="kpi-label">Cost (est.)</span></div>
```

- [ ] **Step 5: Update per-bubble token display**

In `renderTraceBubbles()`, find where tokens are shown in error detail boxes (around line 2019). The current display shows `tokens_in_total` / `tokens_out_total` which are 0. Add inline estimation:

```javascript
// Estimate tokens for this trace from its text content
const bubbleEstIn = c.trigger_text ? Math.round(((c.trigger_text.split(/\s+/).length) * 1.3) * 5) : 0;
const bubbleEstOut = c.final_output ? Math.round((c.final_output.split(/\s+/).length) * 1.3) : 0;
```

Then use in the display:
```javascript
<span class="ed-val">~${fmtTokens(bubbleEstIn)} in / ~${fmtTokens(bubbleEstOut)} out (est.)</span>
```

- [ ] **Step 6: Verify JS syntax**

Run: `node -e "const fs=require('fs'); const html=fs.readFileSync('gateway/dashboard-v2.html','utf8'); const m=html.match(/<script>([\s\S]*)<\/script>/); try{new Function(m[1]);console.log('JS OK')}catch(e){console.log('JS ERROR:',e.message)}"`
Expected: `JS OK`

- [ ] **Step 7: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(dashboard): show estimated tokens/cost with labels, add sidebar sort"
```

---

## Chunk 3: Deploy + Verify

### Task 3: Deploy and verify

- [ ] **Step 1: Push**

```bash
git push origin main
```

- [ ] **Step 2: Deploy via SSM**

```bash
aws ssm send-command \
  --instance-ids "i-060de0f51e4e2f937" \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["export HOME=/root && git config --global --add safe.directory /home/ec2-user/nanoclaw && cd /home/ec2-user/nanoclaw && git reset --hard origin/main && git pull origin main && systemctl restart nanoclaw-dashboard && sleep 2 && systemctl is-active nanoclaw-dashboard && echo DEPLOYED"]' \
  --region us-east-1
```

- [ ] **Step 3: Verify**

1. Header shows "Cost (est.)" with a non-zero `~$X.XX` value
2. Click a user with messages → profile KPIs show `~{tokens} (est.)` and `~$X.XX (est.)`
3. Sidebar user cards show `~$X.XX` cost badges for active users
4. Sort dropdown works: "Highest Cost (est.)" reorders the user list
5. Error detail boxes in chat bubbles show `~N in / ~N out (est.)`
6. Hover over any estimate shows tooltip: "Estimated from visible text ×5 context multiplier"
