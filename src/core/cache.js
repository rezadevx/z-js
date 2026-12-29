/**
 * Small in-memory utilities: TTL cache, bounded dedupe set and a serial queue.
 * All of them are dependency-free and safe to use on hot update paths.
 */

import { sleep } from './errors.js';

/**
 * Key/value cache with optional per-entry TTL.
 * Entries expire lazily (on read) and can be pruned in bulk.
 */
export class TtlCache {
  /** @param {{ max?: number, defaultTtlMs?: number }} [options] */
  constructor(options = {}) {
    this.max = options.max ?? 5000;
    this.defaultTtlMs = options.defaultTtlMs ?? 0;
    /** @type {Map<string|number, { value: any, until: number }>} */
    this._map = new Map();
    /** In-flight getOrSet factories, so concurrent misses share one call. */
    this._inflight = new Map();
  }

  get size() {
    return this._map.size;
  }

  /** @returns {any|undefined} */
  get(key) {
    const entry = this._map.get(key);
    if (!entry) return undefined;
    if (entry.until && entry.until <= Date.now()) {
      this._map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  has(key) {
    return this.get(key) !== undefined;
  }

  /**
   * @param {string|number} key
   * @param {any} value
   * @param {number} [ttlMs]  0 = use default, -1 = no expiry
   */
  set(key, value, ttlMs) {
    const ttl = ttlMs === undefined ? this.defaultTtlMs : ttlMs;
    const until = ttl > 0 ? Date.now() + ttl : 0;
    if (this._map.has(key)) this._map.delete(key);
    this._map.set(key, { value, until });
    if (this._map.size > this.max) {
      const oldest = this._map.keys().next().value;
      this._map.delete(oldest);
    }
    return value;
  }

  /**
   * Get or create with a factory (sync or async). Concurrent misses for
   * the same key share a single factory invocation.
   */
  async getOrSet(key, factory, ttlMs) {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    const pending = this._inflight.get(key);
    if (pending) return pending;
    const promise = (async () => {
      try {
        const value = await factory();
        this.set(key, value, ttlMs);
        return value;
      } finally {
        this._inflight.delete(key);
      }
    })();
    this._inflight.set(key, promise);
    return promise;
  }

  delete(key) {
    return this._map.delete(key);
  }

  clear() {
    this._map.clear();
  }

  /** Remove every expired entry. Returns how many were removed. */
  prune() {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this._map) {
      if (entry.until && entry.until <= now) {
        this._map.delete(key);
        removed++;
      }
    }
    return removed;
  }
}

/**
 * Bounded set used to suppress duplicate updates.
 *
 * Telegram may deliver the same update twice (live update + difference
 * catch-up). Calling {@link seen} with the same key twice returns `true`
 * the second time.
 */
export class DedupeSet {
  /**
   * @param {number} [limit=5000] Maximum remembered keys.
   * @param {number} [ttlMs=0] Optional expiry per key (0 = keep until evicted).
   */
  constructor(limit = 5000, ttlMs = 0) {
    this.limit = limit;
    this.ttlMs = ttlMs;
    /** @type {Map<string, number>} key -> expiresAt (0 = never) */
    this._map = new Map();
  }

  get size() {
    return this._map.size;
  }

  /**
   * Remember a key. Returns `true` when the key was already present
   * (i.e. the update is a duplicate).
   */
  seen(key) {
    const now = Date.now();
    const until = this._map.get(key);
    if (until !== undefined && (until === 0 || until > now)) return true;
    if (until !== undefined) this._map.delete(key);
    this._map.set(key, this.ttlMs ? now + this.ttlMs : 0);
    if (this._map.size > this.limit) {
      const oldest = this._map.keys().next().value;
      this._map.delete(oldest);
    }
    return false;
  }

  has(key) {
    return this._map.has(key);
  }

  delete(key) {
    return this._map.delete(key);
  }

  clear() {
    this._map.clear();
  }
}

/**
 * Serial queue: runs async tasks strictly one after another.
 * A failing task does not break the chain (the error is re-thrown to its caller).
 */
export class SerialQueue {
  constructor() {
    this._tail = Promise.resolve();
  }

  /** Execute `fn` after every previously queued task settled. */
  run(fn) {
    const result = this._tail.then(fn, fn);
    this._tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

/**
 * Very small token bucket used as a per-chat rate limiter.
 * `take(key)` returns `false` when the bucket is empty.
 */
export class RateLimiter {
  /**
   * @param {{ limit: number, windowMs: number, maxKeys?: number }} options
   */
  constructor({ limit, windowMs, maxKeys = 10000 }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    /** @type {Map<string|number, { count: number, resetAt: number }>} */
    this._buckets = new Map();
  }

  take(key, cost = 1) {
    const now = Date.now();
    let bucket = this._buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + this.windowMs };
      this._buckets.set(key, bucket);
      if (this._buckets.size > this.maxKeys) {
        this._buckets.delete(this._buckets.keys().next().value);
      }
    }
    if (bucket.count + cost > this.limit) return false;
    bucket.count += cost;
    return true;
  }

  /** Milliseconds until the bucket for `key` resets (0 when unused). */
  retryAfter(key) {
    const bucket = this._buckets.get(key);
    if (!bucket) return 0;
    return Math.max(0, bucket.resetAt - Date.now());
  }

  reset(key) {
    if (key === undefined) this._buckets.clear();
    else this._buckets.delete(key);
  }
}

/**
 * Execute an async producer for every item with a fixed delay in between,
 * collecting results. Aborts when `signal.aborted` becomes true.
 *
 * @template T, R
 * @param {T[]} items
 * @param {(item: T, index: number) => Promise<R>} fn
 * @param {{ delayMs?: number, signal?: AbortSignal, onError?: (err: unknown, item: T) => void }} [options]
 * @returns {Promise<Array<R | undefined>>}
 */
export async function eachSeries(items, fn, options = {}) {
  const { delayMs = 0, signal, onError } = options;
  const out = [];
  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) break;
    try {
      out.push(await fn(items[i], i));
    } catch (err) {
      if (onError) onError(err, items[i]);
      else throw err;
      out.push(undefined);
    }
    if (delayMs > 0 && i < items.length - 1) await sleep(delayMs);
  }
  return out;
}
