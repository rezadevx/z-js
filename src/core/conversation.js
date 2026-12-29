/**
 * Multi-step conversations (wizards) on top of any z-js router.
 *
 * A conversation is a sequence of step handlers owned by one
 * `chatId:senderId` pair. While active, that sender's messages are
 * routed to the current step instead of normal commands.
 *
 * Usage — register the middleware FIRST so it can intercept before
 * command handlers run:
 *
 * ```js
 * const conv = new ConversationManager()
 * router.use(conv.middleware())
 *
 * router.command('setup', async (ctx) => {
 *   await conv.start(ctx, [
 *     async (ctx, c) => { await ctx.reply('Your name?'); return c.next() },
 *     async (ctx, c) => { c.data.name = ctx.text; await ctx.reply('City?'); return c.next() },
 *     async (ctx, c) => { c.data.city = ctx.text; return c.done() },
 *   ], { onDone: async (ctx, data) => ctx.reply(`Hi ${data.name} from ${data.city}`) })
 * })
 * ```
 *
 * Expiry is lazy (no background timers): a conversation past its
 * timeout is dropped the next time any message from that peer arrives,
 * or explicitly via {@link ConversationManager#sweep}.
 */

import { HandlerError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 5 * 60_000;

function keyOf(ctx) {
  if (ctx?.chatId === undefined || ctx?.senderId === undefined) return null;
  return `${ctx.chatId}:${ctx.senderId}`;
}

export class ConversationManager {
  /**
   * @param {object} [options]
   * @param {number} [options.defaultTimeoutMs=300000]
   * @param {string[]} [options.cancelWords=['cancel','/cancel','batal']]
   * @param {(ctx: any, data: object) => Promise<void>|void} [options.onTimeout]
   *        called when a conversation expires (with a synthetic ctx of
   *        the triggering message when expiry is detected lazily)
   */
  constructor(options = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cancelWords = new Set(
      (options.cancelWords ?? ['cancel', '/cancel', 'batal']).map((w) => String(w).toLowerCase()),
    );
    this._onTimeout = options.onTimeout ?? null;
    /** @type {Map<string, object>} */
    this._active = new Map();
  }

  get size() {
    return this._active.size;
  }

  has(ctx) {
    const key = keyOf(ctx);
    return key !== null && this._active.has(key);
  }

  /** Drop the conversation for `ctx` (if any). Returns whether one existed. */
  cancel(ctx) {
    const key = keyOf(ctx);
    if (key === null) return false;
    return this._active.delete(key);
  }

  /** Remove every conversation (e.g. on shutdown). */
  clear() {
    this._active.clear();
  }

  /**
   * Drop all expired conversations, invoking `onTimeout` for each.
   * @returns {number} how many expired
   */
  sweep() {
    const now = Date.now();
    let removed = 0;
    for (const [key, conv] of [...this._active]) {
      if (conv.expiresAt && conv.expiresAt <= now) {
        this._active.delete(key);
        removed++;
        this._onTimeout?.(conv.ctx, conv.data);
      }
    }
    return removed;
  }

  _isExpired(conv) {
    return conv.expiresAt !== 0 && conv.expiresAt <= Date.now();
  }

  /**
   * Start a conversation for the sender of `ctx` and run its first step.
   * Starting replaces any conversation already active for that peer.
   *
   * Step handlers receive `(ctx, conv)` where `conv` exposes:
   * - `conv.data`     scratch object shared across steps
   * - `conv.step`     current step index (0-based)
   * - `conv.next()`   advance to the next step (ends after the last one)
   * - `conv.stay()`   re-run the same step on the next message
   * - `conv.done(v?)` finish successfully (`onDone` receives `conv.data`)
   * - `conv.cancel()` abort (`onCancel` receives `conv.data`)
   * Return one of those results (or a promise of it); a plain
   * `undefined` return is treated as `stay()`.
   *
   * @param {any} ctx router context of the triggering message
   * @param {Array<(ctx: any, conv: object) => Promise<any>|any>} steps
   * @param {object} [options]
   * @param {number} [options.timeoutMs]
   * @param {object} [options.data] initial `conv.data`
   * @param {(ctx: any, data: object) => Promise<void>|void} [options.onDone]
   * @param {(ctx: any, data: object) => Promise<void>|void} [options.onCancel]
   * @returns {Promise<object>} the conversation record
   */
  async start(ctx, steps, options = {}) {
    const key = keyOf(ctx);
    if (key === null) throw new HandlerError('ConversationManager.start: ctx needs chatId and senderId');
    if (!Array.isArray(steps) || !steps.length) throw new HandlerError('ConversationManager.start: steps must be a non-empty array');
    for (const step of steps) {
      if (typeof step !== 'function') throw new HandlerError('ConversationManager.start: every step must be a function');
    }
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const conv = {
      key,
      ctx,
      steps,
      step: 0,
      data: options.data ?? {},
      expiresAt: timeoutMs > 0 ? Date.now() + timeoutMs : 0,
      timeoutMs,
      onDone: options.onDone ?? null,
      onCancel: options.onCancel ?? null,
      finished: false,
    };
    this._active.set(key, conv);
    await this._runStep(ctx, conv, true);
    return conv;
  }

  /** Flow-control helpers handed to step handlers. */
  _api(conv) {
    return {
      data: conv.data,
      get step() { return conv.step; },
      next: () => ({ action: 'next' }),
      stay: () => ({ action: 'stay' }),
      done: (value) => ({ action: 'done', value }),
      cancel: () => ({ action: 'cancel' }),
    };
  }

  async _runStep(ctx, conv, isFirst = false) {
    const stepFn = conv.steps[conv.step];
    if (!stepFn) {
      await this._finish(ctx, conv, 'done');
      return;
    }
    if (conv.timeoutMs > 0) conv.expiresAt = Date.now() + conv.timeoutMs;
    const result = await stepFn(ctx, this._api(conv));
    if (conv.finished) return;
    const action = result?.action ?? 'stay';
    if (action === 'done') await this._finish(ctx, conv, 'done', result);
    else if (action === 'cancel') await this._finish(ctx, conv, 'cancel', result);
    else if (action === 'next') {
      conv.step++;
      if (conv.step >= conv.steps.length) await this._finish(ctx, conv, 'done');
    }
    // 'stay' (or undefined): keep waiting at the same step.
    void isFirst;
  }

  async _finish(ctx, conv, how, result) {
    conv.finished = true;
    if (result && 'value' in result && result.value !== undefined) conv.data.result = result.value;
    this._active.delete(conv.key);
    const hook = how === 'done' ? conv.onDone : conv.onCancel;
    if (hook) await hook(ctx, conv.data);
  }

  /**
   * Try to route `ctx` into the active conversation for its sender.
   * Returns `true` when the message was consumed (a step ran, the
   * conversation was cancelled by keyword, or it expired).
   * @param {any} ctx
   */
  async handle(ctx) {
    const key = keyOf(ctx);
    if (key === null) return false;
    const conv = this._active.get(key);
    if (!conv) return false;
    if (this._isExpired(conv)) {
      this._active.delete(key);
      this._onTimeout?.(ctx, conv.data);
      return false; // let normal routing take this message
    }
    const text = String(ctx.text ?? '').trim().toLowerCase();
    if (this.cancelWords.has(text)) {
      await this._finish(ctx, conv, 'cancel');
      return true;
    }
    await this._runStep(ctx, conv);
    return true;
  }

  /**
   * Router middleware that diverts messages into active conversations.
   * Register it before command routes take effect (router.use runs
   * outermost-first, so register it first).
   * @returns {(ctx: any, next: () => Promise<any>) => Promise<any>}
   */
  middleware() {
    return async (ctx, next) => {
      if (await this.handle(ctx)) return ctx;
      return next();
    };
  }
}
