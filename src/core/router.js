/**
 * Generic update router shared by the bot and userbot routers.
 *
 * Design goals (z-js = fast, no lag, no polling, no timers):
 * - Command lookup is a single `Map` get — O(1) regardless of handler count.
 * - Callback/hears patterns are compiled once at registration, never per update.
 * - Dedupe and rate limiting are opt-in and timer-free (lazy expiry).
 * - A throwing handler is reported to `onError` and never breaks dispatch
 *   of subsequent updates.
 */

import { AccessDeniedError, HandlerError, describeError, shortError } from './errors.js';
import { normalizeCommand, normalizePrefixes, parseCommand } from './command.js';
import { Context } from './context.js';
import { DedupeSet, RateLimiter } from './cache.js';
import { createLogger } from './logger.js';

/** @typedef {(ctx: Context, next: () => Promise<any>) => Promise<any>} Middleware */
/** @typedef {(ctx: Context) => Promise<any>|any} Handler */

/**
 * Split the `(name, [options], handler)` overloads used by registrations.
 * @returns {{ options: object, handler: Handler }}
 */
export function splitRegistration(args) {
  const handler = args[args.length - 1];
  if (typeof handler !== 'function') {
    throw new HandlerError('handler must be a function');
  }
  const options = args.length > 1 && typeof args[0] === 'object' && args[0] !== null ? args[0] : {};
  return { options, handler };
}

/** Onion-model middleware runner: first registered runs outermost. */
export async function runPipeline(ctx, middlewares, handler) {
  let index = -1;
  async function dispatch(i) {
    if (i <= index) throw new HandlerError('next() called multiple times');
    index = i;
    if (i === middlewares.length) return handler(ctx);
    return middlewares[i](ctx, () => dispatch(i + 1));
  }
  return dispatch(0);
}

export class Router {
  /**
   * @param {object} [options]
   * @param {string|string[]} [options.prefixes='.']
   * @param {object} [options.logger]         logger (see core/logger.js)
   * @param {boolean} [options.dedupe=false]  drop duplicate message updates
   * @param {{ limit: number, windowMs: number }} [options.rateLimit]
   *        per-sender command budget (checked before commands only)
   * @param {(err: unknown, ctx: Context) => void|Promise<void>} [options.onError]
   * @param {boolean} [options.replyErrors=false] reply with the short error reason
   */
  constructor(options = {}) {
    this.prefixes = normalizePrefixes(options.prefixes ?? '.');
    this.log = options.logger ?? createLogger({ name: 'z-router', level: 'silent' });
    this._onError = options.onError ?? null;
    this.replyErrors = Boolean(options.replyErrors);
    this._middleware = [];
    /** @type {Map<string, { handler: Handler, middleware: Middleware[] }>} */
    this._commands = new Map();
    /** Primary (non-alias) command names. */
    this._primaries = new Set();
    /** Primary name -> alias names. */
    this._aliasesOf = new Map();
    /** Alias name -> primary name. */
    this._primaryOf = new Map();
    /** Dispatch counters, exposed via {@link Router#stats}. */
    this._stats = { received: 0, handled: 0, ignored: 0, errors: 0 };
    /** @type {Array<{ test: (text: string) => RegExpMatchArray|null, handler: Handler, middleware: Middleware[] }>} */
    this._hears = [];
    this._fallback = null;
    this._dedupe = options.dedupe ? new DedupeSet(5000, 5 * 60_000) : null;
    this._limiter = options.rateLimit
      ? new RateLimiter({ limit: options.rateLimit.limit, windowMs: options.rateLimit.windowMs })
      : null;
  }

  get commandCount() {
    return this._commands.size;
  }

  /**
   * Register global middleware (runs for every matched handler). Chainable.
   * @param {Middleware} middleware
   */
  use(middleware) {
    if (typeof middleware !== 'function') throw new HandlerError('middleware must be a function');
    this._middleware.push(middleware);
    return this;
  }

  /**
   * Register a command handler.
   * Signatures: `command(name, handler)` / `command(name, options, handler)`
   * where options may carry `middleware` and/or `guards` (arrays).
   * @overload
   * @param {string} name
   * @param {Handler} handler
   * @returns {this}
   * @overload
   * @param {string} name
   * @param {object} options
   * @param {Handler} handler
   * @returns {this}
   */
  command(name, ...args) {
    const { options, handler } = splitRegistration(args);
    const key = normalizeCommand(name);
    if (!key) throw new HandlerError(`invalid command name: ${String(name)}`);
    if (this._commands.has(key)) throw new HandlerError(`duplicate command: ${key}`);
    const route = {
      handler,
      middleware: routeMiddleware(options),
      description: options.description ? String(options.description) : null,
    };
    this._commands.set(key, route);
    this._primaries.add(key);
    const aliases = [];
    for (const alias of options.aliases ?? []) {
      const aliasKey = normalizeCommand(alias);
      if (!aliasKey || aliasKey === key) {
        throw new HandlerError(`invalid alias "${String(alias)}" for command "${key}"`);
      }
      if (this._commands.has(aliasKey)) {
        throw new HandlerError(`duplicate command: ${aliasKey} (alias of ${key})`);
      }
      this._commands.set(aliasKey, route);
      this._primaryOf.set(aliasKey, key);
      aliases.push(aliasKey);
    }
    if (aliases.length) this._aliasesOf.set(key, aliases);
    return this;
  }

  /**
   * Register a handler for non-command text.
   * String patterns match the whole trimmed text case-insensitively;
   * RegExp patterns are tested against the raw text (`ctx.match` holds the result).
   * @overload
   * @param {string|RegExp} pattern
   * @param {Handler} handler
   * @returns {this}
   * @overload
   * @param {string|RegExp} pattern
   * @param {object} options
   * @param {Handler} handler
   * @returns {this}
   */
  hears(pattern, ...args) {
    const { options, handler } = splitRegistration(args);
    const test = pattern instanceof RegExp
      ? (text) => {
          pattern.lastIndex = 0; // guard against stateful /g regexps
          return text.match(pattern);
        }
      : (text) => (text.trim().toLowerCase() === String(pattern).trim().toLowerCase() ? [text] : null);
    this._hears.push({ test, handler, middleware: routeMiddleware(options) });
    return this;
  }

  /**
   * Handler for messages that matched no command/hears. Chainable.
   * @param {Handler} handler
   */
  fallback(handler) {
    if (typeof handler !== 'function') throw new HandlerError('fallback handler must be a function');
    this._fallback = handler;
    return this;
  }

  /** @returns {string[]} registered primary command names (aliases excluded), sorted */
  commands() {
    return [...this._primaries].sort();
  }

  /** @returns {string[]} every dispatchable name, aliases included, sorted */
  allCommandNames() {
    return [...this._commands.keys()].sort();
  }

  /**
   * Dispatch counters snapshot.
   * @returns {{ received: number, handled: number, ignored: number,
   *   errors: number, commands: number }}
   */
  stats() {
    return { ...this._stats, commands: this._commands.size };
  }

  hasCommand(name) {
    return this._commands.has(normalizeCommand(name));
  }

  /**
   * Metadata for a command (aliases resolve to their primary).
   * @param {string} name
   * @returns {{ name: string, description: string|null, aliases: string[] } | null}
   */
  commandInfo(name) {
    const key = normalizeCommand(name);
    const route = this._commands.get(key);
    if (!route) return null;
    const primary = this._primaryOf.get(key) ?? key;
    return {
      name: primary,
      description: route.description,
      aliases: [...(this._aliasesOf.get(primary) ?? [])],
    };
  }

  /**
   * Dispatch one message update. Returns `true` when the update was
   * consumed (matched, deduped, or rate-limited), `false` when ignored.
   * Never throws for handler errors — those go to `onError`.
   *
   * Subclasses may override {@link _acceptMessage} to pre-filter senders.
   * @param {any} client  z-js Client wrapper or a raw/compatible client
   * @param {any} message mtcute Message or compatible object
   */
  async handleMessage(client, message) {
    this._stats.received++;
    const handled = await this._handleMessageInner(client, message);
    if (handled) this._stats.handled++;
    else this._stats.ignored++;
    return handled;
  }

  async _handleMessageInner(client, message) {
    const text = message?.text ?? message?.message;
    if (typeof text !== 'string' || !text) return false;

    const ctx = new Context({ client, kind: 'message', router: this, message });
    if (this._dedupe && message.id !== undefined && message.id !== null) {
      if (this._dedupe.seen(`${ctx.chatId}:${message.id}`)) return true;
    }
    if (!this._acceptMessage(ctx)) return false;

    const parsed = parseCommand(text, this.prefixes);
    if (parsed) {
      ctx.parsed = parsed;
      const route = this._commands.get(parsed.command);
      if (!route) return this._runFallback(ctx);
      if (this._limiter && ctx.senderId !== undefined) {
        if (!this._limiter.take(ctx.senderId)) {
          this.log.debug?.(`rate limited sender ${ctx.senderId} command ${parsed.command}`);
          return true;
        }
      }
      return this._run(ctx, route.middleware, route.handler);
    }

    for (const route of this._hears) {
      const match = route.test(text);
      if (match) {
        ctx.match = match;
        return this._run(ctx, route.middleware, route.handler);
      }
    }
    return this._runFallback(ctx);
  }

  /** Pre-filter hook. Default accepts everything. */
  _acceptMessage(_ctx) {
    return true;
  }

  async _runFallback(ctx) {
    if (this._fallback) return this._run(ctx, [], this._fallback);
    // Even without a fallback handler, global middleware must see the
    // update: intercepting middleware (e.g. conversations) consumes
    // plain-text messages here. `true` means "consumed by middleware";
    // `false` means it reached the end of the chain untouched.
    let reachedEnd = false;
    await this._run(ctx, [], async () => {
      reachedEnd = true;
    });
    return !reachedEnd;
  }

  /** Run global + route middleware around `handler`; contain errors. */
  async _run(ctx, routeMiddlewareList, handler) {
    try {
      await runPipeline(ctx, [...this._middleware, ...routeMiddlewareList], handler);
    } catch (err) {
      await this._reportError(err, ctx);
    }
    return true;
  }

  async _reportError(err, ctx) {
    this._stats.errors++;
    const d = describeError(err);
    this.log.error?.(`handler error (${ctx.kind}${ctx.command ? ':' + ctx.command : ''}): ${d.description}`);
    try {
      if (this._onError) await this._onError(err, ctx);
      else if (this.replyErrors && ctx.kind === 'message') {
        await ctx.reply(err instanceof AccessDeniedError ? '⛔ Access denied' : `⚠️ ${shortError(err)}`);
      }
    } catch (reportErr) {
      this.log.error?.(`error reporter failed: ${describeError(reportErr).description}`);
    }
  }

  /**
   * Wire this router onto a raw mtcute-style client exposing
   * `onNewMessage` (an emitter with `.on(fn)` or a subscribe function).
   * The z-js {@link Client#attach} is preferred; this is the fallback.
   * @returns {this}
   */
  attachTo(client) {
    const raw = client?.raw ?? client;
    const emitter = raw?.onNewMessage;
    if (!emitter) throw new HandlerError('attachTo: client has no onNewMessage emitter');
    const handler = (msg) => {
      void this.handleMessage(client, msg);
    };
    if (typeof emitter.on === 'function') emitter.on(handler);
    else if (typeof emitter === 'function') emitter(handler);
    else throw new HandlerError('attachTo: unsupported onNewMessage emitter shape');
    return this;
  }
}

/**
 * @param {object} options registration options
 * @returns {Middleware[]}
 */
export function routeMiddleware(options) {
  const out = [];
  if (Array.isArray(options?.guards)) out.push(...options.guards);
  if (Array.isArray(options?.middleware)) out.push(...options.middleware);
  if (typeof options?.guard === 'function') out.push(options.guard);
  return out;
}
