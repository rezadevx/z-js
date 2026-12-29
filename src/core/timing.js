/**
 * Timing utilities: promise timeouts, debounce, and throttle.
 * All timers are `unref()`'d where safe so they never keep a
 * short-lived process alive.
 */

import { ZError } from './errors.js';

/** Raised by {@link withTimeout} when the deadline passes first. */
export class TimeoutError extends ZError {
  /** @param {number} ms */
  constructor(ms) {
    super(`Operation timed out after ${ms}ms`, 'TIMEOUT');
    this.timeoutMs = ms;
  }
}

/**
 * Race a task (promise or factory) against a deadline.
 * The underlying task is not cancelled (promises can't be), but the
 * returned promise rejects with {@link TimeoutError} at `ms`.
 *
 * @template T
 * @param {Promise<T>|(() => Promise<T>)} task
 * @param {number} ms
 * @returns {Promise<T>}
 */
export async function withTimeout(task, ms) {
  if (!(ms > 0)) throw new TypeError('withTimeout: ms must be > 0');
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
  });
  try {
    return await Promise.race([
      typeof task === 'function' ? task() : task,
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Debounce: collapse a burst of calls into one trailing invocation
 * `waitMs` after the last call (or a leading one with `leading: true`).
 * The wrapper returns a promise that resolves with the invocation
 * result (or `undefined` for suppressed calls).
 *
 * @template {(...args: any[]) => any} F
 * @param {F} fn
 * @param {number} waitMs
 * @param {object} [options]
 * @param {boolean} [options.leading=false]
 * @returns {F & { cancel: () => void, flush: () => Promise<any>, readonly pending: boolean }}
 */
export function debounce(fn, waitMs, options = {}) {
  if (typeof fn !== 'function') throw new TypeError('debounce: fn must be a function');
  const leading = Boolean(options.leading);
  /** @type {any} */
  let timer = null;
  let lastArgs = null;
  let lastThis = null;
  let result;
  let waiters = [];

  const clear = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const invoke = async () => {
    const args = lastArgs;
    const self = lastThis;
    lastArgs = null;
    lastThis = null;
    const pending = waiters;
    waiters = [];
    try {
      result = await fn.apply(self, args ?? []);
      for (const w of pending) w.resolve(result);
    } catch (err) {
      for (const w of pending) w.reject(err);
    }
    return result;
  };

  function debounced(...args) {
    const firstInBurst = timer === null;
    lastArgs = args;
    lastThis = this;
    clear();
    if (leading && firstInBurst) {
      const value = invoke(); // consumes lastArgs immediately
      // Cooldown window: later calls in it schedule one trailing run.
      timer = setTimeout(() => {
        timer = null;
        if (lastArgs !== null) void invoke();
      }, waitMs);
      timer.unref?.();
      return value;
    }
    timer = setTimeout(() => {
      timer = null;
      void invoke();
    }, waitMs);
    timer.unref?.();
    return new Promise((resolve, reject) => {
      waiters.push({ resolve, reject });
    });
  }

  debounced.cancel = () => {
    clear();
    lastArgs = null;
    lastThis = null;
    const pending = waiters;
    waiters = [];
    for (const w of pending) w.resolve(undefined);
  };

  debounced.flush = async () => {
    if (timer === null || lastArgs === null) return result;
    clear();
    return invoke();
  };

  Object.defineProperty(debounced, 'pending', {
    get: () => timer !== null && lastArgs !== null,
  });

  return debounced;
}

/**
 * Throttle: at most one invocation per `intervalMs`. Leading calls run
 * immediately; with `trailing: true` the last suppressed call runs when
 * the window ends.
 *
 * @template {(...args: any[]) => any} F
 * @param {F} fn
 * @param {number} intervalMs
 * @param {object} [options]
 * @param {boolean} [options.leading=true]
 * @param {boolean} [options.trailing=true]
 * @returns {F & { cancel: () => void }}
 */
export function throttle(fn, intervalMs, options = {}) {
  if (typeof fn !== 'function') throw new TypeError('throttle: fn must be a function');
  const leading = options.leading ?? true;
  const trailing = options.trailing ?? true;
  /** @type {any} */
  let timer = null;
  let lastArgs = null;
  let lastThis = null;
  let result;

  const runWindowEnd = () => {
    timer = null;
    if (trailing && lastArgs !== null) {
      const args = lastArgs;
      const self = lastThis;
      lastArgs = null;
      lastThis = null;
      result = fn.apply(self, args);
      return result;
    }
    return undefined;
  };

  async function throttled(...args) {
    if (timer !== null) {
      if (trailing) {
        lastArgs = args;
        lastThis = this;
      }
      return result;
    }
    if (leading) {
      result = await fn.apply(this, args);
      timer = setTimeout(runWindowEnd, intervalMs);
      timer.unref?.();
      return result;
    }
    lastArgs = args;
    lastThis = this;
    timer = setTimeout(runWindowEnd, intervalMs);
    timer.unref?.();
    return result;
  }

  throttled.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    lastArgs = null;
    lastThis = null;
  };

  return throttled;
}
