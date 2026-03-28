/**
 * Cold-Start Controller
 * Manages the initial discovery flow for new users.
 * Runs as part of the NanoClaw process startup.
 */
import fs from 'fs';
import path from 'path';

import { DATA_DIR, MAIN_GROUP_FOLDER } from '../config.js';
import { logger } from '../logger.js';
import { getProfile, initProfile, updateState } from './profile.js';
import { DiscoveryState } from './types.js';

interface ColdStartDeps {
  sendMessage: (jid: string, text: string) => Promise<void>;
  getMainJid: () => string | undefined;
}

/**
 * Initialize the cold-start controller.
 * Called once during NanoClaw startup, after channels connect.
 */
export async function initColdStart(deps: ColdStartDeps): Promise<void> {
  const mainJid = deps.getMainJid();
  if (!mainJid) {
    logger.debug('No main group registered, skipping cold-start');
    return;
  }

  let profile = getProfile(MAIN_GROUP_FOLDER);

  if (!profile) {
    logger.info('No discovery profile found, initializing cold-start');
    profile = initProfile(MAIN_GROUP_FOLDER);

    // Send greeting message
    const greeting = [
      `Hey! 👋 I'm your new assistant.`,
      ``,
      `I'd love to learn about how you work so I can actually be useful to you. Over the next few conversations, I'll ask about:`,
      ``,
      `• Your regular workflows and routines`,
      `• Communication patterns`,
      `• Things that take too much time`,
      ``,
      `Meanwhile, I'm scanning your Google environment (with your permission) to understand the tools you use.`,
      ``,
      `What's the first thing you'd like help with today?`,
    ].join('\n');

    try {
      await deps.sendMessage(mainJid, greeting);
      logger.info('Cold-start greeting sent');
    } catch (err) {
      logger.error({ err }, 'Failed to send cold-start greeting');
    }

    // Trigger background environment scans via IPC
    triggerEnvironmentScan(MAIN_GROUP_FOLDER);

    // Transition to DISCOVERY_ACTIVE
    updateState(MAIN_GROUP_FOLDER, 'DISCOVERY_ACTIVE');
    logger.info('Cold-start: transitioned to DISCOVERY_ACTIVE');
    return;
  }

  // If profile already exists, just log current state
  logger.info(
    { state: profile.state, sessions: profile.sessionsCompleted },
    'Discovery profile loaded',
  );

  // Check for state transitions based on profile data
  checkStateTransitions(profile.state, MAIN_GROUP_FOLDER);
}

/**
 * Trigger environment scans by writing IPC task files.
 * These are picked up by the IPC watcher and dispatched to scanner scripts.
 */
function triggerEnvironmentScan(groupFolder: string): void {
  const ipcTasksDir = path.join(DATA_DIR, 'ipc', groupFolder, 'tasks');
  fs.mkdirSync(ipcTasksDir, { recursive: true });

  const scans = [
    'discovery_scan_sheets',
    'discovery_scan_gmail',
    'discovery_scan_calendar',
  ];

  for (const scanType of scans) {
    const requestId = `${scanType}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
    const filepath = path.join(ipcTasksDir, filename);

    // Atomic write
    const tempPath = `${filepath}.tmp`;
    fs.writeFileSync(
      tempPath,
      JSON.stringify(
        {
          type: scanType,
          requestId,
          groupFolder,
          timestamp: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    fs.renameSync(tempPath, filepath);

    logger.info({ scanType, requestId }, 'Environment scan triggered');
  }
}

/**
 * Check if state transitions should occur based on profile data.
 * Called on startup to resume where we left off.
 */
function checkStateTransitions(
  currentState: DiscoveryState,
  groupFolder: string,
): void {
  const profile = getProfile(groupFolder);
  if (!profile) return;

  switch (currentState) {
    case 'DISCOVERY_ACTIVE': {
      // Transition to PROPOSAL_READY when enough data collected
      const hasEnoughWorkflows =
        profile.workflows.length >= 2 &&
        profile.workflows.some((w) => w.confirmedByUser) &&
        profile.workflows.some((w) => w.confirmedByObservation);
      const hasEnoughSessions = profile.sessionsCompleted >= 2;

      if (hasEnoughWorkflows && hasEnoughSessions) {
        updateState(groupFolder, 'PROPOSAL_READY');
        logger.info('Discovery: transitioned to PROPOSAL_READY');
      }
      break;
    }
    // PROPOSAL_READY → BUILDING: happens when user selects a proposal (via agent action)
    // BUILDING → OPERATING: happens when first automation reaches 'autonomous' stage
    default:
      break;
  }
}

export { triggerEnvironmentScan, checkStateTransitions };
