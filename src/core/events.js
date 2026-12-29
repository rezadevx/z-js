/**
 * Minimal synchronous event emitter — no dependency on `node:events`
 * semantics you don't need, and listeners can be removed with the
 * unsubscribe function returned by {@link Emitter#on}.
 *
 * Listener errors propagate to the emitter's caller (like Node), so
 * failures are never silently swallowed.
 */
export class Emitter {
  constructor() {
    /** @type {Map<string, Set<Function>>} */
    this._listeners = new Map();
  }

  /**
   * Subscribe. Returns an unsubscribe function.
   * @param {string} event
   * @param {(...args: any[]) => void} fn
   */
  on(event, fn) {
    if (typeof fn !== 'function') throw new TypeError('listener must be a function');
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(fn);
    return () => this.off(event, fn);
  }

  /**
   * Subscribe once; the listener is removed before it runs.
   * @param {string} event
   * @param {(...args: any[]) => void} fn
   */
  once(event, fn) {
    const wrap = (...args) => {
      this.off(event, wrap);
      fn(...args);
    };
    return this.on(event, wrap);
  }

  /**
   * Remove one listener, or every listener for `event` when `fn` is omitted.
   * @param {string} event
   * @param {Function} [fn]
   */
  off(event, fn) {
    const set = this._listeners.get(event);
    if (!set) return this;
    if (!fn) {
      this._listeners.delete(event);
    } else {
      set.delete(fn);
      if (!set.size) this._listeners.delete(event);
    }
    return this;
  }

  /**
   * Invoke listeners in subscription order over a snapshot, so listeners
   * added/removed during dispatch don't corrupt the current run.
   * @returns {boolean} whether any listener ran
   */
  emit(event, ...args) {
    const set = this._listeners.get(event);
    if (!set || !set.size) return false;
    for (const fn of [...set]) fn(...args);
    return true;
  }

  listenerCount(event) {
    return this._listeners.get(event)?.size ?? 0;
  }

  /** Remove every listener (for one event, or all events). */
  clear(event) {
    if (event === undefined) this._listeners.clear();
    else this._listeners.delete(event);
    return this;
  }
}
