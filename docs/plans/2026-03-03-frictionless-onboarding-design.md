# Frictionless Onboarding & Self-Discovering Agent — Design Document

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:writing-plans to create the implementation plan from this design.

**Goal:** Transform NanoClaw from a user-configured tool into a self-onboarding, self-discovering agent that observes the user's data environment, infers automation opportunities, and progressively builds its own capabilities — all with zero configuration from the user.

**Architecture:** Web app handles signup and OAuth, a provisioning service manages per-user NanoClaw instances, and a new Discovery Engine inside each instance handles environment scanning, conversation-driven discovery, automation proposals, and behavioral learning. WhatsApp remains the primary interaction channel; the web dashboard is a read-only window into agent activity.

**Tech Stack:** Next.js (web app), Node.js (provisioning service), existing NanoClaw stack (Baileys, googleapis, Claude Agent SDK, Docker containers), SQLite (per-user state), Google APIs (Sheets, Gmail, Calendar, Drive).

---

## Design Principles

| ID | Principle | Implication |
|----|-----------|-------------|
| P1 | Agent is a solution, not a tool | User never writes config files, skill definitions, or workflow mappings. Agent discovers everything through interaction and observation. |
| P2 | Discovery IS the product | The discovery conversation is the first value delivery. Every question makes the user think "this thing understands me." |
| P3 | Behavioral evidence > stated preferences | What the user does (which sheets they open, which emails they reply to fast) reveals more than what they say they need. |
| P4 | Proactive value > reactive execution | Agent observes, infers, and proposes. User's job is to say yes or no, not to imagine solutions. |
| P5 | Progressive sophistication > day-zero complexity | Day 1: good questions. Day 3: automation proposals. Day 7: running tasks. Day 30: anticipates needs. |
| P6 | Zero config deployment | No CLAUDE.md, no tools setup, no skill definitions. Agent arrives knowing nothing and builds everything through interaction and observation. |

---

## 1. Signup Flow (3 Steps, ~2 Minutes)

### Step 1 — Google Sign-In (30 seconds)

User lands on the web app. Single "Sign in with Google" button. One OAuth consent screen requests all scopes at once:

- `userinfo.email`, `userinfo.profile` (identity)
- `gmail.readonly`, `gmail.send`, `gmail.modify` (Gmail observation + replies)
- `drive.readonly`, `drive.file` (Sheets observation + Drive uploads)
- `calendar.readonly`, `calendar.events` (Calendar observation + event creation)
- `spreadsheets.readonly` (Sheets structure scanning)

User clicks allow once. They are now logged in and all Google services are connected.

**Behind the scenes:**
- Web app receives OAuth tokens (access + refresh)
- Stores tokens encrypted in a per-user record in the provisioning database
- Creates a user account keyed to Google email

### Step 2 — Connect WhatsApp (60 seconds)

Web app shows a QR code using the same UX as WhatsApp Web. User opens WhatsApp on phone, goes to Linked Devices, scans the QR code.

**Behind the scenes:**
- Provisioning service has already started a NanoClaw instance for this user
- NanoClaw's Baileys connection generates the QR code
- QR is streamed to the web app via WebSocket
- On successful scan, Baileys auth state is persisted per-user
- Web app shows green checkmark and fetches the user's WhatsApp group list

### Step 3 — Pick Your Group (10 seconds)

Web app displays the user's WhatsApp groups (fetched via `groupFetchAllParticipating`). User picks which group the agent should live in, or sees an option to create a new group.

**Behind the scenes:**
- Selected group JID registered as the main group in the NanoClaw instance
- Group folder created (`groups/main/`)
- Agent container provisioned and started
- Cold-Start Controller initialized to `SIGNUP_COMPLETE` state

### What's Eliminated

| Old (11-step CLI setup) | New (3-step web signup) |
|--------------------------|--------------------------|
| Clone repo, npm install | Eliminated — cloud hosted |
| Edit .env file | Eliminated — OAuth tokens stored by provisioning service |
| Run Claude auth login | Eliminated — provisioned with service API key |
| Gmail OAuth (separate) | Folded into Step 1 |
| Drive OAuth (separate) | Folded into Step 1 |
| Calendar OAuth (separate) | Folded into Step 1 |
| QR scan in terminal | Moved to web app (Step 2) |
| Register group via CLI | Moved to web app (Step 3) |
| Configure launchd/systemd | Eliminated — provisioning service manages lifecycle |
| Build Docker container | Eliminated — pre-built images on cloud |
| Write CLAUDE.md | Eliminated — agent builds its own knowledge |

---

## 2. Cold-Start Conversation (First 5 Minutes)

### Agent Speaks First

Within 5 seconds of signup completing, two things fire simultaneously:

**On WhatsApp:**

The agent sends its opening message. It already knows the user's name (from Google profile) and has begun a background environment scan:

> "Hi {name}, I'm {agent_name} — your new assistant. I'm here to handle the repetitive stuff so you don't have to. Think of me as a team member on day one — I'll ask a few questions, learn how you work, and start taking things off your plate.
>
> I've already glanced at your Google account. I can see you have Sheets, Gmail, and Calendar active. I'll dig into those over the next couple of days to understand your workflows.
>
> But first — what does a typical Monday morning look like for you?"

**On the web dashboard:**

The dashboard shows a "Getting Started" view with three cards:
- **Connected**: Google (Gmail, Drive, Calendar, Sheets) + WhatsApp (checkmarks)
- **Discovery in progress**: Agent is observing your Google environment (live progress indicator)
- **Chat**: Mirror of the WhatsApp conversation (user can respond from either)

### Background Environment Scan

While the user responds to the first question, a scheduled task runs the initial environment scan:

**Google Sheets scan:**
- List all sheets the user owns or has recent access to
- For each sheet: name, tab names, column headers, last modified date, row count
- No cell data yet — structure only
- Detect update frequency patterns (which sheets change most often)

**Gmail metadata scan:**
- Top 20 senders by frequency (last 30 days)
- Top 20 recipients by frequency (last 30 days)
- Recurring subject line patterns (weekly reports, status updates)
- Response time distribution (which senders get fast replies)
- No email content — headers and metadata only

**Calendar scan:**
- All recurring events
- Meeting frequency and density
- Free/busy patterns
- Attendee overlap with email contacts

Scan results written to the discovery profile at `/workspace/group/discovery/environment.json`. The agent reads this during conversation but does NOT surface it unprompted — it uses it to ask better follow-up questions.

---

## 3. Discovery Conversation (Days 1-5)

### Structure: 3-5 Questions Per Session, Across 3-4 Sessions

The discovery is not a questionnaire. It's a natural conversation that unfolds over days. Each session builds on previous answers AND background observations.

### Four Discovery Domains

**Domain A — Workflow Topology**
What the user does repeatedly. What tools they touch. What's the sequence. Where data flows.

Example progression:
1. "What does a typical Monday morning look like?" (open-ended, Day 1)
2. "You mentioned pulling numbers from a production sheet. Which sheet, what numbers, where do they end up?" (drilling in, Day 1)
3. "I looked at your MacHanas Production sheet. The Weekly Output tab gets updated every Monday. Is that the one?" (confirming with observed data, Day 2)

**Domain B — Communication Patterns**
Who the user communicates with. How often. What triggers communication. What format.

Example: "I noticed you email three addresses pretty regularly — are those your partners? Is it always the same format?"

**Domain C — Pain Points & Time Sinks**
What takes too long. What's frustrating. What falls through the cracks. Both stated and observed.

Example: "Your raw materials sheet dropped below what looks like a reorder level three times last month. Is tracking that something that causes you headaches?"

**Domain D — Decision Inputs**
What information the user needs to make decisions. Where it lives. How current it needs to be.

Example: "When you decide whether to reorder materials, what do you look at? Just the quantity, or pricing and lead times too?"

### Session Wrap-Up

Each session ends naturally with a summary and a forward-looking statement:

> "This is really helpful. I've got a good picture of your Monday routine. I'm going to look more closely at the sheets you mentioned. I'll come back with some ideas on what I can handle for you."

Between sessions, the agent runs targeted deep scans on the specific sheets, contacts, and workflows the user mentioned — cross-referencing stated behavior against actual data.

### Discovery Profile

Each session writes structured data to `/workspace/group/discovery/profile.json`:

```json
{
  "state": "DISCOVERY_ACTIVE",
  "sessions_completed": 2,
  "domains_covered": {
    "workflow": { "coverage": 0.7, "items": 3 },
    "communication": { "coverage": 0.5, "items": 2 },
    "pain_points": { "coverage": 0.3, "items": 1 },
    "decisions": { "coverage": 0.0, "items": 0 }
  },
  "workflows": [
    {
      "name": "Monday Partner Report",
      "frequency": "weekly",
      "day": "Monday",
      "sources": [{ "type": "sheet", "name": "MacHanas Production", "tab": "Weekly Output" }],
      "destinations": [{ "type": "email", "recipients": ["rajesh@...", "sunil@...", "priya@..."] }],
      "steps": ["Open sheet", "Copy weekly numbers", "Compose email", "Add commentary", "Send"],
      "estimated_time_minutes": 45,
      "confirmed_by_user": true,
      "confirmed_by_observation": true
    }
  ],
  "pain_points": [
    {
      "area": "inventory_tracking",
      "severity": "medium",
      "stated_evidence": "User said 'I check it every few days'",
      "observed_evidence": "Sheet shows 3 instances of qty < reorder_level in last 30 days",
      "automation_potential": "high"
    }
  ],
  "communication_patterns": [
    {
      "recipients": ["rajesh@...", "sunil@...", "priya@..."],
      "frequency": "weekly",
      "type": "report",
      "format": "numbers_with_commentary",
      "subject_pattern": "Weekly Production Update"
    }
  ],
  "environment": {
    "sheets": { "total": 12, "frequently_accessed": 4, "scanned": true },
    "gmail": { "top_senders": 20, "top_recipients": 15, "scanned": true },
    "calendar": { "recurring_events": 8, "scanned": true }
  }
}
```

This profile replaces CLAUDE.md as the agent's operational knowledge. The agent reads it at the start of every session. It grows over time through both conversation signals and background observation.

---

## 4. Automation Proposals (Day 3-5)

### When to Propose

The Proposal Generator activates when:
- At least 2 discovery sessions completed
- At least 2 workflows mapped with both user confirmation and observation confirmation
- Environment scan completed

### How Proposals Are Generated

Each potential automation is scored on two axes:

**Impact Score (1-10):**
- Frequency: daily = 8, weekly = 5, monthly = 2
- Time per occurrence: >30 min = 8, 15-30 min = 5, <15 min = 2
- Pain level: high = 8, medium = 5, low = 2
- Combined: weighted average

**Confidence Score (1-10):**
- User described the workflow in conversation: +3
- Observation confirms the data exists: +3
- Agent can access all required data sources: +2
- Similar automation has a known pattern (email from sheet, alert on threshold): +2

Only automations scoring >= 6 on both axes get proposed. The agent presents the top 3, ranked by impact.

### Proposal Format

Sent on WhatsApp as a single message:

> "{name}, I've spent a few days understanding how you work. Here are three things I can take off your plate — tell me which one matters most right now:
>
> **1. {Automation Name}** (saves ~{time}/week)
> {One-sentence description using the user's own language from discovery}. {Specific data references}.
>
> **2. {Automation Name}** ({benefit framing})
> {Description}. {Data reference}.
>
> **3. {Automation Name}** ({benefit framing})
> {Description}. {Data reference}.
>
> Which one should I set up first?"

Each proposal uses language from the user's own descriptions, references specific sheets/contacts/schedules by name, and quantifies the benefit based on observed data. The user should feel "yes, that's exactly right" — not "how does it know that?"

---

## 5. Progressive Build (Trust Through Demonstrated Competence)

When the user picks an automation, the agent builds it through four escalating stages. Progression is evidence-based, not time-based.

### Stage 1 — Dry Run (same day as selection)

Agent builds the automation and immediately shows its work using real data:

> "Here's what I would send next Monday. I pulled data from your {sheet name} ({tab}, row {N}):
>
> ---
> {Actual formatted output}
> ---
>
> Does this look right? Anything you'd change?"

User sees real data, real formatting, real output. This is the first moment of concrete value.

**What agent tracks:** Did the user approve? What edits did they request?

### Stage 2 — Supervised Execution (next scheduled occurrence)

The automation runs on schedule. Agent sends a preview and waits for approval:

> "Your {automation name} is ready. Here's the draft:
>
> {Output}
>
> Reply SEND to send it, or EDIT: {your changes}"

**Promotion criteria to Stage 3:** 3 consecutive approvals with zero edits.

**What agent tracks:** Edit frequency, edit types (formatting vs. content vs. tone), response time.

### Stage 3 — Autonomous with Notification (after promotion)

Agent asks permission to promote:

> "I've handled your {automation} for {N} weeks and you haven't made changes. Want me to just run it automatically and notify you after?"

If approved, execution becomes send-first-notify-after:

> "{Automation name} completed. {Brief summary}. View details: {Drive link}"

**Promotion criteria to Stage 4:** 4+ successful autonomous runs with no user intervention.

### Stage 4 — Silent Execution with Exception Alerts

Agent runs silently. User only hears about exceptions:

> "Heads up — {specific anomaly detected}. I held the {automation}. Want me to {option A} or {option B}?"

The agent has learned what "normal" looks like from historical data. It only interrupts when data falls outside the pattern.

### Stage Transitions

```
                    3 approvals,        4 runs,
                    0 edits             0 interventions
Dry Run ──► Supervised ──► Autonomous ──► Silent
                │                │
                │ user edits     │ user intervenes
                ▼                ▼
           Stay supervised  Demote to supervised
```

The user can manually promote or demote any automation from the web dashboard at any time.

---

## 6. Behavioral Learning (Day 14+)

### Learning Signal 1 — Edit Patterns

Every edit the user makes to agent output is categorized:

| Edit Type | Example | Agent Response |
|-----------|---------|----------------|
| Formatting | "1,240 units" → "1.24K" | "I noticed you prefer abbreviated numbers. I'll use that going forward." |
| Tone | Adds "Hope you're doing well" | Incorporates greeting after 2nd occurrence |
| Content addition | Adds "next week's target" | "You keep adding next week's target. Is there a sheet where I can find that?" |
| Structural | Reorders sections | Adopts new order after 2nd occurrence |

Agent always confirms what it learned. Never silently changes behavior.

### Learning Signal 2 — Response Timing

| Pattern | Inference | Action |
|---------|-----------|--------|
| Replies in <5 min | High priority | Keep immediate notifications |
| Replies in >6 hours | Low urgency | Propose autonomous promotion |
| Ignores for 2+ days | Possible misfit | "I've been sending X but you haven't acted on the last 3. Should I change frequency?" |

### Learning Signal 3 — New Pattern Detection

Background scans continue periodically (daily for sheets, weekly for email/calendar). The agent looks for:

- New sheets accessed on a recurring schedule
- New email recipients appearing regularly
- New calendar meetings with prep patterns
- Changes in existing workflow cadence

Each detection waits for 3 occurrences before surfacing:

> "I noticed you've been working on {sheet} every {day}. Is that a new recurring task? Want me to take a look?"

### Learning Signal 4 — Stated vs. Observed Contradictions

When stated preferences contradict behavior, the agent presents the discrepancy:

> "You asked for daily inventory alerts, but I noticed you mostly check them on Mondays and Thursdays. Want me to switch to just those days? I'll still alert immediately if anything hits critical levels."

The agent never overrides stated preferences. It presents evidence and lets the user decide.

### Behavioral Model

Stored at `/workspace/group/discovery/behavioral-model.json`:

```json
{
  "edit_patterns": [
    {
      "automation": "monday_report",
      "field": "number_format",
      "user_preference": "abbreviated",
      "confidence": 0.9,
      "evidence_count": 3,
      "learned_at": "2026-03-10"
    }
  ],
  "response_patterns": [
    {
      "automation": "inventory_alert",
      "median_response_seconds": 120,
      "priority_inference": "high"
    }
  ],
  "new_patterns_detected": [
    {
      "type": "recurring_sheet_access",
      "sheet": "Vendor Quotes",
      "day": "Thursday",
      "occurrences": 3,
      "proposed": false
    }
  ],
  "contradictions": [
    {
      "stated": "daily inventory updates",
      "observed": "checks Mon/Thu only",
      "observation_period_days": 14,
      "flagged": false
    }
  ]
}
```

---

## 7. Web Dashboard

Four views. No settings panel. No configuration UI.

### View 1 — Activity Feed (Home)

Chronological feed of every agent action:

```
Today
  10:32  Sent Monday partner report to Rajesh, Sunil, Priya     [View]
  10:30  Pulled data from MacHanas Production sheet              [View]
  06:30  Scheduled task triggered: monday_report                 [View]

Yesterday
  14:15  Detected: Vendor Quotes sheet accessed (3rd Thursday)   [View]
  09:02  Inventory alert: Widget B at 82% of reorder level       [View]
```

Each entry expandable to show full detail — actual email sent, data pulled, agent's reasoning.

### View 2 — Automations

Every automation with its current trust stage:

```
Monday Partner Report     [████████████░] Autonomous    3 weeks running
Inventory Alerts          [██████░░░░░░░] Supervised    1 week running
Payment Follow-ups        [██░░░░░░░░░░░] Dry Run       Proposed yesterday
Vendor Quote Prep         [░░░░░░░░░░░░░] Discovered    Not yet proposed
```

Each expandable to show: what it does, data sources, schedule, run history, user edits, learned preferences. User can promote, demote, pause, or delete from here.

### View 3 — Discovery

What the agent knows about the user's world. Organized by domain:

- **Workflows**: Mapped workflows with sources, destinations, frequency
- **Communication**: Key contacts, patterns, detected templates
- **Data Sources**: Connected sheets with structure summaries, update frequency
- **Pain Points**: Identified friction areas with evidence

Each item shows provenance: "from conversation on Mar 3" or "observed from Gmail metadata." User can correct any inference.

### View 4 — Chat

Mirror of the WhatsApp conversation. User can respond from either place. Same thread, different interface.

### What the Dashboard Does NOT Have

- No settings page — agent configures itself
- No integration setup — Google connected at signup, WhatsApp via QR
- No skill editor — agent builds its own capabilities
- No workflow builder — agent proposes and builds from observation
- No CLAUDE.md editor — agent writes its own operational knowledge

Only hard control: disconnect WhatsApp or revoke Google access.

---

## 8. System Architecture

### Three Components

```
User's Browser                    Cloud Infrastructure
┌─────────────┐      ┌──────────────────────────────────────┐
│  Web App     │      │  Provisioning Service                 │
│  (Next.js)   │◄────►│  - Creates NanoClaw instances         │
│              │      │  - Stores OAuth tokens (encrypted)    │
│  - Signup    │      │  - Routes dashboard API calls         │
│  - QR scan   │      │  - Health checks & auto-restart       │
│  - Dashboard │      │  - Usage metering                     │
└─────────────┘      │                                        │
                     │  ┌────────────────────────────────┐   │
User's WhatsApp      │  │ NanoClaw Instance (per user)   │   │
┌─────────────┐      │  │                                │   │
│  WhatsApp    │◄────►│  │  Existing:                     │   │
│  on phone    │      │  │  ├── WhatsApp Channel          │   │
└─────────────┘      │  │  ├── Gmail Channel              │   │
                     │  │  ├── Google Workspace IPC        │   │
                     │  │  ├── Task Scheduler              │   │
                     │  │  ├── Container Runner            │   │
                     │  │  └── IPC Watcher                 │   │
                     │  │                                │   │
                     │  │  New:                           │   │
                     │  │  ├── Discovery Engine           │   │
                     │  │  │   ├── Environment Scanner    │   │
                     │  │  │   ├── Discovery Profile      │   │
                     │  │  │   ├── Proposal Generator     │   │
                     │  │  │   └── Behavioral Tracker     │   │
                     │  │  │                              │   │
                     │  │  └── Cold-Start Controller      │   │
                     │  │      ├── Conversation Planner   │   │
                     │  │      ├── Session Manager        │   │
                     │  │      └── Promotion Engine       │   │
                     │  └────────────────────────────────┘   │
                     └──────────────────────────────────────┘
```

### Signup Sequence

```
Browser              Web App API           Provisioning          NanoClaw Instance
  │                     │                     │                      │
  │── Google Sign-In ──►│                     │                      │
  │◄── OAuth consent ───│                     │                      │
  │── Grant all scopes ►│                     │                      │
  │                     │── Store tokens ────►│                      │
  │                     │◄── User ID ─────────│                      │
  │◄── Show QR page ────│                     │                      │
  │                     │── Provision ───────►│                      │
  │                     │   instance          │───── Start ─────────►│
  │                     │                     │                      │
  │                     │◄── QR code ─────────│◄──── QR ready ──────│
  │◄── Display QR ──────│                     │                      │
  │                     │                     │                      │
  │  (User scans QR)    │                     │                      │
  │                     │◄── WA connected ────│◄──── Connected ─────│
  │◄── Show groups ─────│                     │                      │
  │── Pick group ──────►│                     │                      │
  │                     │── Register group ──►│───── Register ──────►│
  │                     │                     │                      │
  │◄── "You're live!" ──│                     │───── Greeting ──────►WA
  │                     │                     │───── Env scan ──────►Google
```

### Discovery Engine — Host-Side Module

The Discovery Engine runs inside the NanoClaw process (host-side), NOT inside agent containers. It needs:
- Direct access to Google OAuth tokens (host-side only)
- Persistent state across agent sessions
- Ability to trigger background scans independent of agent invocations

The agent in the container interacts with discovery through two mechanisms:

**Reading:** Discovery profile mounted read-only into container at `/workspace/group/discovery/`. Agent reads profile, environment scan, and behavioral model to inform its conversation.

**Writing:** When the agent extracts information from conversation (user describes a workflow, mentions a pain point), it writes structured signals to `/workspace/ipc/tasks/` as a new IPC type `discovery_signal`. The host-side Discovery Engine picks these up and merges them into the discovery profile.

### Cold-Start Controller — State Machine

```
SIGNUP_COMPLETE
    → Send greeting on WhatsApp
    → Trigger background environment scan
    → Transition to DISCOVERY_ACTIVE

DISCOVERY_ACTIVE
    → Conversation Planner checks gaps in discovery profile
    → Decides next question domain (workflow / communication / pain / decisions)
    → Agent asks 3-5 questions per session
    → Between sessions: targeted deep scans on mentioned resources
    → When sufficient coverage (>= 2 sessions, >= 2 confirmed workflows)
      → Transition to PROPOSAL_READY

PROPOSAL_READY
    → Proposal Generator cross-references discovery profile + environment data
    → Scores automations on impact (frequency × time × pain) and confidence
    → Agent presents top 3 proposals on WhatsApp
    → User picks one
    → Transition to BUILDING

BUILDING
    → Stage 1: Dry Run (show output, get feedback)
    → Stage 2: Supervised (run on schedule, user approves each time)
    → Stage 3: Autonomous (run and notify after)
    → Stage 4: Silent (run, alert only on exceptions)
    → Promotion Engine monitors edits, response times, approval rates
    → When first automation reaches Stage 3+, propose additional automations
    → Transition to OPERATING

OPERATING
    → All active automations running at their respective stages
    → Background observation continues (daily sheet scan, weekly email/calendar)
    → New pattern detection (3 occurrences before surfacing)
    → Behavioral learning (edit patterns, response timing, contradictions)
    → Periodic new automation proposals as patterns emerge
```

State persisted in discovery profile. Survives NanoClaw restarts. Agent does not pester if user goes quiet — waits, but continues background observation.

### New IPC Message Types

| Type | Direction | Purpose |
|------|-----------|---------|
| `discovery_signal` | Container → Host | Agent reports conversation insights (workflow described, pain point mentioned) |
| `discovery_scan_trigger` | Host → Container (via file) | Triggers targeted environment scan |
| `proposal_response` | Container → Host | User's automation choice from proposals |
| `stage_promotion` | Host ↔ Container | Promotion engine signals stage change |
| `behavioral_signal` | Container → Host | Agent reports edit patterns, response observations |

### New Files in User's Workspace

```
/workspace/group/discovery/
├── profile.json              # Structured discovery data (workflows, pain points, patterns)
├── environment.json          # Environment scan results (sheets, gmail, calendar metadata)
├── behavioral-model.json     # Learned preferences, response patterns, contradictions
├── proposals.json            # Generated proposals with scores, user responses
└── conversation-signals/     # Raw signals from agent conversations (processed by host)
    ├── 1709456789-workflow.json
    └── 1709543210-painpoint.json
```

---

## 9. What Changes in Existing NanoClaw

### Modified Components

| Component | Change |
|-----------|--------|
| `src/index.ts` | Add Discovery Engine initialization, Cold-Start Controller state machine, new IPC types |
| `src/ipc.ts` | Handle `discovery_signal`, `proposal_response`, `behavioral_signal`, `stage_promotion` IPC types |
| `src/container-runner.ts` | Mount `/workspace/group/discovery/` read-only into containers |
| `container/agent-runner/src/ipc-mcp-stdio.ts` | Add MCP tools: `report_discovery_signal`, `report_behavioral_signal` |
| `groups/global/CLAUDE.md` | Replace static persona with discovery-aware instructions: read profile, adapt questions to gaps, follow conversation planner guidance |
| `groups/main/CLAUDE.md` | Add discovery context: how to read profile, how to propose automations, how to handle stage transitions |

### New Components

| Component | Purpose |
|-----------|---------|
| `src/discovery/engine.ts` | Discovery Engine: environment scanning, profile management, signal processing |
| `src/discovery/scanner.ts` | Environment Scanner: Google Sheets, Gmail, Calendar observation |
| `src/discovery/proposals.ts` | Proposal Generator: cross-reference discovery + observation, score and rank |
| `src/discovery/behavioral.ts` | Behavioral Tracker: edit patterns, response timing, contradictions |
| `src/discovery/cold-start.ts` | Cold-Start Controller: state machine, conversation planning, session management |
| `src/discovery/promotion.ts` | Promotion Engine: stage transition logic based on behavioral evidence |
| `web/` | Web app: Next.js, signup flow, QR display, dashboard views |
| `provisioning/` | Provisioning service: instance lifecycle, token storage, health checks |

### Unchanged Components

- WhatsApp Channel (Baileys) — works as-is
- Gmail Channel — works as-is
- Google Workspace IPC + host.js — works as-is
- Task Scheduler — works as-is, used by Discovery Engine for background scans
- Container Runner — minimal change (one new mount)
- Container Dockerfile — unchanged
- Agent SDK integration — unchanged

---

## 10. Migration Path for Existing Users

Existing NanoClaw users (self-hosted, CLI setup) should not be broken. The new system is additive:

- **Self-hosted mode continues to work.** All existing setup steps remain functional.
- **Discovery Engine is optional.** If no discovery profile exists, agent behaves as it does today — waits for instructions, reads CLAUDE.md.
- **Web app is a new deployment option**, not a replacement for self-hosted.
- **Cold-Start Controller only activates** when a user comes through the web signup flow (detected by presence of `discovery/profile.json` with state `SIGNUP_COMPLETE`).

For existing users who want discovery features, a migration path:
1. Run a one-time environment scan command
2. Agent initiates a discovery conversation in the existing WhatsApp group
3. Discovery profile built from conversation + scan
4. Proposals generated, progressive build begins

---

## 11. Security & Privacy

| Concern | Mitigation |
|---------|------------|
| Google OAuth tokens | Encrypted at rest per-user. Never passed to agent containers. Host-side scripts only. |
| Email content access | Initial scan uses metadata only (headers, not body). Content access only for confirmed automations with user approval. |
| Sheet data access | Initial scan reads structure only (column headers, tab names). Cell data accessed only for confirmed automations. |
| WhatsApp messages | Per-user isolation. No cross-user data access. Baileys auth state encrypted per-user. |
| Behavioral model | Stored per-user. User can view and delete from dashboard. User can correct any inference. |
| Agent container isolation | Existing model: per-group Docker containers. Discovery profile mounted read-only. |
| Multi-tenant isolation | One NanoClaw process per user. No shared state between users. |

---

## 12. Open Questions

1. **Pricing model**: Per-user monthly? Usage-based (per automation run)? Freemium with limits?
2. **Cloud provider**: Where do NanoClaw instances run? Kubernetes? Individual VMs? Serverless containers?
3. **WhatsApp compliance**: Baileys is unofficial. At scale, should we migrate to WhatsApp Business API?
4. **Sheets write access**: Some automations (inventory tracking) may need to write to sheets. When does the agent ask for write permission?
5. **Multi-channel future**: Should discovery also work for Telegram, Slack, or email-only users?
6. **Anomaly detection thresholds**: How does the agent determine what's "normal" for Stage 4 exception alerts? Statistical model? Simple percentage change?
7. **Agent model costs**: Each discovery session and background scan uses Claude API calls. What's the cost ceiling per user?
