/**
 * Broadcast: send the same text (or per-target text) to many chats with
 * pacing, flood-wait backoff, progress reporting, and cancellation.
 *
 * Works with z-js {@link Client} (`send`), a raw mtcute client
 * (`sendText`), and plain test doubles exposing either method.
 */

import { floodWaitSeconds, sleep, describeError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';

/**
 * @typedef {object} BroadcastStats
 * @property {number} total
 * @property {number} sent
 * @property {number} failed
 * @property {number} skipped
 * @property {Array<{ target: any, error: unknown }>} failures
 */

function sendWith(client, target, text, opts) {
  if (typeof client?.send === 'function') return client.send(target, text, opts);
  if (typeof client?.sendText === 'function') return client.sendText(target, text, opts);
  throw new Error('broadcast: client exposes neither send() nor sendText()');
}

/**
 * Send `text` to every target, sequentially, with a delay between sends.
 * A flood-wait error on one target is retried once after the mandated
 * wait; other errors are recorded and iteration continues.
 *
 * @param {any} client
 * @param {Array<any>} targets            chat ids / usernames / 'me'
 * @param {string|((target: any, index: number) => string)} text
 * @param {object} [opts]
 * @param {number} [opts.delayMs=0]            pause between sends
 * @param {string} [opts.parseMode]            forwarded to the client ('html'|'plain')
 * @param {any} [opts.keyboard]                forwarded to the client
 * @param {?AbortSignal} [opts.signal]         abort stops the loop (rest = skipped)
 * @param {(info: { index: number, target: any, ok: boolean, error?: unknown }) => void} [opts.onProgress]
 * @param {object} [opts.logger]
 * @returns {Promise<BroadcastStats>}
 */
export async function broadcast(client, targets, text, opts = {}) {
  const list = [...(targets ?? [])];
  const log = opts.logger ?? null;
  /** @type {BroadcastStats} */
  const stats = { total: list.length, sent: 0, failed: 0, skipped: 0, failures: [] };
  const sendOpts = {};
  if (opts.parseMode !== undefined) sendOpts.parseMode = opts.parseMode;
  if (opts.keyboard !== undefined) sendOpts.keyboard = opts.keyboard;

  for (let i = 0; i < list.length; i++) {
    const target = list[i];
    if (opts.signal?.aborted) {
      stats.skipped = list.length - i;
      break;
    }
    const body = typeof text === 'function' ? text(target, i) : text;
    try {
      await sendWith(client, target, body, sendOpts);
      stats.sent++;
      opts.onProgress?.({ index: i, target, ok: true });
    } catch (err) {
      const flood = floodWaitSeconds(err);
      if (flood !== null && !opts.signal?.aborted) {
        log?.warn?.(`flood wait ${flood}s on ${String(target)}; waiting and retrying once`);
        await sleep((flood + 1) * 1000);
        try {
          await sendWith(client, target, body, sendOpts);
          stats.sent++;
          opts.onProgress?.({ index: i, target, ok: true });
        } catch (retryErr) {
          stats.failed++;
          stats.failures.push({ target, error: retryErr });
          opts.onProgress?.({ index: i, target, ok: false, error: retryErr });
        }
      } else {
        stats.failed++;
        stats.failures.push({ target, error: err });
        opts.onProgress?.({ index: i, target, ok: false, error: err });
        log?.warn?.(`broadcast to ${String(target)} failed: ${describeError(err).description}`);
      }
    }
    if (opts.delayMs > 0 && i < list.length - 1 && !opts.signal?.aborted) {
      await sleep(opts.delayMs);
    }
  }
  return stats;
}

/**
 * Cancellable broadcast job. Thin wrapper over {@link broadcast} with an
 * internal AbortController: `await job.start()`, `job.cancel()` anytime.
 */
export class BroadcastJob {
  /**
   * @param {any} client
   * @param {Array<any>} targets
   * @param {string|((target: any, index: number) => string)} text
   * @param {object} [opts] same options as {@link broadcast}; its
   *        `signal`, when given, is linked to the job's own controller
   */
  constructor(client, targets, text, opts = {}) {
    this.client = client;
    this.targets = [...(targets ?? [])];
    this.text = text;
    this.opts = opts;
    this._controller = new AbortController();
    this._external = opts.signal ?? null;
    if (this._external) {
      if (this._external.aborted) this._controller.abort();
      else this._external.addEventListener?.('abort', () => this._controller.abort(), { once: true });
    }
    this.log = opts.logger ?? createLogger({ name: 'z-broadcast', level: 'silent' });
    /** @type {BroadcastStats|null} */
    this.stats = null;
    this._promise = null;
  }

  get cancelled() {
    return this._controller.signal.aborted;
  }

  get running() {
    return this._promise !== null;
  }

  cancel() {
    this._controller.abort();
  }

  /**
   * Run the broadcast. Idempotent: repeated calls return the same promise.
   * @returns {Promise<BroadcastStats>}
   */
  start() {
    if (!this._promise) {
      this._promise = broadcast(this.client, this.targets, this.text, {
        ...this.opts,
        signal: this._controller.signal,
        logger: this.log,
      }).then((stats) => {
        this.stats = stats;
        return stats;
      });
    }
    return this._promise;
  }
}
