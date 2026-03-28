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
  id?: string;
  tab?: string;
}

export interface WorkflowDestination {
  type: 'email' | 'sheet' | 'whatsapp' | 'other';
  recipients?: string[];
  name?: string;
}

export interface PainPoint {
  id: string;
  area: string;
  severity: 'low' | 'medium' | 'high';
  statedEvidence?: string;
  observedEvidence?: string;
  automationPotential: 'low' | 'medium' | 'high';
  discoveredAt: string;
}

export interface CommunicationPattern {
  recipients: string[];
  frequency: string;
  type: string;
  format?: string;
  subjectPattern?: string;
  discoveredAt: string;
}

export interface DomainCoverage {
  workflow: { coverage: number; items: number };
  communication: { coverage: number; items: number };
  painPoints: { coverage: number; items: number };
  decisions: { coverage: number; items: number };
}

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

export interface SheetSummary {
  id: string;
  name: string;
  tabs: string[];
  columnHeaders: Record<string, string[]>;
  lastModified: string;
  rowCounts: Record<string, number>;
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

export type AutomationStage =
  | 'discovered'
  | 'proposed'
  | 'dry_run'
  | 'supervised'
  | 'autonomous'
  | 'silent';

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
  promotions: Array<{
    from: AutomationStage;
    to: AutomationStage;
    at: string;
    reason: string;
  }>;
  runHistory: Array<{
    at: string;
    success: boolean;
    userEdited: boolean;
    responseTimeSeconds?: number;
  }>;
}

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
