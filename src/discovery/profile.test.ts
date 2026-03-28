import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  AutomationProposal,
  BehavioralSignal,
  DiscoverySignal,
  EnvironmentScan,
} from './types.js';

// Mock DISCOVERY_DIR to use a temp directory
let tmpDir: string;

vi.mock('../config.js', () => ({
  get DISCOVERY_DIR() {
    return tmpDir;
  },
}));

// Import after mock is set up
const {
  getProfile,
  saveProfile,
  initProfile,
  updateState,
  getEnvironmentScan,
  saveEnvironmentScan,
  getBehavioralModel,
  saveBehavioralModel,
  getProposals,
  saveProposals,
  mergeDiscoverySignal,
  mergeBehavioralSignal,
} = await import('./profile.js');

const GROUP = 'test-group';

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'discovery-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- initProfile ---

describe('initProfile', () => {
  it('creates profile with correct default state and empty arrays', () => {
    const profile = initProfile(GROUP, 'Alice');
    expect(profile.state).toBe('SIGNUP_COMPLETE');
    expect(profile.userName).toBe('Alice');
    expect(profile.sessionsCompleted).toBe(0);
    expect(profile.workflows).toEqual([]);
    expect(profile.painPoints).toEqual([]);
    expect(profile.communicationPatterns).toEqual([]);
    expect(profile.domainsCovered.workflow.coverage).toBe(0);
    expect(profile.domainsCovered.workflow.items).toBe(0);
    expect(profile.domainsCovered.communication.coverage).toBe(0);
    expect(profile.domainsCovered.painPoints.coverage).toBe(0);
    expect(profile.domainsCovered.decisions.coverage).toBe(0);
    expect(profile.createdAt).toBeDefined();
    expect(profile.lastUpdated).toBeDefined();
  });

  it('creates profile without userName when not provided', () => {
    const profile = initProfile(GROUP);
    expect(profile.userName).toBeUndefined();
  });
});

// --- getProfile ---

describe('getProfile', () => {
  it('returns null when no profile exists', () => {
    expect(getProfile(GROUP)).toBeNull();
  });

  it('returns saved profile after init', () => {
    initProfile(GROUP, 'Bob');
    const profile = getProfile(GROUP);
    expect(profile).not.toBeNull();
    expect(profile!.userName).toBe('Bob');
    expect(profile!.state).toBe('SIGNUP_COMPLETE');
  });
});

// --- saveProfile + getProfile round-trip ---

describe('saveProfile + getProfile', () => {
  it('round-trips save and load', () => {
    const profile = initProfile(GROUP, 'Carol');
    profile.sessionsCompleted = 3;
    profile.workflows.push({
      id: 'wf-1',
      name: 'Test Workflow',
      frequency: 'daily',
      sources: [],
      destinations: [],
      steps: ['step1'],
      estimatedTimeMinutes: 10,
      confirmedByUser: true,
      confirmedByObservation: false,
      discoveredAt: new Date().toISOString(),
    });
    saveProfile(GROUP, profile);

    const loaded = getProfile(GROUP);
    expect(loaded).not.toBeNull();
    expect(loaded!.sessionsCompleted).toBe(3);
    expect(loaded!.workflows).toHaveLength(1);
    expect(loaded!.workflows[0].name).toBe('Test Workflow');
  });
});

// --- updateState ---

describe('updateState', () => {
  it('transitions state correctly', () => {
    initProfile(GROUP);
    updateState(GROUP, 'DISCOVERY_ACTIVE');
    expect(getProfile(GROUP)!.state).toBe('DISCOVERY_ACTIVE');

    updateState(GROUP, 'PROPOSAL_READY');
    expect(getProfile(GROUP)!.state).toBe('PROPOSAL_READY');

    updateState(GROUP, 'BUILDING');
    expect(getProfile(GROUP)!.state).toBe('BUILDING');

    updateState(GROUP, 'OPERATING');
    expect(getProfile(GROUP)!.state).toBe('OPERATING');
  });

  it('does nothing when no profile exists', () => {
    updateState(GROUP, 'DISCOVERY_ACTIVE');
    expect(getProfile(GROUP)).toBeNull();
  });
});

// --- getEnvironmentScan / saveEnvironmentScan ---

describe('environment scan', () => {
  it('returns null when no scan exists', () => {
    expect(getEnvironmentScan(GROUP)).toBeNull();
  });

  it('round-trips save and load', () => {
    // Ensure the group directory exists
    initProfile(GROUP);

    const scan: EnvironmentScan = {
      sheets: [
        {
          id: 'sheet-1',
          name: 'Test Sheet',
          tabs: ['Tab1'],
          columnHeaders: { Tab1: ['A', 'B'] },
          lastModified: '2025-01-01T00:00:00.000Z',
          rowCounts: { Tab1: 100 },
        },
      ],
      gmailContacts: [
        { email: 'test@example.com', sentCount: 5, receivedCount: 3 },
      ],
      gmailPatterns: [
        {
          subjectPattern: 'Weekly Report',
          frequency: 'weekly',
          sampleSubjects: ['Weekly Report #1'],
          recipients: ['boss@example.com'],
        },
      ],
      calendarEvents: [
        {
          title: 'Standup',
          recurrence: 'daily',
          attendees: ['team@example.com'],
          dayOfWeek: 'Monday',
          timeOfDay: '09:00',
        },
      ],
      scannedAt: '2025-01-01T00:00:00.000Z',
    };

    saveEnvironmentScan(GROUP, scan);
    const loaded = getEnvironmentScan(GROUP);
    expect(loaded).not.toBeNull();
    expect(loaded!.sheets).toHaveLength(1);
    expect(loaded!.sheets[0].name).toBe('Test Sheet');
    expect(loaded!.gmailContacts).toHaveLength(1);
    expect(loaded!.gmailPatterns).toHaveLength(1);
    expect(loaded!.calendarEvents).toHaveLength(1);
    expect(loaded!.scannedAt).toBe('2025-01-01T00:00:00.000Z');
  });
});

// --- getBehavioralModel ---

describe('getBehavioralModel', () => {
  it('returns empty model when none exists', () => {
    const model = getBehavioralModel(GROUP);
    expect(model.editPatterns).toEqual([]);
    expect(model.responsePatterns).toEqual([]);
    expect(model.newPatternsDetected).toEqual([]);
    expect(model.contradictions).toEqual([]);
    expect(model.lastUpdated).toBeDefined();
  });
});

// --- saveBehavioralModel / getBehavioralModel round-trip ---

describe('saveBehavioralModel + getBehavioralModel', () => {
  it('round-trips save and load', () => {
    // Ensure the group directory exists
    initProfile(GROUP);

    const model = getBehavioralModel(GROUP);
    model.editPatterns.push({
      automation: 'weekly-report',
      field: 'subject',
      userPreference: 'Summary instead of Report',
      confidence: 0.8,
      evidenceCount: 3,
      learnedAt: '2025-01-01T00:00:00.000Z',
    });
    saveBehavioralModel(GROUP, model);

    const loaded = getBehavioralModel(GROUP);
    expect(loaded.editPatterns).toHaveLength(1);
    expect(loaded.editPatterns[0].automation).toBe('weekly-report');
    expect(loaded.editPatterns[0].confidence).toBe(0.8);
  });
});

// --- getProposals / saveProposals ---

describe('getProposals + saveProposals', () => {
  it('returns empty array when no proposals exist', () => {
    expect(getProposals(GROUP)).toEqual([]);
  });

  it('round-trips save and load', () => {
    // Ensure the group directory exists
    initProfile(GROUP);

    const proposals: AutomationProposal[] = [
      {
        id: 'prop-1',
        name: 'Auto Report',
        description: 'Send weekly report automatically',
        workflowId: 'wf-1',
        impactScore: 0.8,
        confidenceScore: 0.7,
        benefitDescription: 'Saves 30 minutes per week',
        stage: 'proposed',
        proposedAt: '2025-01-01T00:00:00.000Z',
        promotions: [],
        runHistory: [],
      },
    ];

    saveProposals(GROUP, proposals);
    const loaded = getProposals(GROUP);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe('Auto Report');
    expect(loaded[0].stage).toBe('proposed');
  });
});

// --- mergeDiscoverySignal ---

describe('mergeDiscoverySignal', () => {
  beforeEach(() => {
    initProfile(GROUP, 'TestUser');
  });

  it('adds workflow and updates coverage', () => {
    const signal: DiscoverySignal = {
      type: 'discovery_signal',
      signalType: 'workflow',
      data: {
        name: 'Weekly Summary',
        frequency: 'weekly',
        sources: [],
        destinations: [],
        steps: ['gather data', 'format', 'send'],
        estimatedTimeMinutes: 20,
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeDiscoverySignal(GROUP, signal);

    const profile = getProfile(GROUP)!;
    expect(profile.workflows).toHaveLength(1);
    expect(profile.workflows[0].name).toBe('Weekly Summary');
    expect(profile.workflows[0].confirmedByUser).toBe(true);
    expect(profile.workflows[0].discoveredAt).toBe('2025-01-15T10:00:00.000Z');
    expect(profile.workflows[0].id).toBeDefined();
    expect(profile.domainsCovered.workflow.items).toBe(1);
    expect(profile.domainsCovered.workflow.coverage).toBe(0.25);
  });

  it('caps workflow coverage at 1', () => {
    for (let i = 0; i < 5; i++) {
      const signal: DiscoverySignal = {
        type: 'discovery_signal',
        signalType: 'workflow',
        data: {
          name: `Workflow ${i}`,
          frequency: 'daily',
          sources: [],
          destinations: [],
          steps: [],
          estimatedTimeMinutes: 5,
        },
        groupFolder: GROUP,
        timestamp: new Date().toISOString(),
      };
      mergeDiscoverySignal(GROUP, signal);
    }
    const profile = getProfile(GROUP)!;
    expect(profile.domainsCovered.workflow.coverage).toBe(1);
    expect(profile.domainsCovered.workflow.items).toBe(5);
  });

  it('adds pain point and updates coverage', () => {
    const signal: DiscoverySignal = {
      type: 'discovery_signal',
      signalType: 'pain_point',
      data: {
        area: 'data entry',
        severity: 'high',
        statedEvidence: 'Spends 2 hours daily on manual entry',
        automationPotential: 'high',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeDiscoverySignal(GROUP, signal);

    const profile = getProfile(GROUP)!;
    expect(profile.painPoints).toHaveLength(1);
    expect(profile.painPoints[0].area).toBe('data entry');
    expect(profile.painPoints[0].discoveredAt).toBe('2025-01-15T10:00:00.000Z');
    expect(profile.painPoints[0].id).toBeDefined();
    expect(profile.domainsCovered.painPoints.items).toBe(1);
    expect(profile.domainsCovered.painPoints.coverage).toBeCloseTo(0.3);
  });

  it('adds communication pattern and updates coverage', () => {
    const signal: DiscoverySignal = {
      type: 'discovery_signal',
      signalType: 'communication',
      data: {
        recipients: ['team@example.com'],
        frequency: 'weekly',
        type: 'status_update',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeDiscoverySignal(GROUP, signal);

    const profile = getProfile(GROUP)!;
    expect(profile.communicationPatterns).toHaveLength(1);
    expect(profile.communicationPatterns[0].type).toBe('status_update');
    expect(profile.communicationPatterns[0].discoveredAt).toBe(
      '2025-01-15T10:00:00.000Z',
    );
    expect(profile.domainsCovered.communication.items).toBe(1);
    expect(profile.domainsCovered.communication.coverage).toBe(0.25);
  });

  it('increments decisions counter', () => {
    const signal: DiscoverySignal = {
      type: 'discovery_signal',
      signalType: 'decision_input',
      data: { decision: 'Use sheet X for tracking' },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeDiscoverySignal(GROUP, signal);

    const profile = getProfile(GROUP)!;
    expect(profile.domainsCovered.decisions.items).toBe(1);
    expect(profile.domainsCovered.decisions.coverage).toBeCloseTo(0.3);

    // Merge another decision
    mergeDiscoverySignal(GROUP, {
      ...signal,
      timestamp: new Date().toISOString(),
    });
    const profile2 = getProfile(GROUP)!;
    expect(profile2.domainsCovered.decisions.items).toBe(2);
    expect(profile2.domainsCovered.decisions.coverage).toBeCloseTo(0.6);
  });

  it('does nothing when no profile exists', () => {
    const signal: DiscoverySignal = {
      type: 'discovery_signal',
      signalType: 'workflow',
      data: { name: 'Test' },
      groupFolder: 'nonexistent',
      timestamp: new Date().toISOString(),
    };
    // Should not throw
    mergeDiscoverySignal('nonexistent', signal);
    expect(getProfile('nonexistent')).toBeNull();
  });
});

// --- mergeBehavioralSignal ---

describe('mergeBehavioralSignal', () => {
  beforeEach(() => {
    initProfile(GROUP, 'TestUser');
  });

  it('adds edit pattern', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'edit',
      data: {
        automation: 'weekly-report',
        field: 'subject',
        userPreference: 'Summary',
        confidence: 0.9,
        evidenceCount: 5,
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.editPatterns).toHaveLength(1);
    expect(model.editPatterns[0].automation).toBe('weekly-report');
    expect(model.editPatterns[0].field).toBe('subject');
    expect(model.editPatterns[0].userPreference).toBe('Summary');
    expect(model.editPatterns[0].confidence).toBe(0.9);
    expect(model.editPatterns[0].evidenceCount).toBe(5);
    expect(model.editPatterns[0].learnedAt).toBe('2025-01-15T10:00:00.000Z');
  });

  it('uses default confidence and evidenceCount when not provided', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'edit',
      data: {
        automation: 'test',
        field: 'body',
        userPreference: 'Short',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.editPatterns[0].confidence).toBe(0.5);
    expect(model.editPatterns[0].evidenceCount).toBe(1);
  });

  it('adds response time pattern', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'response_time',
      data: {
        automation: 'daily-digest',
        medianResponseSeconds: 120,
        priorityInference: 'high',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.responsePatterns).toHaveLength(1);
    expect(model.responsePatterns[0].automation).toBe('daily-digest');
    expect(model.responsePatterns[0].medianResponseSeconds).toBe(120);
    expect(model.responsePatterns[0].priorityInference).toBe('high');
  });

  it('uses default priorityInference when not provided', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'response_time',
      data: {
        automation: 'test',
        medianResponseSeconds: 60,
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.responsePatterns[0].priorityInference).toBe('medium');
  });

  it('adds detected pattern', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'pattern_detected',
      data: {
        type: 'recurring_access',
        resource: 'Q1 Budget Sheet',
        day: 'Monday',
        occurrences: 4,
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.newPatternsDetected).toHaveLength(1);
    expect(model.newPatternsDetected[0].type).toBe('recurring_access');
    expect(model.newPatternsDetected[0].resource).toBe('Q1 Budget Sheet');
    expect(model.newPatternsDetected[0].day).toBe('Monday');
    expect(model.newPatternsDetected[0].occurrences).toBe(4);
    expect(model.newPatternsDetected[0].proposed).toBe(false);
    expect(model.newPatternsDetected[0].firstSeen).toBe(
      '2025-01-15T10:00:00.000Z',
    );
  });

  it('uses default occurrences when not provided', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'pattern_detected',
      data: {
        type: 'recurring_access',
        resource: 'Sheet',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.newPatternsDetected[0].occurrences).toBe(1);
  });

  it('adds contradiction', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'contradiction',
      data: {
        stated: 'I check email twice a day',
        observed: 'Email checked 12 times daily',
        observationPeriodDays: 14,
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.contradictions).toHaveLength(1);
    expect(model.contradictions[0].stated).toBe('I check email twice a day');
    expect(model.contradictions[0].observed).toBe(
      'Email checked 12 times daily',
    );
    expect(model.contradictions[0].observationPeriodDays).toBe(14);
    expect(model.contradictions[0].flagged).toBe(false);
  });

  it('uses default observationPeriodDays when not provided', () => {
    const signal: BehavioralSignal = {
      type: 'behavioral_signal',
      signalType: 'contradiction',
      data: {
        stated: 'I prefer morning updates',
        observed: 'Always requests afternoon updates',
      },
      groupFolder: GROUP,
      timestamp: '2025-01-15T10:00:00.000Z',
    };

    mergeBehavioralSignal(GROUP, signal);

    const model = getBehavioralModel(GROUP);
    expect(model.contradictions[0].observationPeriodDays).toBe(7);
  });
});
