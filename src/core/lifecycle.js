/**
 * Graceful shutdown: close clients, flush stores, stop schedulers —
 * sequentially, with a per-subject timeout, then exit.
 *
 * @example
 * installGracefulShutdown([client, store, scheduler])
 * // Ctrl+C now flushes the store, destroys the client, exits 0.
 */

import { withTimeout } from './timing.js';
import { createLogger } from './logger.js';

async function closeOne(subject) {
  if (typeof subject === 'function') return subject();
  if (!subject || typeof subject !== 'object') return undefined;
  for (const method of ['stop', 'close', 'flush', 'destroy']) {
    if (typeof subject[method] === 'function') return subject[method]();
  }
  return undefined;
}

/**
 * Close every subject (in order), timing out each after `timeoutMs`.
 * Failures are collected, never thrown. Process exit happens through
 * `opts.exit` (default `process.exit`) unless it is explicitly `null`.
 *
 * @param {Array<any>} subjects clients/stores/schedulers/functions
 * @param {object} [options]
 * @param {number} [options.timeoutMs=10_000] per-subject budget
 * @param {((code: number) => void)|null} [options.exit] injectable for tests
 * @param {object} [options.logger]
 * @returns {Promise<{ closed: number, failed: Array<{ index: number, error: unknown }> }>}
 */
export async function shutdownAll(subjects, options = {}) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const log = options.logger ?? createLogger({ name: 'z-shutdown', level: 'silent' });
  const list = [...(subjects ?? [])];
  const failed = [];
  let closed = 0;
  for (let i = 0; i < list.length; i++) {
    try {
      await withTimeout(closeOne(list[i]), timeoutMs);
      closed++;
    } catch (err) {
      failed.push({ index: i, error: err });
      log.error?.(`shutdown step ${i} failed: ${err?.message ?? err}`);
    }
  }
  const result = { closed, failed };
  if (options.exit !== null) {
    const exit = options.exit ?? ((code) => process.exit(code));
    exit(failed.length ? 1 : 0);
  }
  return result;
}

/**
 * Register SIGINT/SIGTERM handlers that run {@link shutdownAll} once.
 * Re-entry (second Ctrl+C) is ignored so a hung close can't stack runs.
 *
 * @param {Array<any>} subjects
 * @param {object} [options] forwarded to shutdownAll, plus:
 * @param {string[]} [options.signals=['SIGINT','SIGTERM']]
 * @returns {() => void} uninstall function (removes the handlers)
 */
export function installGracefulShutdown(subjects, options = {}) {
  const signals = options.signals ?? ['SIGINT', 'SIGTERM'];
  let running = false;
  const onSignal = () => {
    if (running) return;
    running = true;
    void shutdownAll(subjects, options).catch(() => undefined);
  };
  for (const signal of signals) process.on(signal, onSignal);
  return () => {
    for (const signal of signals) process.off(signal, onSignal);
  };
}
