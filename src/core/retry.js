/**
 * Retry helpers with exponential backoff and jitter.
 * Dependency-free; flood-wait aware through {@link floodWaitSeconds}.
 */

import { sleep, floodWaitSeconds } from './errors.js';

/**
 * Exponential backoff generator. Each {@link Backoff#next} returns the
 * delay for the next attempt, then grows by `factor` up to `maxDelayMs`.
 * Jitter modes: `'full'` (0..delay), `'equal'` (delay/2 + 0..delay/2),
 * `'none'`.
 */
export class Backoff {
  /**
   * @param {object} [options]
   * @param {number} [options.baseDelayMs=200]
   * @param {number} [options.maxDelayMs=30_000]
   * @param {number} [options.factor=2]
   * @param {'full'|'equal'|'none'} [options.jitter='full']
   * @param {() => number} [options.random]  injectable RNG for tests
   */
  constructor(options = {}) {
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? 200);
    this.maxDelayMs = Math.max(this.baseDelayMs, options.maxDelayMs ?? 30_000);
    this.factor = Math.max(1, options.factor ?? 2);
    this.jitter = options.jitter ?? 'full';
    this._random = options.random ?? Math.random;
    this._attempt = 0;
    this._current = this.baseDelayMs;
  }

  /** Delay before the next attempt (0-based growth), then advance. */
  next() {
    const base = Math.min(this._current, this.maxDelayMs);
    this._current = Math.min(this.maxDelayMs, this._current * this.factor);
    this._attempt++;
    if (this.jitter === 'none') return base;
    if (this.jitter === 'equal') return Math.round(base / 2 + this._random() * (base / 2));
    return Math.round(this._random() * base);
  }

  /** How many delays have been handed out so far. */
  get attempt() {
    return this._attempt;
  }

  reset() {
    this._attempt = 0;
    this._current = this.baseDelayMs;
    return this;
  }
}

/**
 * Run `fn` until it succeeds or attempts run out.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {object} [options]
 * @param {number} [options.maxAttempts=4]  total tries, including the first
 * @param {number} [options.baseDelayMs=200]
 * @param {number} [options.maxDelayMs=30_000]
 * @param {number} [options.factor=2]
 * @param {'full'|'equal'|'none'} [options.jitter='full']
 * @param {(err: unknown, attempt: number) => boolean} [options.shouldRetry]
 *        return false to stop immediately (default: retry every error)
 * @param {boolean} [options.respectFloodWait=true]
 *        wait at least the server-mandated flood period when present
 * @param {AbortSignal} [options.signal]
 * @param {(err: unknown, attempt: number, delayMs: number) => void} [options.onRetry]
 * @param {() => number} [options.random]
 * @returns {Promise<T>}
 */
export async function retry(fn, options = {}) {
  const maxAttempts = Math.max(1, options.maxAttempts ?? 4);
  const respectFloodWait = options.respectFloodWait ?? true;
  const backoff = new Backoff({
    baseDelayMs: options.baseDelayMs,
    maxDelayMs: options.maxDelayMs,
    factor: options.factor,
    jitter: options.jitter,
    random: options.random,
  });
  /** @type {any} */
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw lastError ?? options.signal.reason ?? new Error('retry aborted');
    }
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts) throw err;
      if (options.shouldRetry && !options.shouldRetry(err, attempt)) throw err;
      let delay = backoff.next();
      if (respectFloodWait) {
        const flood = floodWaitSeconds(err);
        if (flood !== null) delay = Math.max(delay, (flood + 1) * 1000);
      }
      options.onRetry?.(err, attempt, delay);
      await sleep(delay);
    }
  }
  throw lastError;
}
