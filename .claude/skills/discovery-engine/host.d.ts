/**
 * Handle Discovery Engine IPC messages.
 *
 * @returns true if message was handled, false if not a discovery_* message
 */
export declare function handleDiscoveryIpc(data: Record<string, unknown>, sourceGroup: string, isMain: boolean, dataDir: string): Promise<boolean>;
