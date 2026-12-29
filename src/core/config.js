/**
 * Configuration loader.
 *
 * z-js reads its configuration from environment variables. To keep the
 * dependency footprint at zero for this module, a minimal `.env` parser is
 * included instead of pulling in `dotenv`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from './errors.js';

/**
 * Parse the content of a `.env` file.
 *
 * Supports comments (`#`), blank lines, `export KEY=VALUE`, single/double
 * quotes and inline comments after an unquoted value.
 *
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseEnv(content) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const rawLine of String(content).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const hash = value.indexOf(' #');
      if (hash !== -1) value = value.slice(0, hash).trim();
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load a `.env` file into `process.env` (existing variables win unless
 * `override` is set). Missing files are ignored.
 *
 * @param {string} [file='.env']
 * @param {{ override?: boolean, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Record<string, string>} The parsed entries.
 */
export function loadDotEnv(file = '.env', options = {}) {
  const env = options.env || process.env;
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) return {};
  const parsed = parseEnv(fs.readFileSync(resolved, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (options.override || env[key] === undefined) env[key] = value;
  }
  return parsed;
}

function parseList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value)
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseIdList(value) {
  return parseList(value)
    .map((s) => Number(s))
    .filter((n) => Number.isSafeInteger(n) && n !== 0);
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function parseIntSafe(value, fallback) {
  const n = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * @typedef {object} ZConfig
 * @property {number} apiId
 * @property {string} apiHash
 * @property {string} botToken
 * @property {number} ownerId
 * @property {number[]} sudoers
 * @property {string} storageDir
 * @property {string} sessionFile
 * @property {string} sessionStore
 * @property {string|string[]} prefix
 * @property {string} logLevel
 * @property {string} defaultChatId
 */

/**
 * Build a configuration object from `process.env` (plus optional overrides).
 *
 * Recognised variables:
 * `API_ID`, `API_HASH`, `BOT_TOKEN`, `OWNER_ID`, `SUDOERS`,
 * `STORAGE_DIR`, `SESSION_STORE`, `PREFIX`, `LOG_LEVEL`, `DEFAULT_CHAT_ID`.
 *
 * @param {Record<string, any>} [overrides]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ZConfig}
 */
export function loadConfig(overrides = {}, env = process.env) {
  const apiId = overrides.apiId ?? parseIntSafe(env.API_ID, 0);
  const apiHash = overrides.apiHash ?? (env.API_HASH || '');
  const storageDir = overrides.storageDir ?? (env.STORAGE_DIR || './storage');
  const rawPrefix = overrides.prefix ?? env.PREFIX ?? '.';
  const prefix = Array.isArray(rawPrefix) ? rawPrefix : [...String(rawPrefix)];

  /** @type {ZConfig} */
  const cfg = {
    apiId,
    apiHash,
    botToken: overrides.botToken ?? (env.BOT_TOKEN || ''),
    ownerId: overrides.ownerId ?? parseIntSafe(env.OWNER_ID, 0),
    sudoers: overrides.sudoers ?? parseIdList(env.SUDOERS),
    storageDir,
    sessionFile: overrides.sessionFile ?? path.join(storageDir, 'main.session'),
    sessionStore: overrides.sessionStore ?? env.SESSION_STORE ?? path.join(storageDir, 'sessions.json'),
    prefix,
    logLevel: overrides.logLevel ?? (env.LOG_LEVEL || 'info'),
    defaultChatId: overrides.defaultChatId ?? (env.DEFAULT_CHAT_ID || ''),
  };

  if (!cfg.apiId) throw new ConfigError('API_ID is missing or not a number');
  if (!cfg.apiHash) throw new ConfigError('API_HASH is missing');
  if (!cfg.prefix.length) throw new ConfigError('PREFIX must contain at least one character');
  return cfg;
}

/**
 * Validate that `cfg` has everything required to start something.
 *
 * @param {Partial<ZConfig>} cfg
 * @param {Array<'apiId'|'apiHash'|'botToken'|'ownerId'>} [required]
 */
export function assertConfig(cfg, required = ['apiId', 'apiHash']) {
  for (const key of required) {
    const value = cfg[key];
    if (value === undefined || value === null || value === '' || value === 0) {
      throw new ConfigError(`Configuration "${key}" is required`);
    }
  }
  return cfg;
}

/** Parse helpers exported for reuse. */
export const configUtils = { parseList, parseIdList, parseBool, parseIntSafe };
