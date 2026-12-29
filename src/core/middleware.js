/**
 * Ready-made router middleware: update tracing, error recovery, and
 * slow-handler timing. All are plain `(ctx, next)` functions usable via
 * `router.use(...)` or per-route `middleware`/`guards` options.
 */

import { describeError, shortError } from './errors.js';
import { createLogger } from './logger.js';

function summarize(ctx) {
  const cmd = ctx.command ? ` cmd=${ctx.command}` : '';
  return `${ctx.kind} chat=${ctx.chatId ?? '-'} sender=${ctx.senderId ?? '-'}${cmd}`;
}

/**
 * Log every update that reaches the middleware chain, and how long the
 * rest of the chain took.
 *
 * @param {object} [options]
 * @param {object} [options.logger]
 * @param {'debug'|'info'} [options.level='debug']
 * @returns {Function} middleware
 */
export function traceMiddleware(options = {}) {
  const log = options.logger ?? createLogger({ name: 'z-trace' });
  const level = options.level ?? 'debug';
  return async function trace(ctx, next) {
    const t0 = Date.now();
    log[level]?.(`→ ${summarize(ctx)}`);
    try {
      return await next();
    } finally {
      log[level]?.(`← ${summarize(ctx)} (${Date.now() - t0}ms)`);
    }
  };
}

/**
 * Catch downstream errors, report them, and (optionally) reply with the
 * short reason instead of letting them reach the router's onError.
 *
 * @param {object} [options]
 * @param {(err: unknown, ctx: any) => void|Promise<void>} [options.onError]
 * @param {boolean} [options.reply=true]
 * @param {string} [options.prefix='⚠️ ']
 * @param {object} [options.logger]
 * @returns {Function} middleware
 */
export function recoverMiddleware(options = {}) {
  const log = options.logger ?? createLogger({ name: 'z-recover', level: 'silent' });
  return async function recover(ctx, next) {
    try {
      return await next();
    } catch (err) {
      log.error?.(`recovered: ${describeError(err).description}`);
      try {
        await options.onError?.(err, ctx);
      } catch (reportErr) {
        log.error?.(`recover reporter failed: ${describeError(reportErr).description}`);
      }
      if (options.reply !== false && ctx.kind === 'message') {
        await ctx.reply(`${options.prefix ?? '⚠️ '}${shortError(err)}`).catch(() => undefined);
      }
      return undefined;
    }
  };
}

/**
 * Warn when a handler takes longer than `slowMs`.
 *
 * @param {object} [options]
 * @param {number} [options.slowMs=1000]
 * @param {object} [options.logger]
 * @returns {Function} middleware
 */
export function timingMiddleware(options = {}) {
  const slowMs = options.slowMs ?? 1000;
  const log = options.logger ?? createLogger({ name: 'z-timing', level: 'silent' });
  return async function timing(ctx, next) {
    const t0 = Date.now();
    try {
      return await next();
    } finally {
      const took = Date.now() - t0;
      if (took > slowMs) {
        log.warn?.(`slow handler ${summarize(ctx)} took ${took}ms (budget ${slowMs}ms)`);
      }
    }
  };
}
