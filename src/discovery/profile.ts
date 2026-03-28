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

export function saveProfile(
  groupFolder: string,
  profile: DiscoveryProfile,
): void {
  profile.lastUpdated = new Date().toISOString();
  const filePath = path.join(groupDir(groupFolder), 'profile.json');
  fs.writeFileSync(filePath, JSON.stringify(profile, null, 2));
}

export function initProfile(
  groupFolder: string,
  userName?: string,
): DiscoveryProfile {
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

export function getEnvironmentScan(
  groupFolder: string,
): EnvironmentScan | null {
  const filePath = path.join(groupDir(groupFolder), 'environment.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveEnvironmentScan(
  groupFolder: string,
  scan: EnvironmentScan,
): void {
  const filePath = path.join(groupDir(groupFolder), 'environment.json');
  fs.writeFileSync(filePath, JSON.stringify(scan, null, 2));
}

export function getBehavioralModel(groupFolder: string): BehavioralModel {
  const filePath = path.join(groupDir(groupFolder), 'behavioral-model.json');
  if (!fs.existsSync(filePath)) {
    return {
      editPatterns: [],
      responsePatterns: [],
      newPatternsDetected: [],
      contradictions: [],
      lastUpdated: new Date().toISOString(),
    };
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveBehavioralModel(
  groupFolder: string,
  model: BehavioralModel,
): void {
  model.lastUpdated = new Date().toISOString();
  const filePath = path.join(groupDir(groupFolder), 'behavioral-model.json');
  fs.writeFileSync(filePath, JSON.stringify(model, null, 2));
}

export function getProposals(groupFolder: string): AutomationProposal[] {
  const filePath = path.join(groupDir(groupFolder), 'proposals.json');
  if (!fs.existsSync(filePath)) return [];
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

export function saveProposals(
  groupFolder: string,
  proposals: AutomationProposal[],
): void {
  const filePath = path.join(groupDir(groupFolder), 'proposals.json');
  fs.writeFileSync(filePath, JSON.stringify(proposals, null, 2));
}

/** Process a discovery signal from agent conversation and merge into profile */
export function mergeDiscoverySignal(
  groupFolder: string,
  signal: DiscoverySignal,
): void {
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
      profile.domainsCovered.workflow.coverage = Math.min(
        1,
        profile.workflows.length * 0.25,
      );
      break;
    }
    case 'pain_point': {
      const pp = data as any;
      pp.id = pp.id || `pp-${Date.now()}`;
      pp.discoveredAt = signal.timestamp;
      profile.painPoints.push(pp);
      profile.domainsCovered.painPoints.items = profile.painPoints.length;
      profile.domainsCovered.painPoints.coverage = Math.min(
        1,
        profile.painPoints.length * 0.3,
      );
      break;
    }
    case 'communication': {
      const cp = data as any;
      cp.discoveredAt = signal.timestamp;
      profile.communicationPatterns.push(cp);
      profile.domainsCovered.communication.items =
        profile.communicationPatterns.length;
      profile.domainsCovered.communication.coverage = Math.min(
        1,
        profile.communicationPatterns.length * 0.25,
      );
      break;
    }
    case 'decision_input': {
      profile.domainsCovered.decisions.items++;
      profile.domainsCovered.decisions.coverage = Math.min(
        1,
        profile.domainsCovered.decisions.items * 0.3,
      );
      break;
    }
  }

  saveProfile(groupFolder, profile);
}

/** Process a behavioral signal and merge into behavioral model */
export function mergeBehavioralSignal(
  groupFolder: string,
  signal: BehavioralSignal,
): void {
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
