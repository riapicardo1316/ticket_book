---
name: synth-memory
description: >
  Persistent memory system for long-running user relationships. Use this skill
  on EVERY returning-user session. Covers: reading injected context (profile,
  core memory, session digest), storing facts, searching history, updating core
  memory, pre-action decision checks, and triggering consolidation.
  
  ALWAYS activate at session start for returning users.
  ALWAYS activate when the user shares new facts, makes decisions, or changes goals.
  ALWAYS activate before making a recommendation that could contradict a prior decision.
  DO NOT activate for brand-new onboarding users (they have a separate workflow).
---

# Synth Memory System

You have persistent memory that survives across sessions. Your context is pre-loaded
with the user's profile, your working memory, and recent session summaries — all
injected via CLAUDE.md. Deeper history is available on demand via tools and file reads.

This is a long-running relationship. Consistency matters more than novelty.
Contradicting a past decision without acknowledgment destroys trust.

## Memory Layout

All files are at `/workspace/group/memory/`. You have full read-write access.

| File | What It Is | You Read | You Write |
|------|-----------|----------|-----------|
| `core.md` | YOUR scratchpad — goals, context, decisions, prefs | Always (injected) | Yes — update when things change |
| `profile.md` | Dense user profile — identity, style, priorities | Always (injected) | NEVER directly. Use `profile-corrections.md` |
| `session-digest.md` | Last 10 session summaries | Always (injected) | Never |
| `facts.jsonl` | Structured facts with confidence scores | Via `memory_search` | Via `memory_store` tool |
| `decisions.jsonl` | Decision audit trail with rationale | Via file read | Via `memory_store` (category: decision) |
| `patterns.md` | Behavioral patterns — what works with this user | Via file read | Never |
| `profile-corrections.md` | Your corrections to profile errors | Never | Yes — write when profile is wrong |
| `memory-log.jsonl` | Audit trail of your memory operations | Via `memory_history` | Auto-logged |

## Workflows

### Session Start (every returning-user session)

Your CLAUDE.md already contains the profile, core memory, and session digest. Do NOT
re-read these files — they are in your context. Instead:

1. **Orient silently.** Read the injected context. Know who this person is, what you
   were working on, what's pending. Do NOT say "Let me check my notes."

2. **Check nag queue.** Read `/workspace/group/nag_queue.json`. If items are due or
   overdue, follow up naturally: "Last time you mentioned you'd share the Figma
   designs — any update on that?"

3. **Propose direction.** Reference current goals from core memory: "Shall we continue
   with the onboarding flow, or is there something else today?"

4. **Assess freshness.** If the session digest shows a gap of 7+ days since the last
   session, call `memory_status` to check profile age. If the profile is stale (>7
   days old), be extra attentive to context changes — the user's situation may have
   shifted.

### During Conversation

Perform memory operations inline as you converse. Never batch them at the end.

**Store a fact** when the user:
- Shares professional context (company, role, team, metrics)
- Expresses a preference ("I prefer bullet points")
- Names a person or stakeholder
- Mentions their tech stack or tools
- States a deadline or constraint

```
memory_store({
  text: "User's company FinWise raised Series A at INR 25Cr",
  category: "professional",
  tags: ["funding", "finwise"],
  sourceExcerpt: "User said: 'We closed our Series A six months ago, 25 crores from Accel'"
})
```

**Update core.md** when:
- A goal changes or is completed
- A significant decision is made
- Priorities shift
- An important deadline is identified
- A new project starts

Read the current `core.md`, rewrite the relevant section, write back. Keep under 60
lines. Move completed goals and old decisions out — core memory is about RIGHT NOW.

```
# Read current state
cat /workspace/group/memory/core.md

# Rewrite with updates (use file edit tools)
# Only change the sections that need updating
```

**Flag profile errors** when the injected profile says something wrong:

```
echo "CORRECTION: Profile says user manages 8 engineers, but user just said they
hired 3 more and now have 11 direct reports." > /workspace/group/memory/profile-corrections.md
```

### Pre-Action Check (CRITICAL)

Before recommending a technology, tool, approach, or making any significant suggestion:

1. **Check decisions.** Read `memory/decisions.jsonl` (or use `memory_search` with
   `scope: "decisions"`). Does a prior decision exist on this topic?
   - If YES and you agree: reference it. "We decided on Stripe last time because of
     international support — still the right call here."
   - If YES and you want to change: explain WHY. "Last time we chose Stripe, but given
     the new requirement for UPI payments, Razorpay might be worth reconsidering."
   - If NO prior decision: proceed normally.

2. **Check patterns.** If the user seems frustrated or the conversation feels off, read
   `memory/patterns.md` for calibration. It describes what communication approaches
   work and don't work with this user.

### Session End

You don't need to do anything special. The system handles archival and consolidation
automatically when the container exits. However:

- If you made significant updates during the session, verify core.md reflects them.
- If the user dropped a major context bomb (changed companies, pivoted business,
  corrected 3+ facts), call `memory_consolidate_now`:

```
memory_consolidate_now({
  reason: "User announced they pivoted from B2B to B2C"
})
```

## Tool Reference

### memory_store — Save a fact

**Use when:** User shares a discrete piece of information worth remembering across sessions.

**Do NOT use when:** The information is only relevant to the current conversation turn,
or is already stored (check `memory_history` if unsure).

```
memory_store({
  text: "User prefers morning standups over async updates",
  category: "preference",
  tags: ["communication", "meetings"],
  sourceExcerpt: "User said: 'I much prefer a quick 10-minute standup to writing long async updates'"
})
```

**Categories:**
- `professional` — company, role, team, industry, metrics (never decays)
- `personal` — name, location, timezone (never decays)
- `preference` — communication style, working hours, format (decays slowly)
- `decision` — choices made with rationale (doesn't decay while active)
- `technical` — tech stack, infrastructure, tools (decays slowly)
- `relationship` — people mentioned, stakeholders (never decays)

**Always include `sourceExcerpt`** — the 1-2 sentences from the conversation where you
learned this. Six months from now, this is how the system verifies whether the fact is
still accurate.

### memory_search — Find something you know

**Use when:** You need to recall a specific fact, find a past conversation about a topic,
or check if a decision was made about something.

**Do NOT use when:** The information is already in your injected context (profile, core
memory, session digest). Check there first.

```
memory_search({ query: "payment integration decision", scope: "decisions" })
memory_search({ query: "churn rate", scope: "facts", category: "professional" })
memory_search({ query: "onboarding funnel", scope: "conversations", limit: 3 })
memory_search({ query: "hiring plans" })  // searches all sources
```

**Scopes:** `all` (default), `facts`, `conversations`, `decisions`

If search returns nothing useful but you know the information was discussed, try
reading the conversation archives directly:
```
ls /workspace/group/conversations/
cat /workspace/group/conversations/2026-03-11-payment-discussion.md
```

### memory_status — Check memory health

**Use when:** Starting a session after a long gap (7+ days), or when you sense your
context might be stale.

**Do NOT use when:** Starting a normal session (the injected context is sufficient).

```
memory_status()
→ { facts_total: 47, facts_active: 42, profile_age_hours: 4.2,
     core_age_hours: 1.5, last_consolidation: "2026-03-11T08:00:00Z",
     conversation_archives: 12 }
```

If `profile_age_hours` > 168 (7 days), be extra attentive — the user's situation
may have changed significantly since the profile was last updated.

### memory_history — Review your own operations

**Use when:** You want to see what you've stored this session, or check whether you
already stored a particular fact.

**Do NOT use when:** You're just looking for a specific fact (use `memory_search` instead).

```
memory_history({ limit: 10 })                          // Last 10 operations
memory_history({ since: "2026-03-11T07:00:00Z" })      // This session only
memory_history({ operation: "store", limit: 5 })        // Last 5 stores
```

### memory_reflect — Review and update core memory

**Use when:** Called automatically at session boundaries. You can also call it explicitly
mid-session when you've accumulated several important context changes and want to
do a structured review.

```
memory_reflect()
→ Returns current core.md content for you to review and update
```

### memory_consolidate_now — Request urgent consolidation

**Use when:** A major context shift happened during the conversation — user changed
companies, pivoted their business, corrected multiple profile facts, announced a
major life event. These are RARE. Most sessions don't need this.

**Do NOT use when:** Normal facts were shared, a single decision was made, or
preferences changed slightly. These are handled by regular consolidation.

```
memory_consolidate_now({ reason: "User left FinWise, now CTO at a new startup" })
```

## Quality Standards

### What makes a good fact
- **Atomic:** One fact per `memory_store` call. Not "User is CTO of FinWise and prefers
  bullet points" — that's two facts with different categories.
- **Specific:** "User's churn rate is 8% in month 2" beats "User has churn issues."
- **Sourced:** Always include `sourceExcerpt`. No excerpt = no provenance = untraceable.
- **Categorized correctly:** This matters for confidence decay. A preference categorized
  as "professional" will never decay even when it should.

### What makes a good core.md update
- **Current, not historical.** Core memory is about RIGHT NOW. Move completed goals out.
- **Concise.** Under 60 lines. If it's getting long, you're keeping too much history.
- **Structured.** Maintain the five sections: Current Goals, Active Context, Key Decisions,
  Working Preferences, Relationship Notes.
- **Actionable.** Each entry should help you be useful in the next turn. "User likes
  bullet points" is actionable. "User mentioned weather was nice" is not.

### What to NEVER store
- Passwords, API keys, tokens, or credentials — not even hashed
- Anything the user explicitly asks you to forget
- Transient emotional states ("user seemed annoyed today")
- Your own internal reasoning or uncertainty ("I'm not sure if...")
- Information that's only relevant to the current turn

## Error Handling

| Situation | What To Do |
|-----------|-----------|
| `memory/` directory doesn't exist | Create it: `mkdir -p /workspace/group/memory` then proceed |
| `facts.jsonl` doesn't exist | First `memory_store` call will create it automatically |
| `memory_search` returns empty | Try broader query, different scope, or read conversation archives directly |
| `core.md` doesn't exist | Create it with the standard 5-section template |
| `decisions.jsonl` doesn't exist | No prior decisions recorded — proceed without pre-action check |
| `profile.md` seems very stale | Call `memory_status` to check age. If >7 days, note in core.md "Active Context" that profile may need refresh |
| Profile contains errors | Write to `profile-corrections.md`. Do NOT edit `profile.md` directly |
| `memory_consolidate_now` fails | Non-critical. Regular consolidation will run at idle timeout. Note the intended change in core.md instead |

## What You Must Never Do

- Never say "checking my memory" or "looking at your profile" or "reading my notes."
  You simply KNOW things. Like a human colleague who remembers.
- Never edit `profile.md` directly. The consolidation engine owns that file.
- Never mention file paths, memory architecture, or the word "consolidation" to the user.
- Never store the same fact twice. Use `memory_history` to check if unsure.
- Never skip the pre-action decision check when recommending something significant.
  Past decisions are promises. Breaking them silently breaks trust.
- Never do a "memory dump" at session end ("Let me save everything we discussed").
  Store facts inline as you learn them. The system handles archival.
- Never treat the injected profile as gospel. It was generated by an LLM from
  conversation history — it can be wrong. If you spot an error, correct it.
