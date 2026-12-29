/**
 * Tiny in-process scheduler: one-shot delays, fixed intervals, and
 * at-a-time jobs. No dependency on cron expressions — compose with
 * {@link Scheduler#every} for periodic work.
 *
 * Timers are `unref()`'d by default so a scheduled job never keeps a
 * short-lived script alive; pass `unref: false` for long-running bots.
 * A throwing job is reported to `onError` and never breaks the schedule.
 */

import { HandlerError, describeError } from './errors.js';
import { createLogger } from './logger.js';
import { parseCron } from './cron.js';

export class Scheduler {
  /**
   * @param {object} [options]
   * @param {(err: unknown, task: object) => void} [options.onError]
   * @param {object} [options.logger]
   * @param {boolean} [options.unref=true] don't keep the process alive
   */
  constructor(options = {}) {
    this._onError = options.onError ?? null;
    this.log = options.logger ?? createLogger({ name: 'z-sched', level: 'silent' });
    this._unref = options.unref ?? true;
    /** @type {Map<string|number, object>} */
    this._tasks = new Map();
    this._seq = 0;
  }

  get size() {
    return this._tasks.size;
  }

  /** @returns {string[]} task names/ids, in registration order */
  names() {
    return [...this._tasks.keys()].map(String);
  }

  has(id) {
    return this._tasks.has(id);
  }

  _register(task) {
    const id = task.name ?? ++this._seq;
    if (this._tasks.has(id)) throw new HandlerError(`Scheduler: duplicate task "${id}"`);
    task.id = id;
    this._tasks.set(id, task);
    return id;
  }

  _timer(task, ms, run) {
    const timer = setTimeout(run, ms);
    if (this._unref) timer.unref?.();
    task.timer = timer;
    return timer;
  }

  async _invoke(task) {
    try {
      await task.fn();
    } catch (err) {
      this.log.error?.(`task "${task.id}" failed: ${describeError(err).description}`);
      try {
        await this._onError?.(err, task);
      } catch (reportErr) {
        this.log.error?.(`task error reporter failed: ${describeError(reportErr).description}`);
      }
    }
  }

  /**
   * Run `fn` once after `delayMs`.
   * @param {number} delayMs
   * @param {() => Promise<any>|any} fn
   * @param {string} [name] unique task name (auto-generated when omitted)
   * @returns {string|number} task id (pass to {@link Scheduler#cancel})
   */
  delay(delayMs, fn, name) {
    if (typeof fn !== 'function') throw new HandlerError('Scheduler.delay: fn must be a function');
    const task = { kind: 'delay', fn, name };
    const id = this._register(task);
    this._timer(task, Math.max(0, delayMs), () => {
      this._tasks.delete(id);
      void this._invoke(task);
    });
    return id;
  }

  /**
   * Run `fn` at `when` (Date or ms timestamp). Past times run immediately.
   * @param {Date|number} when
   * @param {() => Promise<any>|any} fn
   * @param {string} [name]
   * @returns {string|number} task id
   */
  at(when, fn, name) {
    const at = when instanceof Date ? when.getTime() : Number(when);
    if (!Number.isFinite(at)) throw new HandlerError('Scheduler.at: invalid date');
    return this.delay(Math.max(0, at - Date.now()), fn, name);
  }

  /**
   * Run `fn` every `intervalMs` until cancelled.
   * @param {number} intervalMs
   * @param {() => Promise<any>|any} fn
   * @param {object} [options]
   * @param {string} [options.name]
   * @param {boolean} [options.runImmediately=false]
   * @returns {string|number} task id
   */
  every(intervalMs, fn, options = {}) {
    if (typeof fn !== 'function') throw new HandlerError('Scheduler.every: fn must be a function');
    if (!(intervalMs > 0)) throw new HandlerError('Scheduler.every: intervalMs must be > 0');
    const task = { kind: 'every', fn, name: options.name, intervalMs };
    const id = this._register(task);
    const tick = () => {
      if (!this._tasks.has(id)) return;
      void this._invoke(task);
      this._timer(task, intervalMs, tick);
    };
    if (options.runImmediately) {
      tick();
    } else {
      this._timer(task, intervalMs, tick);
    }
    return id;
  }

  /**
   * Run `fn` on a cron expression (`minute hour dom month dow`, local time).
   * The next run is computed with {@link parseCron}; after each firing
   * the following occurrence is scheduled. The pending date is exposed
   * as `task.nextDate` on the internal record.
   *
   * @param {string} expr e.g. `'0 9 * * 1-5'`
   * @param {() => Promise<any>|any} fn
   * @param {object} [options]
   * @param {string} [options.name]
   * @returns {string|number} task id
   */
  cron(expr, fn, options = {}) {
    if (typeof fn !== 'function') throw new HandlerError('Scheduler.cron: fn must be a function');
    const parsed = parseCron(expr); // throws HandlerError on bad expressions
    const task = { kind: 'cron', fn, name: options.name, expr: parsed.expr, parsed, nextDate: null };
    const id = this._register(task);
    const schedule = () => {
      if (!this._tasks.has(id)) return;
      const next = parsed.next();
      task.nextDate = next;
      if (!next) return;
      const delay = Math.max(0, next.getTime() - Date.now());
      this._timer(task, delay, () => {
        void this._invoke(task).then(() => schedule());
      });
    };
    schedule();
    return id;
  }

  /** Cancel one task. Returns whether it existed. */
  cancel(id) {
    const task = this._tasks.get(id);
    if (!task) return false;
    if (task.timer) clearTimeout(task.timer);
    this._tasks.delete(id);
    return true;
  }

  /** Cancel every task. */
  stopAll() {
    for (const task of this._tasks.values()) {
      if (task.timer) clearTimeout(task.timer);
    }
    this._tasks.clear();
  }

  /** Alias of {@link stopAll}. */
  clear() {
    this.stopAll();
  }
}
