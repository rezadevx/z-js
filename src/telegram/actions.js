/**
 * Chat actions (typing indicators): one-shot sends via mtcute's
 * `sendTyping`, continuous status via `setTyping`, and a router
 * middleware that shows "typing…" while a handler runs.
 */

import { HandlerError } from '../core/errors.js';

function clientOf(ctxOrClient) {
  return ctxOrClient?.client ?? ctxOrClient;
}

/**
 * Send a one-shot chat action to a peer.
 * Works with z-js Client (uses its `setTyping`/`sendTyping` when present),
 * a raw mtcute client, and test doubles exposing either method.
 *
 * @param {any} clientOrCtx client, or a router ctx (uses `ctx.client`)
 * @param {number|string} chatId
 * @param {string} [status='typing'] e.g. 'typing', 'upload_photo', 'cancel'
 */
export async function sendTyping(clientOrCtx, chatId, status = 'typing') {
  const client = clientOf(clientOrCtx);
  if (typeof client?.setTyping === 'function') return client.setTyping(chatId, status);
  const raw = client?.raw ?? client;
  if (typeof raw?.setTyping === 'function') return raw.setTyping({ peerId: chatId, status });
  if (typeof raw?.sendTyping === 'function') return raw.sendTyping(chatId, status);
  throw new HandlerError('sendTyping: client exposes no typing method');
}

/**
 * Middleware factory: shows a chat action while the rest of the chain
 * runs, then cancels it. Best-effort — action failures never fail the
 * handler.
 *
 * @param {object} [options]
 * @param {string} [options.status='typing']
 * @param {boolean} [options.cancel=true] send 'cancel' afterwards
 * @returns {Function} middleware `(ctx, next) => …`
 *
 * @example
 * router.command('slow', { middleware: [typingMiddleware()] }, async (ctx) => { … })
 */
export function typingMiddleware(options = {}) {
  const status = options.status ?? 'typing';
  const cancel = options.cancel ?? true;
  return async function typingActionMiddleware(ctx, next) {
    if (ctx.chatId !== undefined) {
      await sendTyping(ctx.client, ctx.chatId, status).catch(() => undefined);
    }
    try {
      return await next();
    } finally {
      if (cancel && ctx.chatId !== undefined) {
        await sendTyping(ctx.client, ctx.chatId, 'cancel').catch(() => undefined);
      }
    }
  };
}
