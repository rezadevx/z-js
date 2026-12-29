/**
 * FakeClient — an in-memory test double with the same duck-typed surface
 * z-js handlers use (`sendText`/`send`, `answerCallbackQuery`,
 * `answerInlineQuery`, `editText`/`editMessage`, `getMe`, plus the
 * `onNewMessage` emitter). Feed it synthetic updates and assert on what
 * your handlers sent — no network, no Telegram account.
 *
 * @example
 * import { FakeClient, BotRouter } from 'z-js'
 *
 * const fake = new FakeClient()
 * const bot = new BotRouter()
 * bot.command('echo', async (ctx) => ctx.reply(ctx.argString))
 *
 * await fake.dispatch(bot, '/echo hello')
 * assert.equal(fake.sent.at(-1).text, 'hello')
 */

import { Emitter } from '../core/events.js';

const encoder = new TextEncoder();

export class FakeClient {
  /**
   * @param {object} [options]
   * @param {object} [options.me] identity returned by getMe()
   * @param {number} [options.meId=999000]
   */
  constructor(options = {}) {
    /** @type {Array<{ chatId: any, text: string, opts: any }>} */
    this.sent = [];
    /** @type {Array<{ target: any, text: string, opts: any }>} */
    this.edits = [];
    /** @type {Array<{ query: any, params: any }>} */
    this.callbacks = [];
    /** @type {Array<{ query: any, results: any, params: any }>} */
    this.inlineAnswers = [];
    /** @type {Array<{ method: string, args: any[] }>} every raw call, in order */
    this.calls = [];
    /** @type {any} */
    this._me = options.me ?? {
      id: options.meId ?? 999000,
      username: 'fake_bot',
      firstName: 'Fake',
      isBot: true,
    };
    this._msgSeq = 0;
    this._messageHandlers = new Set();

    // Callable emitter with `.on(fn)`, matching both wiring styles:
    // mtcute's `onNewMessage(handler)` and router `attachTo()`'s `.on`.
    const emitter = (fn) => {
      this._messageHandlers.add(fn);
      return () => this._messageHandlers.delete(fn);
    };
    emitter.on = (fn) => {
      this._messageHandlers.add(fn);
      return () => this._messageHandlers.delete(fn);
    };
    this.onNewMessage = emitter;
    this.events = new Emitter(); // misc events for user code, if needed
  }

  get me() {
    return this._me;
  }

  get started() {
    return true;
  }

  _record(method, args) {
    this.calls.push({ method, args });
  }

  /** Clear all recorded traffic (keeps identity and handlers). */
  reset() {
    this.sent.length = 0;
    this.edits.length = 0;
    this.callbacks.length = 0;
    this.inlineAnswers.length = 0;
    this.calls.length = 0;
  }

  /** Texts sent so far, in order. */
  texts() {
    return this.sent.map((s) => s.text);
  }

  async getMe() {
    this._record('getMe', []);
    return this._me;
  }

  async sendText(chatId, text, opts) {
    this._record('sendText', [chatId, text, opts]);
    const entry = { chatId, text: typeof text === 'string' ? text : text?.text ?? String(text), opts };
    this.sent.push(entry);
    return this._sentMessage(chatId, entry.text);
  }

  /** z-js Client-style alias. */
  async send(chatId, text, opts) {
    return this.sendText(chatId, text, opts);
  }

  async sendMedia(chatId, media, opts) {
    this._record('sendMedia', [chatId, media, opts]);
    const entry = { chatId, text: opts?.caption ?? '', opts: { media, ...opts } };
    this.sent.push(entry);
    return this._sentMessage(chatId, entry.text);
  }

  async sendMediaGroup(chatId, medias, opts) {
    this._record('sendMediaGroup', [chatId, medias, opts]);
    return (medias ?? []).map((media) => this._sentMessage(chatId, '', media));
  }

  async editText(target, text, opts) {
    this._record('editText', [target, text, opts]);
    const entry = { target, text: typeof text === 'string' ? text : text?.text ?? String(text), opts };
    this.edits.push(entry);
    return target;
  }

  /** mtcute-shaped edit ({ message } | { chatId, message }, text, …). */
  async editMessage(params) {
    this._record('editMessage', [params]);
    const entry = { target: params, text: params?.text?.text ?? params?.text ?? '', opts: params };
    this.edits.push(entry);
    return params?.message;
  }

  async answerCallbackQuery(query, params) {
    this._record('answerCallbackQuery', [query, params]);
    this.callbacks.push({ query, params });
  }

  async answerInlineQuery(query, results, params) {
    this._record('answerInlineQuery', [query, results, params]);
    this.inlineAnswers.push({ query, results, params });
  }

  async deleteMessagesById(chatId, ids, params) {
    this._record('deleteMessagesById', [chatId, ids, params]);
  }

  async forwardMessagesById(params) {
    this._record('forwardMessagesById', [params]);
  }

  async pinMessage(params) {
    this._record('pinMessage', [params]);
  }

  async setMyCommands(params) {
    this._record('setMyCommands', [params]);
  }

  async setTyping(chatId, status = 'typing') {
    this._record('setTyping', [chatId, status]);
  }

  async cancelTyping(chatId) {
    return this.setTyping(chatId, 'cancel');
  }

  async exportSession() {
    this._record('exportSession', []);
    return 'FAKE_SESSION_STRING';
  }

  async importSession(session, force) {
    this._record('importSession', [session, force]);
  }

  async start() {
    return this._me;
  }

  async stop() {}

  _sentMessage(chatId, text, media) {
    const id = ++this._msgSeq;
    return {
      id,
      text,
      media: media ?? null,
      chat: { id: chatId, type: 'private' },
      sender: { id: this._me.id },
      outgoing: true,
    };
  }

  /**
   * Build a Message-like update object.
   * @param {string} text
   * @param {object} [opts]
   * @param {number|string} [opts.chatId]    default: senderId (private chat)
   * @param {number} [opts.senderId=7]
   * @param {string} [opts.chatType='private']
   * @param {boolean} [opts.outgoing=false]
   * @param {string} [opts.username]
   */
  message(text, opts = {}) {
    const senderId = opts.senderId ?? 7;
    const chatId = opts.chatId ?? senderId;
    const id = ++this._msgSeq;
    const fake = this;
    const msg = {
      id,
      text,
      chat: { id: chatId, type: opts.chatType ?? 'private' },
      sender: { id: senderId, username: opts.username ?? null, firstName: opts.firstName ?? null },
      outgoing: opts.outgoing ?? false,
      replyText: async (t, o) => fake.sendText(chatId, t, o),
      editText: async (t, o) => fake.editText(msg, t, o),
      delete: async () => { fake._record('delete', [msg]); },
    };
    return msg;
  }

  /**
   * Build a CallbackQuery-like object.
   * @param {string} data callback payload
   * @param {object} [opts] { chatId, senderId, messageId }
   */
  callback(data, opts = {}) {
    const fake = this;
    const query = {
      dataStr: String(data),
      data: encoder.encode(String(data)),
      user: { id: opts.senderId ?? 7 },
      chat: { id: opts.chatId ?? opts.senderId ?? 7 },
      messageId: opts.messageId ?? 42,
      answer: async (params) => fake.answerCallbackQuery(query, params),
    };
    return query;
  }

  /**
   * Build an InlineQuery-like object.
   * @param {string} query
   * @param {object} [opts] { senderId }
   */
  inlineQuery(query, opts = {}) {
    const fake = this;
    const iq = {
      query: String(query),
      user: { id: opts.senderId ?? 7 },
      offset: '',
      answer: async (results, params) => fake.answerInlineQuery(iq, results, params),
    };
    return iq;
  }

  /**
   * Create a message update and run it through a router.
   * @param {object} router BotRouter/UserbotRouter (or any handleMessage)
   * @param {string} text
   * @param {object} [opts] see {@link FakeClient#message}
   * @returns {Promise<object>} the created message
   */
  async dispatch(router, text, opts = {}) {
    const msg = this.message(text, opts);
    await router.handleMessage(this, msg);
    return msg;
  }

  /** Create a callback update and run it through a router. */
  async dispatchCallback(router, data, opts = {}) {
    const query = this.callback(data, opts);
    await router.handleCallback(this, query);
    return query;
  }

  /** Create an inline query update and run it through a router. */
  async dispatchInline(router, query, opts = {}) {
    const iq = this.inlineQuery(query, opts);
    await router.handleInline(this, iq);
    return iq;
  }
}
