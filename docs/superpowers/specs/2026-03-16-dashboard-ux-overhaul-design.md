# Dashboard UX Overhaul — Design Spec

**Date:** 2026-03-16
**Status:** Approved
**Author:** Sarthak + Claude

## Problem

The admin dashboard's right panel (composer, executing state, review, scheduled tasks) has multiple UX issues that make it hard for account managers to use effectively on a laptop.

## Scope

Targeted refresh of the right panel only (chat log + composer + profile card). Header and sidebar remain unchanged. Uses frontend-design skill for the composer/executing/review area.

## Design Constraints — Laptop Scale

Target viewport: 1440x900 to 1512x982 (13-15" MacBook). Reference: Claude.ai and Claude Code web for readable, well-scaled UI.

**Typography:**
- Body text: 14px, line-height 1.6
- Monospace/data: 12px minimum, line-height 1.6 (mono renders smaller than sans)
- Labels: 11px minimum, weight 500. Never 9px uppercase — unreadable at arm's length
- No text smaller than 11px anywhere

**Interactive elements:**
- Buttons: 36px min height, 10px 16px min padding
- Section padding: 16px minimum
- Gap between elements: 8px minimum
- Hover/active states must be visually obvious (background change + cursor, not just opacity)

**Contrast:** text-secondary on bg-surface must hit 7:1 minimum.

---

## 1. Executing State — Dual Mode Log

The entire executing area sits inside the composer zone (bottom of the right panel). On a 900px-tall viewport with header (52px) + profile card (~180px collapsed), the chat log gets ~500px and the composer/executing area gets ~170-300px depending on state.

### Quick Mode

**Container:** 170px total height. Divided into:

- **Instruction bar** (60px): Amber left border (3px), 16px padding. Contains:
  - Label: "ADMIN INSTRUCTION" — 11px, mono, weight 600, uppercase, amber color
  - Instruction text: 14px, body font, var(--text-primary), max 2 lines with ellipsis overflow
  - Timestamp: 12px mono, right-aligned, muted

- **Status bar** (48px): bg-surface background, 12px 16px padding, flex row. Contains:
  - Spinner: 16px diameter, 2px amber border, animating
  - Current step text: 14px body font, var(--text-secondary), flex:1, truncate with ellipsis. Updates every poll with latest event message.
  - Elapsed: 12px mono, muted, e.g. "42s"

- **Footer bar** (40px): flex row, 8px 16px padding. Contains:
  - Tool summary: 12px mono, clickable link style (underline on hover), var(--text-tertiary). "3 tools completed · Click to expand"
  - Cancel button: 36px height, red-dim background, red text, 12px mono, "Cancel"

**Clicking "Click to expand"** transitions to Deep Dive view with the accumulated tool data preserved. This is a one-way expansion (stays expanded until execution completes or is cancelled).

### Deep Dive Mode

**Container:** variable height, min 200px, max 50vh (~450px on 900px viewport). Divided into:

- **Instruction bar** (60px): Same as Quick Mode.

- **Tool log** (scrollable, flex:1, max-height calc(50vh - 160px)):
  - Background: var(--bg-void) — darker than surroundings to create "terminal" feel
  - Padding: 12px 16px
  - Each tool call is a block with 12px margin-bottom:

    **Tool call card (completed):**
    ```
    ┌─ gmail_search                                  ✓ 1.2s ─┐
    │  Query: "flight booking confirmation"                    │
    │  Found 3 matching emails                                 │
    └──────────────────────────────────────────────────────────┘
    ```
    - Header row: 40px height, flex, bg-elevated, border-radius 6px 6px 0 0
      - Tool name: 13px mono, weight 600, var(--text-primary)
      - Status icon: ✓ (var(--green)) or ✕ (var(--red)), 14px
      - Duration: 12px mono, var(--text-muted)
    - Body: bg-surface, border-radius 0 0 6px 6px, padding 10px 14px
      - Input line: 12px mono, var(--text-tertiary), prefix "›" in muted, max 2 lines
      - Output line: 12px mono, var(--text-secondary), prefix "←" in muted, max 2 lines
    - Total card height: ~90px collapsed. Clickable to expand full input/output (scrollable, max 200px)

    **Tool call card (active):**
    - Same structure but header has animated pulse background (amber-dim, pulsing opacity 0.5→1)
    - Status shows ⟳ spinner (12px) instead of ✓/✕
    - No duration yet — shows "running..."
    - No output line yet

  - Auto-scroll: container scrolls to bottom when new tools arrive, UNLESS user has manually scrolled up (detect with `scrollHeight - scrollTop - clientHeight > 50`)

- **Footer bar** (48px): Same cancel button as Quick mode, plus elapsed timer.

### Data Flow (both modes)

Poll `GET /api/instruction/:id` every 2 seconds. Response includes:
```json
{
  "progress": {
    "durationSoFar": 42000,
    "toolCalls": [
      { "name": "gmail_search", "status": "success", "duration_ms": 1200 },
      { "name": "calendar_read", "status": "active", "duration_ms": null }
    ],
    "events": [
      { "message": "Reading Gmail...", "timestamp": "..." },
      { "message": "Found 3 emails", "timestamp": "..." }
    ]
  }
}
```

Quick mode renders: last `events[].message` as current step, `toolCalls.length` as summary count.
Deep Dive renders: each `toolCalls[]` item as a card.

Note: the current endpoint already returns tool call input/output snippets in the spans query. If they're missing, the Deep Dive cards show just the tool name and status — still useful.

---

## 2. Composer Redesign

The composer sits at the bottom of the right panel, always visible when a user is selected.

### Idle State

**Container:** bg-base, border-top 1px solid var(--border-default), padding 12px 20px. Amber left border (3px solid var(--amber)).

**Layout:** Single flex row, align-items flex-end (so button aligns to bottom of multi-line textarea).

- **Textarea** (flex: 1):
  - min-height: 44px (single line with padding)
  - max-height: 140px (approximately 4 lines of 14px text at 1.6 line-height)
  - Overflow-y: auto (scrolls after 4 lines)
  - Background: var(--bg-surface)
  - Border: 1px solid var(--border-default), border-radius 8px
  - Padding: 12px 14px
  - Font: 14px, body font, var(--text-primary)
  - Placeholder: "Instruct Synth for this user… (Shift+Enter for new line)" in var(--text-muted)
  - Focus: border-color var(--amber), box-shadow 0 0 0 3px var(--amber-dim)
  - **Auto-resize JS:** On `input` event, set `style.height = 'auto'` then `style.height = Math.min(scrollHeight, 140) + 'px'`

- **Controls** (flex column, gap 6px, align-items center, margin-left 12px):
  - Mode dropdown: `<select>` styled as a pill. 36px height, 12px font mono, bg-elevated, border-default. Options: "Quick" / "Deep Dive"
  - Send button: 36px height, 36px width (square), border-radius 8px, bg amber, white icon "→". Disabled state: opacity 0.3. Enabled when textarea has content.

**Keyboard:** Enter submits (calls `submitInstruction`). Shift+Enter inserts newline. This is the standard chat app pattern.

### Executing State

Replaces the idle composer with the Quick or Deep Dive log (Section 1 above). The entire composer area transforms.

### Review State

**Container:** Same position as composer. Green left border (3px solid var(--green)). Padding 16px 20px.

- **Header:** "SYNTH DRAFT — Review before sending" — 11px mono, weight 600, uppercase, green. Right side: duration + tool count in 12px mono muted.

- **Textarea:**
  - min-height: 120px
  - max-height: 60vh (on 900px viewport = ~540px — generous for reviewing long outputs)
  - Editable by default (no readonly, no "Edit" button)
  - Font: 14px body, line-height 1.6
  - Background: var(--bg-surface), padding 14px
  - Border: 1px solid var(--border-default), border-radius 8px
  - Focus: border-color var(--green), box-shadow 0 0 0 3px var(--green-dim)
  - Auto-focus on entering review state

- **Button row:** flex, gap 10px, margin-top 12px, justify-content flex-start
  - "Send to Telegram": 36px height, bg green, white text, 14px weight 600, padding 0 20px, border-radius 8px. Primary action.
  - "Re-instruct": 36px height, bg amber-dim, amber text, 13px weight 500, border 1px solid amber/20%, border-radius 8px.
  - "Discard": 36px height, bg transparent, var(--text-tertiary) text, 13px, border 1px solid var(--border-default), border-radius 8px. On hover: red text, red-dim bg.

### Sent State

**Container:** Same position. 60px height. Flex row, centered.
- Green check icon + "Message sent to user's Telegram" in 14px body, green
- "Delete from Telegram" button: 36px height, red-dim bg, red text
- "Done" button: 36px height, bg-elevated, secondary text

### Error State

**Container:** Same position. Red left border.
- Error message in 14px mono, var(--red), line-height 1.6, max-height 100px scrollable
- "Dismiss" button: 36px height, bg-elevated

---

## 3. Scheduled Tasks Display

### Human-readable schedules

Completely rewrite `humanSchedule()` to produce natural English:

| Input | Output |
|-------|--------|
| cron `0 9 * * *` | Every day at 9:00 AM |
| cron `0 9 * * 1,2,3,4,5` | Weekdays at 9:00 AM |
| cron `30 14 * * 0` | Sundays at 2:30 PM |
| cron `0 */6 * * *` | Every 6 hours |
| cron `0 0 1 * *` | 1st of every month at midnight |
| interval `300` | Every 5 minutes |
| interval `3600` | Every hour |
| interval `86400` | Every 24 hours |

**Key change:** Hide the raw cron/interval string entirely. Only show the human-readable version. Add a subtle type badge: `CRON` or `INTERVAL` in 10px mono, uppercase, bg-elevated pill.

### Task card redesign

Each task card: bg-surface, border 1px solid var(--border-subtle), border-radius 8px, margin-bottom 8px.

**Header row** (entire row is clickable, not just chevron):
- Height: 48px, padding 10px 14px, flex row, align-items center
- Cursor: pointer. Hover: bg-elevated
- Left: amber dot (8px circle) + task title derived from first ~40 chars of prompt, 13px body, weight 500
- Right: schedule in 12px body, var(--text-secondary). Then last run info: "2h ago · ✓" or "Failed 1d ago · ✕" in 12px mono. Chevron ▾ (rotates on expand).

**Expanded body:**
- Padding: 12px 14px, border-top 1px solid var(--border-subtle)
- Full prompt text: 13px body, var(--text-secondary), line-height 1.6, white-space pre-wrap
- Schedule detail: "Next run: Today at 9:00 AM IST" in 12px mono, muted

---

## 4. Auto-refresh & Error Handling

### Chat refresh after Send

After `approveInstruction` succeeds: call `loadChats(selectedUserId)` (full reload, not incremental `refreshChats`) to guarantee the sent message appears immediately. Same after `deleteMessage`.

### Chat load retry

If `/api/chats` fails:
1. Retry once after 1 second
2. If still fails: show "Couldn't load chat history." with a clickable "Retry" link (14px body, var(--blue), underline on hover)
3. Never show a dead-end text error

### Profile card polish

- KPI labels: increase from current 9px to 11px, weight 500
- Error rate value: turns var(--red) when >5%
- KPI values: keep at 16px mono weight 600

---

## 5. Design Pass (frontend-design skill)

Apply the frontend-design skill specifically to the composer/executing/review area to ensure:
- Visual hierarchy is clear — the admin's eye should flow: instruction → progress → action buttons
- Smooth CSS transitions when composer changes state (idle → executing → review → sent): 200ms ease-out on opacity + transform
- Focus rings that are visible and attractive (3px box-shadow, not outline)
- The composer should feel like Claude.ai's chat input — polished, spacious, responsive to typing

---

## Files Changed

| File | Change |
|------|--------|
| `gateway/dashboard-v2.html` | All CSS and JS changes — executing log, composer, review, scheduled tasks, auto-refresh, retry logic |

Single file change. No backend changes needed — all data is already available from the existing `/api/instruction/:id` endpoint.

## What Does NOT Change

- Dashboard server (`dashboard-server.js`) — no backend changes
- Gateway (`admin.ts`, `user-queue.ts`, etc.) — no backend changes
- Header and sidebar layout
- Login flow
- User list / search / filter tabs
- Chat bubble rendering (existing messages)
