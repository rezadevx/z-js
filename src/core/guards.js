/**
 * Authorization / routing guards. Each guard is ordinary middleware:
 * `(ctx, next) => Promise<void>`, throwing {@link AccessDeniedError}
 * to stop the chain.
 */

import { AccessDeniedError } from './errors.js';
import { RateLimiter } from './cache.js';

/**
 * @param {Iterable<number>} ids
 * @returns {Set<number>}
 */
export function idSet(ids = []) {
  const out = new Set();
  for (const id of ids ?? []) {
    const n = Number(id);
    if (Number.isSafeInteger(n) && n !== 0) out.add(n);
  }
  return out;
}

/**
 * Whether the sender of `ctx` is in `ids`.
 * @param {import('./context.js').Context} ctx
 * @param {Set<number>|Iterable<number>} ids
 */
export function isPrivileged(ctx, ids) {
  if (ctx?.senderId === undefined || ctx?.senderId === null) return false;
  const set = ids instanceof Set ? ids : idSet(ids);
  return set.has(Number(ctx.senderId));
}

function deny(message) {
  throw new AccessDeniedError(message);
}

/**
 * Only allow privileged senders (owner + sudoers).
 * @param {Set<number>|Iterable<number>|number} ids  ids, or a single id
 * @param {string} [message]
 */
export function onlyPrivileged(ids, message = 'Access denied: owner/sudo only') {
  const set = typeof ids === 'number' ? idSet([ids]) : ids instanceof Set ? ids : idSet(ids);
  return async function onlyPrivilegedGuard(ctx, next) {
    if (!isPrivileged(ctx, set)) deny(message);
    return next();
  };
}

/** Only the owner id. */
export function onlyOwner(ownerId, message = 'Access denied: owner only') {
  return onlyPrivileged([ownerId], message);
}

/** Only owner/sudo ids. */
export function onlySudo(ids, message = 'Access denied: owner/sudo only') {
  return onlyPrivileged(ids, message);
}

/** Only private (1:1) chats. Uses `chat.type` when present, else id equality. */
export async function onlyPrivate(ctx, next) {
  const type = ctx.message?.chat?.type;
  const ok = type !== undefined
    ? type === 'private' || type === 'user'
    : ctx.chatId !== undefined && ctx.senderId !== undefined && Number(ctx.chatId) === Number(ctx.senderId);
  if (!ok) deny('Access denied: private chat only');
  return next();
}

/** Only group/supergroup/channel chats. Inverse of {@link onlyPrivate}. */
export async function onlyGroup(ctx, next) {
  const type = ctx.message?.chat?.type;
  const ok = type !== undefined
    ? type !== 'private' && type !== 'user'
    : ctx.chatId !== undefined && ctx.senderId !== undefined && Number(ctx.chatId) !== Number(ctx.senderId);
  if (!ok) deny('Access denied: group chat only');
  return next();
}

/** Only messages sent by this account itself (userbot self-commands). */
export async function onlyOutgoing(ctx, next) {
  if (!ctx.isOutgoing) deny('Access denied: outgoing messages only');
  return next();
}

/** Only messages sent by somebody else. */
export async function onlyIncoming(ctx, next) {
  if (ctx.isOutgoing) deny('Access denied: incoming messages only');
  return next();
}

/**
 * Per-sender cooldown: allows `limit` executions per `windowMs`, then
 * denies until the window resets. Each call creates an independent
 * limiter, so one guard instance == one budget.
 *
 * @param {number} windowMs cooldown window (e.g. 60_000 for 1/min)
 * @param {object} [options]
 * @param {number} [options.limit=1]
 * @param {string} [options.message] denial message (supports `{wait}` = seconds left, rounded up)
 * @returns {Function} middleware
 */
export function cooldown(windowMs, options = {}) {
  const limiter = new RateLimiter({ limit: options.limit ?? 1, windowMs });
  const message = options.message ?? 'Slow down — try again in {wait}s';
  return async function cooldownGuard(ctx, next) {
    if (ctx.senderId !== undefined && !limiter.take(ctx.senderId)) {
      const wait = Math.ceil(limiter.retryAfter(ctx.senderId) / 1000);
      deny(message.replace('{wait}', String(Math.max(1, wait))));
    }
    return next();
  };
}

/**
 * Only allow updates from the given chat ids (e.g. a log channel).
 * @param {Iterable<number>|number} ids
 * @param {string} [message]
 */
export function onlyChatIds(ids, message = 'Access denied: wrong chat') {
  const set = typeof ids === 'number' ? idSet([ids]) : idSet(ids);
  return async function onlyChatIdsGuard(ctx, next) {
    if (ctx.chatId === undefined || !set.has(Number(ctx.chatId))) deny(message);
    return next();
  };
}

/**
 * Generic conditional guard: `condition` is a boolean or `(ctx) => boolean`
 * (sync or async). Denies when it evaluates to false.
 * @param {boolean|((ctx: any) => boolean|Promise<boolean>)} condition
 * @param {string} [message]
 */
export function when(condition, message = 'Access denied') {
  return async function whenGuard(ctx, next) {
    const ok = typeof condition === 'function' ? await condition(ctx) : condition;
    if (!ok) deny(message);
    return next();
  };
}
