# Dashboard UX Overhaul Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Overhaul the right panel of the admin dashboard — composer, executing state, review state, scheduled tasks — for readable, polished UX on a 13-15" MacBook.

**Architecture:** Single file change (`gateway/dashboard-v2.html`). Rewrite CSS for the composer/executing/review/scheduled-tasks areas, rewrite the JS rendering functions. Use `frontend-design` skill for the composer/executing/review area. No backend changes.

**Tech Stack:** Vanilla HTML/CSS/JS (embedded in single HTML file), CSS variables, CSS transitions

**Spec:** `docs/superpowers/specs/2026-03-16-dashboard-ux-overhaul-design.md`

---

## File Structure

Only one file is modified:

| File | Sections Changed |
|------|-----------------|
| `gateway/dashboard-v2.html` | CSS: composer styles (lines ~956-1200), scheduled task styles (lines ~600-670). JS: `humanSchedule()` (line 1407), `renderPanel()` (line 1625, scheduled tasks section), `renderComposer()` (line 2085), `submitInstruction()` (line 2218), `pollInstruction()` (line 2261), `approveInstruction()` (line 2319), `loadChats()` (line 1703) |

The file is currently 2410 lines. The changes are scattered across CSS and JS sections, so they must be done carefully to avoid breaking the existing sidebar/header/chat functionality.

---

## Chunk 1: Composer + Executing + Review Redesign

### Task 1: Rewrite the composer/executing/review CSS and JS

This is the core task. It rewrites the entire composer area using the `frontend-design` skill for design quality.

**Files:**
- Modify: `gateway/dashboard-v2.html`

**What must change:**

#### CSS Changes

Replace all CSS from the `/* Composer */` section through `/* Error state */` (~lines 956-1200) with new styles matching the spec:

1. **Composer idle state:**
   - Replace `<input type="text">` with auto-expanding `<textarea>`
   - min-height 44px, max-height 140px, 14px body font, 12px 14px padding
   - Amber left border (3px), bg-surface background
   - Focus: amber border-color + 3px amber-dim box-shadow
   - Controls (mode dropdown + send button) aligned right, flex-end
   - Mode dropdown: `<select>` styled as pill, 36px height, 12px mono font
   - Send button: 36px square, amber bg, border-radius 8px

2. **Executing state — Quick mode:**
   - Instruction bar: 60px, amber left border, 16px padding, 14px text, 11px label
   - Status bar: 48px, bg-surface, 14px current step text, 12px elapsed
   - Footer: 40px, "N tools · Click to expand" link + Cancel button 36px

3. **Executing state — Deep Dive mode:**
   - Same instruction bar
   - Scrollable tool log: bg-void, max-height calc(50vh - 160px), 12px 16px padding
   - Tool call cards: 40px header (bg-elevated, 13px mono name, status icon, 12px duration), body (bg-surface, 12px mono input/output lines)
   - Active tool: pulsing amber background
   - Auto-scroll logic

4. **Review state:**
   - Green left border, 16px 20px padding
   - Header: 11px mono uppercase green label, duration/tools right-aligned
   - Textarea: min-height 120px, max-height 60vh, 14px font, editable by default
   - Buttons: Send (36px, green bg, white text, 14px), Re-instruct (36px, amber-dim bg, amber text, 13px), Discard (36px, transparent bg, border, 13px)

5. **Sent state:** 60px flex row, green check + text + delete/done buttons
6. **Error state:** Red left border, 14px mono error text, dismiss button

7. **CSS transitions:** 200ms ease-out on opacity + transform for state changes

#### JS Changes

1. **`renderComposer()` — complete rewrite:**
   - Idle: render `<textarea>` with auto-resize JS, `<select>` for mode, send button
   - Executing Quick: instruction bar + status bar + footer with expand link
   - Executing Deep Dive: instruction bar + scrollable tool log + footer
   - Review: header + textarea (value set via JS) + buttons
   - Sent: confirmation + delete/done
   - Error: message + dismiss
   - All event listeners attached after innerHTML
   - Auto-expand textarea logic: `textarea.addEventListener('input', () => { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 140) + 'px'; })`
   - Enter/Shift+Enter handling

2. **`pollInstruction()` — fix progress rendering:**
   - Quick mode: show `events[events.length-1].message` as current step, `toolCalls.length` as summary
   - Deep Dive: render each `toolCalls[]` item as a card in the scrollable log
   - Auto-scroll: only if `scrollHeight - scrollTop - clientHeight < 50`
   - Track mode and allow expanding from Quick → Deep Dive

3. **`approveInstruction()` — fix chat refresh:**
   - After success, call `loadChats(selectedUserId)` instead of `refreshChats()`

4. **`deleteMessage()` — fix chat refresh:**
   - After success, call `loadChats(selectedUserId)` instead of `refreshChats()`

5. **`loadChats()` — add retry logic:**
   - On failure, wait 1s and retry once
   - If still fails, show clickable "Couldn't load chat history. Retry" instead of dead-end error

- [ ] **Step 1: Read the full current dashboard-v2.html**

Read the entire file to understand the current structure before making changes.

- [ ] **Step 2: Rewrite composer CSS**

Replace all CSS from the composer section through error state with new styles matching the spec dimensions. Every measurement from the spec must be exact:
- Composer textarea: min-height 44px, max-height 140px, 14px font, padding 12px 14px
- Buttons: 36px height minimum
- Labels: 11px minimum, never 9px
- Tool cards: 40px header, 13px mono name, 12px mono details
- Review textarea: min-height 120px, max-height 60vh
- All border-radius 8px on interactive elements
- CSS transitions: `transition: opacity 0.2s ease-out, transform 0.2s ease-out`

- [ ] **Step 3: Rewrite `renderComposer()` JS — idle state**

Replace the idle state rendering:
- `<textarea>` instead of `<input>`
- Auto-resize on input event
- Enter = submit, Shift+Enter = newline
- `<select>` dropdown for Quick/Deep Dive
- Send button enabled/disabled based on content

- [ ] **Step 4: Rewrite `renderComposer()` JS — executing state (Quick + Deep Dive)**

Replace the executing state rendering:
- If mode is 'quick': instruction bar + single status line + expandable summary
- If mode is 'deep_dive': instruction bar + scrollable tool call log
- Store accumulated tool calls in a variable so expand preserves data
- "Click to expand" transitions Quick → Deep Dive

- [ ] **Step 5: Rewrite `pollInstruction()` — progress rendering**

Fix the poll handler to properly render progress:
- Extract `events[].message` (handle objects, not strings)
- Render `toolCalls[]` array as cards in Deep Dive
- Update status line in Quick mode
- Auto-scroll logic for Deep Dive log

- [ ] **Step 6: Rewrite `renderComposer()` JS — review state**

Replace the review state:
- Textarea editable by default, value set via JS
- Auto-focus textarea
- Send/Re-instruct/Discard buttons with proper handlers
- No `#review-edit` button (was already removed but handler lingered)

- [ ] **Step 7: Fix chat refresh after Send/Delete**

In `approveInstruction()` and `deleteMessage()`: replace `refreshChats()` with `loadChats(selectedUserId)`.

- [ ] **Step 8: Add retry logic to `loadChats()`**

Wrap the fetch in a retry: on failure, wait 1s, retry once. If still fails, render clickable "Couldn't load chat history. Retry" with an `addEventListener` that calls `loadChats(selectedUserId)` again.

- [ ] **Step 9: Verify JS syntax**

Run: `node -e "const fs=require('fs'); const html=fs.readFileSync('gateway/dashboard-v2.html','utf8'); const m=html.match(/<script>([\s\S]*)<\/script>/); try{new Function(m[1]);console.log('JS OK')}catch(e){console.log('JS ERROR:',e.message)}"`
Expected: `JS OK`

- [ ] **Step 10: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(dashboard): redesign composer, executing log, review state per UX spec"
```

---

## Chunk 2: Scheduled Tasks + Profile Polish

### Task 2: Rewrite `humanSchedule()` and scheduled task cards

**Files:**
- Modify: `gateway/dashboard-v2.html`

- [ ] **Step 1: Rewrite `humanSchedule()` function**

Replace the current function (line ~1407) with a complete rewrite that produces natural English:

```javascript
function humanSchedule(type, value) {
  if (type === 'interval') {
    const s = parseInt(value, 10);
    if (isNaN(s)) return value;
    if (s < 60) return `Every ${s} seconds`;
    if (s < 3600) {
      const m = Math.round(s / 60);
      return `Every ${m} minute${m > 1 ? 's' : ''}`;
    }
    if (s < 86400) {
      const h = Math.round(s / 3600);
      return `Every ${h} hour${h > 1 ? 's' : ''}`;
    }
    const d = Math.round(s / 86400);
    return `Every ${d} day${d > 1 ? 's' : ''}`;
  }
  if (type === 'cron') {
    const p = (value || '').split(/\s+/);
    if (p.length < 5) return value;
    const [min, hr, dom, mon, dow] = p;
    const dayNames = {
      '0':'Sunday','1':'Monday','2':'Tuesday','3':'Wednesday',
      '4':'Thursday','5':'Friday','6':'Saturday'
    };

    // Time string
    let timeStr = '';
    if (hr !== '*' && min !== '*') {
      const h = parseInt(hr, 10);
      const m = parseInt(min, 10);
      const ampm = h >= 12 ? 'PM' : 'AM';
      const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
      timeStr = `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
    }

    // Weekday check
    if (dow !== '*' && dom === '*') {
      const days = dow.split(',').map(d => dayNames[d] || d);
      if (days.length === 5 && !days.includes('Saturday') && !days.includes('Sunday')) {
        return timeStr ? `Weekdays at ${timeStr}` : 'Weekdays';
      }
      if (days.length === 2 && days.includes('Saturday') && days.includes('Sunday')) {
        return timeStr ? `Weekends at ${timeStr}` : 'Weekends';
      }
      return timeStr ? `${days.join(', ')} at ${timeStr}` : days.join(', ');
    }

    // Day of month
    if (dom !== '*' && dow === '*') {
      const suffix = dom === '1' ? 'st' : dom === '2' ? 'nd' : dom === '3' ? 'rd' : 'th';
      return timeStr
        ? `${dom}${suffix} of every month at ${timeStr}`
        : `${dom}${suffix} of every month`;
    }

    // Every N hours
    if (hr.startsWith('*/')) {
      const interval = hr.slice(2);
      return `Every ${interval} hours`;
    }

    // Daily
    if (dom === '*' && dow === '*') {
      return timeStr ? `Every day at ${timeStr}` : 'Every day';
    }

    return value;
  }
  return value;
}
```

- [ ] **Step 2: Rewrite scheduled task card rendering in `renderPanel()`**

In the `renderPanel()` function, replace the task card HTML (currently around line 1636-1647) with:

```javascript
tasksHtml = tasks.map(t => {
  const human = humanSchedule(t.schedule_type, t.schedule_value);
  const title = (t.prompt || '').slice(0, 40) + (t.prompt.length > 40 ? '…' : '');
  const lastRun = t.last_run ? relativeTime(t.last_run) : 'Never';
  const lastStatus = t.last_result
    ? (t.last_result.startsWith('Paused') ? '✕' : '✓')
    : '—';
  const statusColor = lastStatus === '✕' ? 'var(--red)' : lastStatus === '✓' ? 'var(--green)' : 'var(--text-muted)';
  return `<div class="task-card">
    <div class="task-card-header" onclick="this.parentElement.classList.toggle('expanded')">
      <span class="task-dot"></span>
      <span class="task-title">${esc(title)}</span>
      <span class="task-schedule">${human}</span>
      <span class="task-last-run">${lastRun} <span style="color:${statusColor}">${lastStatus}</span></span>
      <span class="task-chevron">▾</span>
    </div>
    <div class="task-card-body">
      <div class="task-prompt-full">${esc(t.prompt)}</div>
      <div class="task-type-badge">${esc(t.schedule_type.toUpperCase())}</div>
    </div>
  </div>`;
}).join('');
```

- [ ] **Step 3: Update scheduled task CSS**

Replace task card styles with new spec-compliant versions:
- Card: bg-surface, border 1px solid var(--border-subtle), border-radius 8px, margin-bottom 8px
- Header: 48px height, padding 10px 14px, flex row, cursor pointer, hover bg-elevated
- Task dot: 8px amber circle
- Title: 13px body, weight 500
- Schedule: 12px body, var(--text-secondary)
- Last run: 12px mono, var(--text-muted)
- Expanded body: padding 12px 14px, border-top, prompt 13px body line-height 1.6 white-space pre-wrap

- [ ] **Step 4: Polish KPI labels in profile card**

In the CSS, find the KPI label styles and update:
- `.kpi .kpi-label` — change font-size from current 9px to 11px, weight 500
- Add conditional coloring for error rate: in `renderPanel()`, check `isHighErr` and add class `kpi-val-error` if >5%

- [ ] **Step 5: Verify JS syntax**

Run: `node -e "const fs=require('fs'); const html=fs.readFileSync('gateway/dashboard-v2.html','utf8'); const m=html.match(/<script>([\s\S]*)<\/script>/); try{new Function(m[1]);console.log('JS OK')}catch(e){console.log('JS ERROR:',e.message)}"`
Expected: `JS OK`

- [ ] **Step 6: Commit**

```bash
git add gateway/dashboard-v2.html
git commit -m "feat(dashboard): human-readable schedules, task cards, KPI polish"
```

---

## Chunk 3: Deploy + Verify

### Task 3: Deploy and verify on EC2

- [ ] **Step 1: Push to main**

```bash
git push origin main
```

- [ ] **Step 2: Deploy via SSM**

```bash
aws ssm send-command \
  --instance-ids "i-060de0f51e4e2f937" \
  --document-name "AWS-RunShellScript" \
  --parameters 'commands=["export HOME=/root && git config --global --add safe.directory /home/ec2-user/nanoclaw && cd /home/ec2-user/nanoclaw && git pull origin main && systemctl restart nanoclaw-dashboard && sleep 2 && systemctl is-active nanoclaw-dashboard && echo DEPLOYED"]' \
  --region us-east-1
```

- [ ] **Step 3: Verify no JS errors in deployed version**

```bash
aws ssm send-command ... 'commands=["curl -s http://localhost:4500/ | node -e \"...\""]'
```

- [ ] **Step 4: Manual verification checklist**

1. Login → dashboard loads
2. Select a user → composer appears with textarea (not input)
3. Type long instruction → textarea auto-expands
4. Mode dropdown shows Quick/Deep Dive
5. Submit instruction → Quick mode shows status line + tool summary
6. Click "expand" → transitions to Deep Dive with tool cards
7. Review state → textarea is editable, buttons work
8. Send → chat refreshes immediately showing the sent message
9. Scheduled tasks show "Every day at 9:00 AM" not "0 9 * * *"
10. Task cards have title + schedule + last run, entire header clickable
