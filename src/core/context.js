/**
 * Handler context — one normalised object for every update kind, so bot
 * and userbot handlers never touch raw Telegram/mtcute shapes directly.
 *
 * All helpers duck-type the underlying client/message: real mtcute objects,
 * the z-js {@link Client} wrapper, and plain test doubles all work.
 * Nothing here imports mtcute, keeping router code light and unit-testable.
 */

/** @param {...any} candidates first non-null/undefined value */
function firstDefined(...candidates) {
  for (const c of candidates) if (c !== undefined && c !== null) return c;
  return undefined;
}

/** Extract a numeric/string peer id from the many shapes updates arrive in. */
export function peerId(peer) {
  if (peer === undefined || peer === null) return undefined;
  if (typeof peer === 'number' || typeof peer === 'string') return peer;
  return firstDefined(peer.id, peer.userId, peer.chatId);
}

function decodeData(update) {
  const s = firstDefined(update?.dataStr, typeof update?.data === 'string' ? update.data : undefined);
  if (typeof s === 'string') return s;
  if (update?.data instanceof Uint8Array) return new TextDecoder().decode(update.data);
  return '';
}

export class Context {
  /**
   * @param {object} init
   * @param {any} init.client         z-js Client wrapper (or a raw client)
   * @param {'message'|'callback'|'inline'} [init.kind='message']
   * @param {any} [init.router]
   * @param {any} [init.message]      mtcute Message (or compatible object)
   * @param {any} [init.callback]     mtcute CallbackQuery
   * @param {any} [init.query]        mtcute InlineQuery
   * @param {object} [init.parsed]    result of parseCommand(), when matched
   */
  constructor(init) {
    this.client = init.client;
    this.kind = init.kind ?? 'message';
    this.router = init.router;
    this.callback = init.callback;
    this.query = init.query;
    // Business callback queries carry their originating message directly.
    this.message = init.message ?? (this.kind === 'callback' ? this.callback?.message : undefined);
    this.parsed = init.parsed ?? null;
    /** Scratch space shared by middleware + handler for this update. */
    this.state = {};
    /** RegExp match for pattern handlers (callback/hears), else null. */
    this.match = null;

    const msg = this.message;
    const upd = this.callback ?? this.query;
    this.text = firstDefined(msg?.text, msg?.message, this.query?.query, this.query?.text, '') ?? '';
    this.chatId = firstDefined(peerId(msg?.chat), msg?.chatId, peerId(this.callback?.chat));
    this.senderId = firstDefined(
      peerId(msg?.sender),
      msg?.senderId,
      peerId(msg?.from),
      peerId(upd?.user),
      upd?.userId,
    );
    this.isOutgoing = Boolean(firstDefined(msg?.outgoing, msg?.isOutgoing, false));
    this.data = this.callback ? decodeData(this.callback) : '';
    /** Set once a callback answer was sent (see autoAnswerCallback). */
    this._callbackAnswered = false;
  }

  /** Inline query string (empty for non-inline updates). `ctx.query` stays the raw update object. */
  get queryText() {
    return this.kind === 'inline' ? this.text : '';
  }

  get command() {
    return this.parsed?.command ?? null;
  }

  get args() {
    return this.parsed?.args ?? [];
  }

  get argString() {
    return this.parsed?.argString ?? '';
  }

  /** Alias for the underlying raw update object, whatever its kind. */
  get update() {
    return this.message ?? this.callback ?? this.query;
  }

  /**
   * Reply in the same chat. Uses `message.replyText` when available,
   * otherwise the client's `sendText` (raw mtcute) or `send` (z-js Client).
   * @param {string} text
   * @param {object} [opts] forwarded to the underlying send call
   */
  async reply(text, opts) {
    if (this.message?.replyText) return this.message.replyText(text, opts);
    const client = this.client;
    if (!client) throw new Error('ctx.reply: no client bound to this context');
    if (typeof client.sendText === 'function') return client.sendText(this.chatId, text, opts);
    if (typeof client.send === 'function') return client.send(this.chatId, text, opts);
    throw new Error('ctx.reply: client exposes neither sendText() nor send()');
  }

  /**
   * Edit the incoming message (message updates only).
   * @param {string} text
   * @param {object} [opts]
   */
  async edit(text, opts) {
    if (this.message?.editText) return this.message.editText(text, opts);
    const client = this.client;
    // Callback queries reference their message by chat + messageId.
    const target = this.message
      ?? (this.callback?.messageId !== undefined
        ? { chatId: this.chatId, message: this.callback.messageId }
        : undefined);
    if (target !== undefined && typeof client?.editText === 'function') {
      return client.editText(target, text, opts);
    }
    if (target !== undefined && typeof client?.edit === 'function') {
      return client.edit(target, text, opts);
    }
    throw new Error('ctx.edit: underlying client cannot edit messages');
  }

  /**
   * Answer a callback query (callback updates only).
   * @param {string|{ text?: string, alert?: boolean, url?: string, cacheTime?: number }} [opts]
   */
  async answer(opts) {
    const query = this.callback;
    if (!query) throw new Error('ctx.answer: only valid for callback updates');
    this._callbackAnswered = true;
    const params = typeof opts === 'string' || opts === undefined ? { text: opts } : opts;
    if (typeof query.answer === 'function') return query.answer(params);
    const client = this.client;
    if (typeof client?.answerCallback === 'function') return client.answerCallback(query, params);
    if (typeof client?.answerCallbackQuery === 'function') {
      return client.answerCallbackQuery(query, params);
    }
    throw new Error('ctx.answer: underlying client cannot answer callbacks');
  }

  /**
   * Answer an inline query with mtcute inline results (inline updates only).
   * @param {any[]} results
   * @param {object} [opts]
   */
  async answerInline(results, opts) {
    const query = this.query;
    if (!query) throw new Error('ctx.answerInline: only valid for inline updates');
    if (typeof query.answer === 'function') return query.answer(results, opts);
    const client = this.client;
    if (typeof client?.answerInline === 'function') return client.answerInline(query, results, opts);
    if (typeof client?.answerInlineQuery === 'function') {
      return client.answerInlineQuery(query, results, opts);
    }
    throw new Error('ctx.answerInline: underlying client cannot answer inline queries');
  }

  /**
   * Pin the incoming message (or the callback's originating message).
   * @param {object} [opts] forwarded to the client (e.g. `{ silent: true }`)
   */
  async pin(opts) {
    const client = this.client;
    const target = this.message
      ?? (this.callback?.messageId !== undefined
        ? { chatId: this.chatId, message: this.callback.messageId }
        : undefined);
    if (target !== undefined && typeof client?.pinMessage === 'function') {
      return client.pinMessage(target, opts);
    }
    throw new Error('ctx.pin: underlying client cannot pin messages');
  }

  /** Delete the incoming message, when the platform object supports it. */
  async delete() {
    if (typeof this.message?.delete === 'function') return this.message.delete();
    const client = this.client;
    if (typeof client?.deleteMessages === 'function' && this.chatId !== undefined) {
      return client.deleteMessages(this.chatId, [this.message?.id]);
    }
    throw new Error('ctx.delete: underlying object cannot delete messages');
  }
}
