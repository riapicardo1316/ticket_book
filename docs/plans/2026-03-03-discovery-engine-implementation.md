# Discovery Engine Implementation Plan (Phase 1)

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to execute this plan.

**Goal:** Build the Discovery Engine foundation that works with existing NanoClaw — environment scanning, discovery profile, cold-start controller, and discovery-aware agent instructions. No web app changes in this phase.

**Architecture:** Host-side Discovery Engine module + host-side scanner scripts + new IPC types + container discovery mount + updated CLAUDE.md

**Tech Stack:** TypeScript, googleapis, existing NanoClaw patterns (IPC, MCP tools, host scripts)

---

### Task 1: Discovery Types, Config, and Directory Structure

**Files:**
- Create: `src/discovery/types.ts`
- Modify: `src/config.ts` (add discovery constants)

**Step 1: Create src/discovery/types.ts**

```typescript
/**
 * Types for the Discovery Engine.
 */

/** Cold-start controller states */
export type DiscoveryState =
  | 'SIGNUP_COMPLETE'
  | 'DISCOVERY_ACTIVE'
  | 'PROPOSAL_READY'
  | 'BUILDING'
  | 'OPERATING';

/** A user workflow discovered through conversation or observation */
export interface DiscoveredWorkflow {
  id: string;
  name: string;
  frequency: string; // 'daily' | 'weekly' | 'monthly' | 'adhoc'
  day?: string;
  sources: WorkflowSource[];
  destinations: WorkflowDestination[];
  steps: string[];
  estimatedTimeMinutes: number;
  confirmedByUser: boolean;
  confirmedByObservation: boolean;
  discoveredAt: string;
}

export interface WorkflowSource {
  type: 'sheet' | 'email' | 'calendar' | 'manual';
  name: string;
  id?: string; // Google Drive file ID, etc.
  tab?: string;
}

export interface WorkflowDestination {
  type: 'email' | 'sheet' | 'whatsapp' | 'other';
  recipients?: string[];
  name?: string;
}

/** A pain point identified through conversation or observation */
export interface PainPoint {
  id: string;
  area: string;
  severity: 'low' | 'medium' | 'high';
  statedEvidence?: string;
  observedEvidence?: string;
  automationPotential: 'low' | 'medium' | 'high';
  discoveredAt: string;
}

/** A communication pattern detected from Gmail metadata */
export interface CommunicationPattern {
  recipients: string[];
  frequency: string;
  type: string; // 'report' | 'followup' | 'notification' | 'conversation'
  format?: string;
  subjectPattern?: string;
  discoveredAt: string;
}

/** Domain coverage tracking */
export interface DomainCoverage {
  workflow: { coverage: number; items: number };
  communication: { coverage: number; items: number };
  painPoints: { coverage: number; items: number };
  decisions: { coverage: number; items: number };
}

/** The full discovery profile */
export interface DiscoveryProfile {
  state: DiscoveryState;
  userId?: string;
  userName?: string;
  sessionsCompleted: number;
  domainsCovered: DomainCoverage;
  workflows: DiscoveredWorkflow[];
  painPoints: PainPoint[];
  communicationPatterns: CommunicationPattern[];
  lastUpdated: string;
  createdAt: string;
}

/** Environment scan results */
export interface SheetSummary {
  id: string;
  name: string;
  tabs: string[];
  columnHeaders: Record<string, string[]>; // tab -> headers
  lastModified: string;
  rowCounts: Record<string, number>; // tab -> row count
  updateFrequency?: string;
}

export interface GmailContactSummary {
  email: string;
  name?: string;
  sentCount: number;
  receivedCount: number;
  avgResponseTimeMinutes?: number;
}

export interface GmailPatternSummary {
  subjectPattern: string;
  frequency: string;
  sampleSubjects: string[];
  recipients: string[];
}

export interface CalendarEventSummary {
  title: string;
  recurrence?: string;
  attendees: string[];
  dayOfWeek?: string;
  timeOfDay?: string;
}

export interface EnvironmentScan {
  sheets: SheetSummary[];
  gmailContacts: GmailContactSummary[];
  gmailPatterns: GmailPatternSummary[];
  calendarEvents: CalendarEventSummary[];
  scannedAt: string;
}

/** Behavioral model */
export interface EditPattern {
  automation: string;
  field: string;
  userPreference: string;
  confidence: number;
  evidenceCount: number;
  learnedAt: string;
}

export interface ResponsePattern {
  automation: string;
  medianResponseSeconds: number;
  priorityInference: 'high' | 'medium' | 'low';
}

export interface DetectedPattern {
  type: string;
  resource: string;
  day?: string;
  occurrences: number;
  proposed: boolean;
  firstSeen: string;
}

export interface Contradiction {
  stated: string;
  observed: string;
  observationPeriodDays: number;
  flagged: boolean;
}

export interface BehavioralModel {
  editPatterns: EditPattern[];
  responsePatterns: ResponsePattern[];
  newPatternsDetected: DetectedPattern[];
  contradictions: Contradiction[];
  lastUpdated: string;
}

/** Automation proposal */
export type AutomationStage = 'discovered' | 'proposed' | 'dry_run' | 'supervised' | 'autonomous' | 'silent';

export interface AutomationProposal {
  id: string;
  name: string;
  description: string;
  workflowId: string;
  impactScore: number;
  confidenceScore: number;
  benefitDescription: string;
  stage: AutomationStage;
  schedule?: string;
  proposedAt: string;
  acceptedAt?: string;
  promotions: Array<{ from: AutomationStage; to: AutomationStage; at: string; reason: string }>;
  runHistory: Array<{ at: string; success: boolean; userEdited: boolean; responseTimeSeconds?: number }>;
}

/** IPC signal types */
export interface DiscoverySignal {
  type: 'discovery_signal';
  signalType: 'workflow' | 'pain_point' | 'communication' | 'decision_input';
  data: Record<string, unknown>;
  groupFolder: string;
  timestamp: string;
}

export interface BehavioralSignal {
  type: 'behavioral_signal';
  signalType: 'edit' | 'response_time' | 'pattern_detected' | 'contradiction';
  data: Record<string, unknown>;
  groupFolder: string;
  timestamp: string;
}

export interface StagePromotionSignal {
  type: 'stage_promotion';
  automationId: string;
  fromStage: AutomationStage;
  toStage: AutomationStage;
  reason: string;
  groupFolder: string;
  timestamp: string;
}
```

**Step 2: Add config constants to src/config.ts**

Add after the existing TIMEZONE export:

```typescript
// Discovery Engine
export const DISCOVERY_DIR = path.resolve(DATA_DIR, 'discovery');
export const DISCOVERY_SCAN_INTERVAL = parseInt(process.env.DISCOVERY_SCAN_INTERVAL || '86400000', 10); // 24h default
```

**Step 3: Commit**

```bash
git add src/discovery/types.ts src/config.ts
git commit -m "feat(discovery): add types and config for discovery engine"
```

---

### Task 2: Discovery Profile Manager

**Files:**
- Create: `src/discovery/profile.ts`
- Test: `src/discovery/profile.test.ts`

Manages reading, writing, and merging the discovery profile, environment scan, and behavioral model files. All files stored under `data/discovery/{groupFolder}/`.

**Implementation:**

```typescript
/**
 * Discovery Profile Manager
 * Reads/writes/merges discovery data files per group.
 */
import fs from 'fs';
import path from 'path';

import { DISCOVERY_DIR } from '../config.js';
import {
  BehavioralModel,
  BehavioralSignal,
  DiscoveryProfile,
  DiscoverySignal,
  DiscoveryState,
  EnvironmentScan,
  AutomationProposal,
} from './types.js';

function groupDir(groupFolder: string): string {
  const dir = path.join(DISCOVERY_DIR, groupFolder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getProfile(groupFolder: string): DiscoveryProfile | null {
  const filePath = path.join(groupDir(groupFolder), 'profile.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveProfile(groupFolder: string, profile: DiscoveryProfile): void {
  profile.lastUpdated = new Date().toISOString();
  const filePath = path.join(groupDir(groupFolder), 'profile.json');
  fs.writeFileSync(filePath, JSON.stringify(profile, null, 2));
}

export function initProfile(groupFolder: string, userName?: string): DiscoveryProfile {
  const profile: DiscoveryProfile = {
    state: 'SIGNUP_COMPLETE',
    userName,
    sessionsCompleted: 0,
    domainsCovered: {
      workflow: { coverage: 0, items: 0 },
      communication: { coverage: 0, items: 0 },
      painPoints: { coverage: 0, items: 0 },
      decisions: { coverage: 0, items: 0 },
    },
    workflows: [],
    painPoints: [],
    communicationPatterns: [],
    lastUpdated: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  saveProfile(groupFolder, profile);
  return profile;
}

export function updateState(groupFolder: string, state: DiscoveryState): void {
  const profile = getProfile(groupFolder);
  if (!profile) return;
  profile.state = state;
  saveProfile(groupFolder, profile);
}

export function getEnvironmentScan(groupFolder: string): EnvironmentScan | null {
  const filePath = path.join(groupDir(groupFolder), 'environment.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveEnvironmentScan(groupFolder: string, scan: EnvironmentScan): void {
  const filePath = path.join(groupDir(groupFolder), 'environment.json');
  fs.writeFileSync(filePath, JSON.stringify(scan, null, 2));
}

export function getBehavioralModel(groupFolder: string): BehavioralModel {
  const filePath = path.join(groupDir(groupFolder), 'behavioral-model.json');
  if (!fs.existsSync(filePath)) {
    return { editPatterns: [], responsePatterns: [], newPatternsDetected: [], contradictions: [], lastUpdated: new Date().toISOString() };
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveBehavioralModel(groupFolder: string, model: BehavioralModel): void {
  model.lastUpdated = new Date().toISOString();
  const filePath = path.join(groupDir(groupFolder), 'behavioral-model.json');
  fs.writeFileSync(filePath, JSON.stringify(model, null, 2));
}

export function getProposals(groupFolder: string): AutomationProposal[] {
  const filePath = path.join(groupDir(groupFolder), 'proposals.json');
  if (!fs.existsSync(filePath)) return [];
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveProposals(groupFolder: string, proposals: AutomationProposal[]): void {
  const filePath = path.join(groupDir(groupFolder), 'proposals.json');
  fs.writeFileSync(filePath, JSON.stringify(proposals, null, 2));
}

/** Process a discovery signal from agent conversation and merge into profile */
export function mergeDiscoverySignal(groupFolder: string, signal: DiscoverySignal): void {
  const profile = getProfile(groupFolder);
  if (!profile) return;

  const data = signal.data;

  switch (signal.signalType) {
    case 'workflow': {
      const workflow = data as any;
      workflow.id = workflow.id || `wf-${Date.now()}`;
      workflow.confirmedByUser = true;
      workflow.discoveredAt = signal.timestamp;
      profile.workflows.push(workflow);
      profile.domainsCovered.workflow.items = profile.workflows.length;
      profile.domainsCovered.workflow.coverage = Math.min(1, profile.workflows.length * 0.25);
      break;
    }
    case 'pain_point': {
      const pp = data as any;
      pp.id = pp.id || `pp-${Date.now()}`;
      pp.discoveredAt = signal.timestamp;
      profile.painPoints.push(pp);
      profile.domainsCovered.painPoints.items = profile.painPoints.length;
      profile.domainsCovered.painPoints.coverage = Math.min(1, profile.painPoints.length * 0.3);
      break;
    }
    case 'communication': {
      const cp = data as any;
      cp.discoveredAt = signal.timestamp;
      profile.communicationPatterns.push(cp);
      profile.domainsCovered.communication.items = profile.communicationPatterns.length;
      profile.domainsCovered.communication.coverage = Math.min(1, profile.communicationPatterns.length * 0.25);
      break;
    }
    case 'decision_input': {
      profile.domainsCovered.decisions.items++;
      profile.domainsCovered.decisions.coverage = Math.min(1, profile.domainsCovered.decisions.items * 0.3);
      break;
    }
  }

  saveProfile(groupFolder, profile);
}

/** Process a behavioral signal and merge into behavioral model */
export function mergeBehavioralSignal(groupFolder: string, signal: BehavioralSignal): void {
  const model = getBehavioralModel(groupFolder);
  const data = signal.data as any;

  switch (signal.signalType) {
    case 'edit':
      model.editPatterns.push({
        automation: data.automation,
        field: data.field,
        userPreference: data.userPreference,
        confidence: data.confidence || 0.5,
        evidenceCount: data.evidenceCount || 1,
        learnedAt: signal.timestamp,
      });
      break;
    case 'response_time':
      model.responsePatterns.push({
        automation: data.automation,
        medianResponseSeconds: data.medianResponseSeconds,
        priorityInference: data.priorityInference || 'medium',
      });
      break;
    case 'pattern_detected':
      model.newPatternsDetected.push({
        type: data.type,
        resource: data.resource,
        day: data.day,
        occurrences: data.occurrences || 1,
        proposed: false,
        firstSeen: signal.timestamp,
      });
      break;
    case 'contradiction':
      model.contradictions.push({
        stated: data.stated,
        observed: data.observed,
        observationPeriodDays: data.observationPeriodDays || 7,
        flagged: false,
      });
      break;
  }

  saveBehavioralModel(groupFolder, model);
}
```

**Tests:** Test init, save, load, merge for all file types. Test signal merging logic.

---

### Task 3: Environment Scanner Scripts

**Files:**
- Create: `.claude/skills/discovery-engine/lib/auth.ts` (reuse google-workspace auth pattern)
- Create: `.claude/skills/discovery-engine/scripts/scan-sheets.ts`
- Create: `.claude/skills/discovery-engine/scripts/scan-gmail.ts`
- Create: `.claude/skills/discovery-engine/scripts/scan-calendar.ts`

Each script follows the existing google-workspace pattern: reads JSON from stdin, calls Google API, writes JSON result to stdout.

**scan-sheets.ts:** Lists all user's sheets, reads tab names, column headers (row 1), row counts, last modified date. NO cell data beyond headers.

**scan-gmail.ts:** Gets top senders/recipients by frequency (last 30 days), detects recurring subject patterns, calculates response time distributions. Metadata only — no email body content.

**scan-calendar.ts:** Lists recurring events, attendees, schedule density. Read-only.

---

### Task 4: Discovery Engine Host Handler

**Files:**
- Create: `.claude/skills/discovery-engine/host.ts`
- Modify: `src/ipc.ts` (add discovery IPC types before default case)

The host handler follows the google-workspace/host.ts pattern. It handles IPC messages of type `discovery_*`:

- `discovery_scan_sheets` → runs scan-sheets.ts script
- `discovery_scan_gmail` → runs scan-gmail.ts script
- `discovery_scan_calendar` → runs scan-calendar.ts script
- `discovery_signal` → calls mergeDiscoverySignal from profile manager
- `behavioral_signal` → calls mergeBehavioralSignal from profile manager

Add to `src/ipc.ts` processTaskIpc function: before the `default` case, add cases for `discovery_signal` and `behavioral_signal` that call the profile manager directly (no script needed). For `discovery_scan_*`, dynamically import the host handler like google-workspace does.

---

### Task 5: Cold-Start Controller

**Files:**
- Create: `src/discovery/cold-start.ts`
- Modify: `src/index.ts` (initialize cold-start controller after channels connect)

The Cold-Start Controller:

1. On startup, checks if a discovery profile exists for the main group
2. If no profile exists AND this is a fresh setup, initializes one with state `SIGNUP_COMPLETE`
3. Sends the greeting message to WhatsApp
4. Triggers background environment scan (schedules scan-sheets, scan-gmail, scan-calendar via task scheduler)
5. Transitions state to `DISCOVERY_ACTIVE`

State transitions happen based on profile data:
- `SIGNUP_COMPLETE` → `DISCOVERY_ACTIVE`: After greeting sent and first scan triggered
- `DISCOVERY_ACTIVE` → `PROPOSAL_READY`: When sessionsCompleted >= 2 AND workflows.length >= 2 with confirmedByUser + confirmedByObservation
- `PROPOSAL_READY` → `BUILDING`: When user selects a proposal
- `BUILDING` → `OPERATING`: When first automation reaches 'autonomous' stage

The controller runs as part of the NanoClaw process startup (not a separate service). It checks state on each restart and resumes where it left off.

---

### Task 6: Container Discovery Mount + MCP Tools

**Files:**
- Modify: `src/container-runner.ts` (add discovery mount)
- Modify: `container/agent-runner/src/ipc-mcp-stdio.ts` (add discovery MCP tools)

**Container mount:** Add discovery directory as read-only mount at `/workspace/discovery/` in buildVolumeMounts. Path: `data/discovery/{groupFolder}/` → `/workspace/discovery/`

**MCP tools to add:**

- `report_discovery_signal` — Agent reports a workflow, pain point, or communication pattern it learned from conversation. Writes IPC file for host to process.
- `report_behavioral_signal` — Agent reports an edit pattern, response timing observation, or contradiction it detected. Writes IPC file.
- `get_discovery_profile` — Agent reads the current discovery profile (reads from mounted file).
- `get_environment_scan` — Agent reads environment scan results (reads from mounted file).

---

### Task 7: Updated CLAUDE.md Files

**Files:**
- Modify: `groups/global/CLAUDE.md`
- Modify: `groups/main/CLAUDE.md`

**global/CLAUDE.md additions:**

Add a "Discovery Mode" section that instructs the agent to:
- Read `/workspace/discovery/profile.json` at session start
- Check the current state and adapt behavior accordingly
- In DISCOVERY_ACTIVE: ask questions about the user's workflows, building on previous sessions
- Use `report_discovery_signal` when the user describes a workflow, pain point, or communication pattern
- In PROPOSAL_READY: present automation proposals based on the profile
- In BUILDING/OPERATING: manage automation stages, track user edits, report behavioral signals

**main/CLAUDE.md additions:**

Add discovery admin context:
- How to read discovery profile and environment scan
- How to trigger rescans
- How the cold-start greeting works
- Stage promotion rules

---

### Task 8: Rebuild Container and Integration Test

**Steps:**
1. Run `npm run build` to compile new TypeScript
2. Run `./container/build.sh` to rebuild container image with new MCP tools
3. Restart NanoClaw service
4. Verify discovery profile is initialized for main group
5. Verify environment scan runs and produces results
6. Verify agent can read discovery profile in container
7. Verify MCP tools work (report_discovery_signal, get_discovery_profile)
