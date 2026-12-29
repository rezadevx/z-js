/**
 * Bot router — commands (`/start`), callback buttons, inline queries.
 * Extends the shared core router; adds callback/inline dispatch with the
 * same middleware pipeline and error containment.
 */

import { Router, routeMiddleware, splitRegistration } from '../core/router.js';
import { Context } from '../core/context.js';
import { HandlerError } from '../core/errors.js';

/** @typedef {import('../core/router.js').Handler} Handler */

function compileCallbackPattern(pattern) {
  if (pattern instanceof RegExp) {
    return (data) => {
      pattern.lastIndex = 0;
      return data.match(pattern);
    };
  }
  if (typeof pattern === 'function') {
    return (data) => (pattern(data) ? [data] : null);
  }
  const prefix = String(pattern);
  return (data) => (data.startsWith(prefix) ? [data] : null);
}

export class BotRouter extends Router {
  /**
   * @param {object} [options] forwarded to Router; `prefixes` defaults to `['/']`
   */
  constructor(options = {}) {
    super({ prefixes: ['/'], ...options });
    /**
     * When set (`true` = silent toast, or a string = toast text), callback
     * handlers that never call `ctx.answer()` get an automatic answer
     * after running — Telegram clients stop the loading spinner.
     * @type {boolean|string|null}
     */
    this._autoAnswer = options.autoAnswerCallback ?? null;
    /** @type {Array<{ test: (data: string) => RegExpMatchArray|null, handler: Function, middleware: Function[] }>} */
    this._callbacks = [];
    /** @type {Array<{ handler: Function, middleware: Function[] }>} */
    this._inlineHandlers = [];
  }

  /**
   * Register a callback-query handler.
   * Pattern: string = data prefix, RegExp = tested against the data
   * (`ctx.match` holds the result), function = predicate over the data.
   * Signatures: `onCallback(pattern, handler)` / `onCallback(pattern, options, handler)`.
   * @overload
   * @param {string|RegExp|Function} pattern
   * @param {Handler} handler
   * @returns {this}
   * @overload
   * @param {string|RegExp|Function} pattern
   * @param {object} options
   * @param {Handler} handler
   * @returns {this}
   */
  onCallback(pattern, ...args) {
    const { options, handler } = splitRegistration(args);
    this._callbacks.push({
      test: compileCallbackPattern(pattern),
      handler,
      middleware: routeMiddleware(options),
    });
    return this;
  }

  /**
   * Register an inline-query handler. Handlers run in registration
   * order; the first one handles the query. Answer it with
   * `ctx.answerInline(results)`.
   * Signatures: `onInline(handler)` / `onInline(options, handler)`.
   * @overload
   * @param {Handler} handler
   * @returns {this}
   * @overload
   * @param {object} options
   * @param {Handler} handler
   * @returns {this}
   */
  onInline(...args) {
    const { options, handler } = splitRegistration(args);
    this._inlineHandlers.push({ handler, middleware: routeMiddleware(options) });
    return this;
  }

  get callbackCount() {
    return this._callbacks.length;
  }

  /**
   * Dispatch one callback query. Returns `true` when handled.
   * @param {any} client
   * @param {any} callbackQuery mtcute CallbackQuery or compatible object
   */
  async handleCallback(client, callbackQuery) {
    const ctx = new Context({ client, kind: 'callback', router: this, callback: callbackQuery });
    for (const route of this._callbacks) {
      const match = route.test(ctx.data);
      if (match) {
        ctx.match = match;
        const handled = await this._run(ctx, route.middleware, route.handler);
        if (handled && this._autoAnswer !== null && !ctx._callbackAnswered) {
          await ctx.answer(this._autoAnswer === true ? '' : this._autoAnswer).catch(() => undefined);
        }
        return handled;
      }
    }
    return false;
  }

  /**
   * Dispatch one inline query to the first registered handler.
   * @param {any} client
   * @param {any} inlineQuery mtcute InlineQuery or compatible object
   */
  async handleInline(client, inlineQuery) {
    const route = this._inlineHandlers[0];
    if (!route) return false;
    const ctx = new Context({ client, kind: 'inline', router: this, query: inlineQuery });
    return this._run(ctx, route.middleware, route.handler);
  }
}
