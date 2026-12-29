/**
 * Authorization / routing guards. Each guard is ordinary middleware:
 * `(ctx, next) => Promise<void>`, throwing {@link AccessDeniedError}
 * to stop the chain.
 */

import { AccessDeniedError } from './errors.js';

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
