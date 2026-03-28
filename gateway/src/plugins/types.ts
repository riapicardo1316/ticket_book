/**
 * Plugin System Types
 *
 * Defines the plugin manifest and SDK types for the Synth plugin system.
 */

export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  hooks?: {
    'before-agent-start'?: string; // Path to hook module
    'after-agent-complete'?: string;
    'model-override'?: string;
    'message-preprocess'?: string;
    'message-postprocess'?: string;
  };
}

export interface PluginContext {
  userId: string;
  channelType: string;
  config: Record<string, unknown>;
}

export type PluginHook = (
  context: PluginContext,
  data: unknown,
) => Promise<unknown>;
