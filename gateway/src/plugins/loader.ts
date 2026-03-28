/**
 * Plugin Loader
 *
 * Discovers and loads plugins from the plugins directory.
 * Plugins are loaded from ~/.synth/plugins/ (each subdirectory
 * with a plugin.json manifest).
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import type { PluginManifest, PluginHook } from './types.js';

const PLUGINS_DIR = path.join(os.homedir(), '.synth', 'plugins');

interface LoadedPlugin {
  manifest: PluginManifest;
  dir: string;
  hooks: Map<string, PluginHook>;
}

const plugins: LoadedPlugin[] = [];

/**
 * Discover and load all plugins.
 */
export async function loadPlugins(): Promise<void> {
  if (!fs.existsSync(PLUGINS_DIR)) {
    console.log('No plugins directory found, skipping plugin loading');
    return;
  }

  const entries = fs.readdirSync(PLUGINS_DIR);
  for (const entry of entries) {
    const pluginDir = path.join(PLUGINS_DIR, entry);
    const manifestPath = path.join(pluginDir, 'plugin.json');

    if (!fs.existsSync(manifestPath)) continue;

    try {
      const manifest: PluginManifest = JSON.parse(
        fs.readFileSync(manifestPath, 'utf-8'),
      );
      const hooks = new Map<string, PluginHook>();

      if (manifest.hooks) {
        for (const [hookName, hookPath] of Object.entries(manifest.hooks)) {
          if (hookPath) {
            const fullPath = path.resolve(pluginDir, hookPath);
            const mod = await import(fullPath);
            if (typeof mod.default === 'function') {
              hooks.set(hookName, mod.default);
            }
          }
        }
      }

      plugins.push({ manifest, dir: pluginDir, hooks });
      console.log(
        `Plugin loaded: ${manifest.name} v${manifest.version} (${hooks.size} hooks)`,
      );
    } catch (err) {
      console.warn(`Failed to load plugin from ${entry}:`, err);
    }
  }

  console.log(`${plugins.length} plugin(s) loaded`);
}

/**
 * Run all hooks of a given type across all loaded plugins.
 */
export async function runHooks(
  hookName: string,
  context: unknown,
  data: unknown,
): Promise<unknown> {
  let result = data;
  for (const plugin of plugins) {
    const hook = plugin.hooks.get(hookName);
    if (hook) {
      try {
        result = await hook(context as any, result);
      } catch (err) {
        console.error(
          `Plugin hook error (${plugin.manifest.name}/${hookName}):`,
          err,
        );
      }
    }
  }
  return result;
}

/**
 * Get list of loaded plugins.
 */
export function getLoadedPlugins(): {
  name: string;
  version: string;
  hooks: string[];
}[] {
  return plugins.map((p) => ({
    name: p.manifest.name,
    version: p.manifest.version,
    hooks: [...p.hooks.keys()],
  }));
}
