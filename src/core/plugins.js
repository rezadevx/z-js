/**
 * Plugin loader: dynamically import `.js` files from a directory (or an
 * explicit file list) and register each plugin against a router/client.
 *
 * A plugin module may export:
 * - a function `(api) => void` (default export or named `register`), or
 * - an object `{ name?, register(api) }` / `{ name?, install(api) }`.
 *
 * The `api` object passed to plugins is whatever the caller provides
 * (typically `{ router, client, config }`). Loading stays explicit —
 * only files you point at are imported.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HandlerError } from './errors.js';

/**
 * Normalise a plugin module into `{ name, register }`.
 * @param {any} mod imported module namespace or plugin object
 * @param {string} fallbackName
 * @returns {{ name: string, register: Function }}
 */
export function normalizePlugin(mod, fallbackName = 'plugin') {
  const candidate = mod?.default ?? mod;
  if (typeof candidate === 'function') {
    return { name: candidate.name || fallbackName, register: candidate };
  }
  if (candidate && typeof candidate === 'object') {
    const register = candidate.register ?? candidate.install ?? candidate.apply ?? mod?.register;
    if (typeof register === 'function') {
      return { name: String(candidate.name ?? mod?.name ?? fallbackName), register };
    }
  }
  if (typeof mod?.register === 'function') {
    return { name: String(mod.name ?? fallbackName), register: mod.register };
  }
  throw new HandlerError(`plugin "${fallbackName}" must export a function or { register() }`);
}

/**
 * Wrap a register function into a standard plugin object.
 * @param {string} name
 * @param {(api: any) => void|Promise<void>} register
 */
export function definePlugin(name, register) {
  if (typeof register !== 'function') throw new HandlerError('definePlugin: register must be a function');
  return { name: String(name), register };
}

/**
 * List importable `.js` files in a directory (sorted, non-recursive).
 * @param {string} dir
 * @returns {Promise<string[]>} absolute file paths
 */
export async function listPluginFiles(dir) {
  const resolved = path.resolve(dir);
  let entries;
  try {
    entries = await fs.readdir(resolved, { withFileTypes: true });
  } catch (err) {
    throw new HandlerError(`loadPlugins: cannot read directory ${resolved}`, err);
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.js') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
    .map((name) => path.join(resolved, name));
}

/**
 * Load and register plugins.
 *
 * @param {string|string[]} target directory path, or explicit file paths
 * @param {any} api passed verbatim to every plugin's register function
 * @param {object} [options]
 * @param {boolean} [options.throwOnError=false]
 *        when false, failures are collected and returned instead of thrown
 * @returns {Promise<{ loaded: string[], failed: Array<{ file: string, error: unknown }> }>}
 */
export async function loadPlugins(target, api, options = {}) {
  const files = Array.isArray(target)
    ? target.map((f) => path.resolve(String(f)))
    : await listPluginFiles(target);
  const loaded = [];
  const failed = [];
  for (const file of files) {
    try {
      const url = pathToFileURL(file).href;
      const mod = await import(url);
      const plugin = normalizePlugin(mod, path.basename(file, path.extname(file)));
      if (loaded.includes(plugin.name)) {
        throw new HandlerError(`duplicate plugin name "${plugin.name}"`);
      }
      await plugin.register(api);
      loaded.push(plugin.name);
    } catch (error) {
      if (options.throwOnError) throw error;
      failed.push({ file, error });
    }
  }
  return { loaded, failed };
}
