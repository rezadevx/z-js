/**
 * Telegram client wrapper around mtcute's node client.
 *
 * Performance contract: importing this module (or the package root) does
 * NOT load `@mtcute/node`. The heavy dependency is dynamically imported
 * inside {@link Client#start}, so core/router/ui/storage users pay zero
 * startup cost, and importing `z-js` stays instant.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { AuthError, ConfigError } from '../core/errors.js';
import { createLogger } from '../core/logger.js';

const encoder = new TextEncoder();

/**
 * Convert plain z-js keyboard rows (`[{ text, data|url }]`) into an
 * mtcute inline-markup object using the lazily loaded module namespace.
 * (mtcute exposes `BotKeyboardBuilder` at runtime — there is no
 * top-level `builder()` export.)
 */
function toInlineMarkup(rows, mtcute) {
  const builder = new mtcute.BotKeyboardBuilder();
  for (const row of rows) {
    builder.row(
      row.map((btn) =>
        btn.url !== undefined
          ? { type: 'url', text: btn.text, url: btn.url }
          : { type: 'callback', text: btn.text, data: encoder.encode(String(btn.data ?? '')) },
      ),
    );
  }
  return builder.asInline();
}

/**
 * Convert plain reply-keyboard rows (`[{ text, requestContact?,
 * requestLocation? }]`) into an mtcute reply-markup object.
 */
function toReplyMarkup(rows, mtcute) {
  const builder = new mtcute.BotKeyboardBuilder();
  for (const row of rows) {
    builder.row(
      row.map((btn) => {
        if (btn.requestContact) return { type: 'request_contact', text: btn.text };
        if (btn.requestLocation) return { type: 'request_geo', text: btn.text };
        return { type: 'text', text: btn.text };
      }),
    );
  }
  return builder.asReply();
}

/** Wrap a bare `{ file, … }` object into a typed media object; pass everything else through. */
function wrapMedia(type, media) {
  if (media !== null && typeof media === 'object' && !('type' in media) && 'file' in media) {
    return { type, ...media };
  }
  return media;
}

/** Parse text per mode: 'html' (thtml), 'markdown' (md), anything else = plain. */
function parseText(mtcute, text, parseMode) {
  if (parseMode === 'html') return mtcute.thtml(String(text));
  if (parseMode === 'markdown') return mtcute.md(String(text));
  return text;
}

export class Client {
  /**
   * @param {object} options
   * @param {number} options.apiId    from my.telegram.org
   * @param {string} options.apiHash  from my.telegram.org
   * @param {string} [options.session]       session file path (default `<storageDir>/main.session`)
   * @param {string} [options.sessionFile]   alias of `session`
   * @param {string} [options.storageDir='./storage']
   * @param {string} [options.name]          label for logs / ClientManager
   * @param {object} [options.logger]
   * @param {string} [options.logLevel]
   * @param {boolean} [options.color]
   */
  constructor(options = {}) {
    const apiId = Number(options.apiId ?? 0);
    const apiHash = options.apiHash ?? '';
    if (!Number.isSafeInteger(apiId) || apiId <= 0) {
      throw new ConfigError('Client: apiId is missing or not a valid number');
    }
    if (!apiHash) throw new ConfigError('Client: apiHash is missing');

    this.apiId = apiId;
    this.apiHash = String(apiHash);
    this.storageDir = options.storageDir ?? './storage';
    this.sessionFile = path.resolve(
      options.sessionFile ?? options.session ?? path.join(this.storageDir, 'main.session'),
    );
    this.name = options.name ?? 'client';
    this.log = options.logger ?? createLogger({
      name: `z-js:${this.name}`,
      level: options.logLevel,
      color: options.color,
    });

    /** Raw mtcute client (undefined until start), its module, and `me`. */
    this._raw = undefined;
    this._mtcute = null;
    this._me = null;
    /** @type {Set<object>} routers already wired to updates */
    this._attached = new Set();
  }

  /** Raw mtcute client, when started. Prefer the wrapper methods. */
  get raw() {
    return this._raw;
  }

  get me() {
    return this._me;
  }

  get started() {
    return this._raw !== undefined;
  }

  get isStarted() {
    return this.started;
  }

  _requireRaw(action) {
    if (!this._raw) {
      throw new AuthError(`Client "${this.name}" is not started; cannot ${action}. Call await client.start() first.`);
    }
    return this._raw;
  }

  /**
   * Start the client: lazily loads mtcute, connects, and authorizes.
   * Accepts exactly the params of mtcute's `TelegramClient#start`:
   * `{ botToken }` for bots, or `{ phone, code, password }` (each may be
   * a value or an (async) function) for user accounts. With an existing
   * session file no params are needed.
   *
   * @param {object} [params]
   * @returns {Promise<any>} the authorized user/bot (`me`)
   */
  async start(params = {}) {
    if (this._raw) return this._me;
    this._mtcute ??= await import('@mtcute/node');
    const { TelegramClient } = this._mtcute;
    fs.mkdirSync(path.dirname(this.sessionFile), { recursive: true });
    const raw = new TelegramClient({
      apiId: this.apiId,
      apiHash: this.apiHash,
      storage: this.sessionFile,
    });
    this._raw = raw;
    raw.onConnectionState?.((state) => this.log.debug(`connection: ${state}`));
    raw.onError?.((err) => this.log.error(`client error: ${err?.message ?? err}`));
    try {
      // Wire routers attached before start (attach() recorded them).
      for (const router of this._attached) this._wireRouter(router, raw);
      this._me = await raw.start(params);
    } catch (err) {
      this._raw = undefined;
      this._attached.clear();
      throw err;
    }
    this.log.info(`started as ${this._me?.username ? '@' + this._me.username : this._me?.firstName ?? '?'}`);
    return this._me;
  }

  /**
   * Attach a BotRouter/UserbotRouter: its handlers receive every
   * matching update. Safe to call before or after start(); attaching
   * the same router twice is a no-op. Returns the client for chaining.
   * @param {object} router
   * @returns {this}
   */
  attach(router) {
    if (!router || typeof router.handleMessage !== 'function') {
      throw new TypeError('attach: expected a router with handleMessage()');
    }
    if (this._attached.has(router)) return this;
    this._attached.add(router);
    if (this._raw) this._wireRouter(router, this._raw);
    return this;
  }

  _wireRouter(router, raw) {
    raw.onNewMessage?.((msg) => {
      void router.handleMessage(this, msg);
    });
    if (typeof router.handleCallback === 'function') {
      raw.onCallbackQuery?.((query) => {
        void router.handleCallback(this, query);
      });
    }
    if (typeof router.handleInline === 'function') {
      raw.onInlineQuery?.((query) => {
        void router.handleInline(this, query);
      });
    }
  }

  async stop() {
    if (!this._raw) return;
    const raw = this._raw;
    this._raw = undefined;
    this._me = null;
    this._attached.clear();
    await raw.destroy?.();
  }

  /** Alias of {@link stop}. */
  async destroy() {
    return this.stop();
  }

  async [Symbol.asyncDispose]() {
    await this.stop();
  }

  /**
   * Ask a question on stdin (used by interactive login flows).
   * Delegates to mtcute's readline input when available.
   * @param {string} text
   * @returns {Promise<string>}
   */
  async input(text) {
    if (this._raw?.input) return this._raw.input(text);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(text);
    } finally {
      rl.close();
    }
  }

  /** Current account (`me`), fetched once and cached. */
  async getMe() {
    this._requireRaw('getMe');
    this._me ??= await this._raw.getMe();
    return this._me;
  }

  /**
   * Send a text message.
   * @param {number|string} chatId peer id, @username, or 'me'
   * @param {string} text
   * @param {object} [opts]
   * @param {'html'|'markdown'|'plain'} [opts.parseMode] 'html'/'markdown' parse markup
   *   (escape untrusted content with ui.escapeHtml first)
   * @param {import('../ui/keyboards.js').Keyboard|Array} [opts.keyboard]
   *   z-js Keyboard instance or plain rows; converted to mtcute markup
   * @param {object} [opts.replyMarkup] pre-built mtcute markup (wins over keyboard)
   * @param {...any} opts rest is forwarded to mtcute's sendText params
   */
  async send(chatId, text, opts = {}) {
    const raw = this._requireRaw('send messages');
    const { parseMode, keyboard, replyKeyboard, ...params } = opts;
    if (params.replyMarkup === undefined) {
      if (replyKeyboard !== undefined) {
        const rows = typeof replyKeyboard.build === 'function' ? replyKeyboard.build() : replyKeyboard;
        if (Array.isArray(rows) && rows.length) params.replyMarkup = toReplyMarkup(rows, this._mtcute);
      } else if (keyboard !== undefined) {
        const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
        if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
      }
    }
    const payload = parseText(this._mtcute, text, parseMode);
    return raw.sendText(chatId, payload, params);
  }

  /** Alias matching the raw mtcute name (used by ctx.reply duck-typing). */
  async sendText(chatId, text, opts) {
    return this.send(chatId, text, opts);
  }

  /**
   * Edit a message's text.
   * @param {any} message mtcute Message, or `{ chatId, message }` id pair
   * @param {string} text
   * @param {object} [opts]
   * @param {'html'|'markdown'|'plain'} [opts.parseMode]
   * @param {import('../ui/keyboards.js').Keyboard|Array} [opts.keyboard]
   * @param {object} [opts.replyMarkup] pre-built mtcute markup
   */
  async editText(message, text, opts = {}) {
    const raw = this._requireRaw('edit messages');
    const { parseMode, keyboard, ...params } = opts;
    if (keyboard !== undefined && params.replyMarkup === undefined) {
      const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
      if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
    }
    const payload = parseText(this._mtcute, text, parseMode);
    const target = message && typeof message === 'object' && 'chatId' in message && 'message' in message
      && typeof message.message === 'number'
      ? message // already an InputMessageId { chatId, message }
      : { message }; // a Message object
    if (typeof raw.editMessage === 'function') return raw.editMessage({ ...target, text: payload, ...params });
    if (typeof raw.editText === 'function') return raw.editText(message, payload, params);
    throw new AuthError('underlying client cannot edit message text');
  }

  /** Alias of {@link editText}. */
  async edit(message, text, opts) {
    return this.editText(message, text, opts);
  }

  /**
   * Answer a callback query with a toast/alert.
   * @param {any} query mtcute CallbackQuery
   * @param {{ text?: string, alert?: boolean, url?: string, cacheTime?: number }} [params]
   */
  async answerCallback(query, params = {}) {
    const raw = this._requireRaw('answer callbacks');
    return raw.answerCallbackQuery(query, params);
  }

  /**
   * Answer an inline query.
   * @param {any} query mtcute InlineQuery
   * @param {any[]} results mtcute inline results
   * @param {object} [params]
   */
  async answerInline(query, results, params = {}) {
    const raw = this._requireRaw('answer inline queries');
    return raw.answerInlineQuery(query, results, params);
  }

  /**
   * Send a single media (photo/document/…) to a chat.
   * `media` is anything mtcute accepts: a file id string, a local path,
   * a Buffer/Uint8Array, or an InputMedia-like object.
   *
   * @param {number|string} chatId
   * @param {any} media
   * @param {object} [opts]
   * @param {string} [opts.caption]             media caption (HTML when parseMode='html')
   * @param {'html'|'markdown'|'plain'} [opts.parseMode]
   * @param {import('../ui/keyboards.js').Keyboard|Array} [opts.keyboard]
   * @param {object} [opts.replyMarkup]         pre-built mtcute markup (wins over keyboard)
   * @param {(uploaded: number, total: number) => void} [opts.progressCallback]
   * @param {...any} opts rest is forwarded to mtcute's sendMedia params
   */
  async sendMedia(chatId, media, opts = {}) {
    const raw = this._requireRaw('send media');
    const { caption, parseMode, keyboard, ...params } = opts;
    if (keyboard !== undefined && params.replyMarkup === undefined) {
      const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
      if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
    }
    if (caption !== undefined) {
      params.caption = parseText(this._mtcute, caption, parseMode);
    }
    return raw.sendMedia(chatId, media, params);
  }

  /**
   * Send an album (media group) of up to 10 items.
   * Caption goes on the FIRST item only (Telegram rule).
   * @param {number|string} chatId
   * @param {Array<any>} medias file ids, paths, or InputMedia-like objects
   * @param {object} [opts] forwarded, plus optional `keyboard`/`replyMarkup`
   * @returns {Promise<any[]>} the sent messages
   */
  async sendMediaGroup(chatId, medias, opts = {}) {
    const raw = this._requireRaw('send media groups');
    const { keyboard, ...params } = opts;
    if (keyboard !== undefined && params.replyMarkup === undefined) {
      const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
      if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
    }
    if (typeof raw.sendMediaGroup !== 'function') {
      throw new AuthError('underlying client cannot send media groups');
    }
    return raw.sendMediaGroup(chatId, medias, params);
  }

  /**
   * Download a file (message media / file location) to a local path.
   * Delegates to the node client's `downloadToFile`.
   * @param {string} filename dest path
   * @param {any} location mtcute FileDownloadLocation (e.g. a Message's media)
   * @param {object} [params] forwarded (`chunkSize`, `progressCallback`, …)
   */
  async downloadToFile(filename, location, params) {
    this._requireRaw('download files');
    if (typeof this._raw.downloadToFile !== 'function') {
      throw new AuthError('underlying client cannot download files to disk');
    }
    return this._raw.downloadToFile(filename, location, params);
  }

  /**
   * Download a file as a Node.js readable stream.
   * @param {any} location mtcute FileDownloadLocation
   * @param {object} [params]
   * @returns {import('node:stream').Readable}
   */
  downloadStream(location, params) {
    this._requireRaw('download files');
    if (typeof this._raw.downloadAsNodeStream !== 'function') {
      throw new AuthError('underlying client cannot stream downloads');
    }
    return this._raw.downloadAsNodeStream(location, params);
  }

  /**
   * Set the bot's command list (the `/` menu in clients). Bots only.
   * @param {Array<{ command: string, description?: string }>} commands
   *        leading `/` on names is stripped; empty array clears the list
   * @param {object} [opts]
   * @param {any} [opts.scope]     mtcute bot command scope (default scope)
   * @param {string} [opts.langCode]
   */
  async setCommands(commands, opts = {}) {
    const raw = this._requireRaw('set bot commands');
    if (typeof raw.setMyCommands !== 'function') {
      throw new AuthError('underlying client cannot set bot commands (bots only)');
    }
    const list = (commands ?? []).map((c) => ({
      command: String(c.command ?? c.name ?? '').replace(/^\//, ''),
      description: String(c.description ?? ''),
    }));
    return raw.setMyCommands({ commands: list, scope: opts.scope, langCode: opts.langCode });
  }

  /**
   * Export the current authorized session as one long string.
   * Anyone holding it can log in as this account — store it like a
   * password and never commit it.
   * @returns {Promise<string>}
   */
  async exportSession() {
    const raw = this._requireRaw('export the session');
    if (typeof raw.exportSession !== 'function') {
      throw new AuthError('underlying client cannot export sessions');
    }
    return raw.exportSession();
  }

  /**
   * Import a session string previously produced by {@link exportSession}.
   * Ignored when the stored session is already authorized, unless forced.
   * @param {string} session
   * @param {boolean} [force=false]
   */
  async importSession(session, force = false) {
    const raw = this._requireRaw('import a session');
    if (typeof raw.importSession !== 'function') {
      throw new AuthError('underlying client cannot import sessions');
    }
    return raw.importSession(session, force);
  }

  /**
   * Fetch one page of chat history (newest first). Users only.
   * The result is an array with `.total` and an opaque `.next` offset
   * for the following page — pass it back as `params.offset`, or use
   * {@link Client#collectHistory} to gather everything at once.
   * @param {number|string} chatId
   * @param {object} [params] `{ limit, offset, addOffset, minId, maxId }`
   */
  async getHistory(chatId, params) {
    const raw = this._requireRaw('read history');
    if (typeof raw.getHistory !== 'function') {
      throw new AuthError('underlying client cannot read history (users only)');
    }
    return raw.getHistory(chatId, params);
  }

  /**
   * Collect up to `limit` messages from a chat, newest first, following
   * pagination automatically. Users only.
   * @param {number|string} chatId
   * @param {object} [options]
   * @param {number} [options.limit=100]    max messages to collect
   * @param {number} [options.pageSize=100] messages per request
   * @param {AbortSignal} [options.signal]  abort stops collection
   * @returns {Promise<any[]>} collected messages (newest first)
   */
  async collectHistory(chatId, options = {}) {
    const limit = Math.max(0, options.limit ?? 100);
    const pageSize = Math.max(1, options.pageSize ?? 100);
    const out = [];
    let offset;
    while (out.length < limit) {
      if (options.signal?.aborted) break;
      const page = await this.getHistory(chatId, {
        limit: Math.min(pageSize, limit - out.length),
        offset,
      });
      if (!page?.length) break;
      out.push(...page);
      offset = page.next;
      if (!offset) break;
    }
    return out;
  }

  /**
   * Set a continuous chat action (typing, uploading…) for a peer.
   * mtcute renews it automatically; end with status `'cancel'`
   * (see {@link Client#cancelTyping}).
   * @param {number|string} chatId
   * @param {string} [status='typing']
   */
  async setTyping(chatId, status = 'typing') {
    const raw = this._requireRaw('send chat actions');
    if (typeof raw.setTyping === 'function') return raw.setTyping({ peerId: chatId, status });
    if (typeof raw.sendTyping === 'function') return raw.sendTyping(chatId, status);
    throw new AuthError('underlying client cannot send chat actions');
  }

  /** Cancel a continuous chat action previously set with {@link setTyping}. */
  async cancelTyping(chatId) {
    return this.setTyping(chatId, 'cancel');
  }

  /**
   * Edit a message's media (and optionally caption/markup).
   * @param {any} message mtcute Message or `{ chatId, message }` id pair
   * @param {any} media mtcute media input (file id, path, InputMedia-like)
   * @param {object} [opts]
   * @param {string} [opts.caption]             new caption (HTML when parseMode='html')
   * @param {'html'|'markdown'|'plain'} [opts.parseMode]
   * @param {import('../ui/keyboards.js').Keyboard|Array} [opts.keyboard]
   * @param {object} [opts.replyMarkup]         pre-built mtcute markup (wins over keyboard)
   */
  async editMedia(message, media, opts = {}) {
    const raw = this._requireRaw('edit message media');
    const { caption, parseMode, keyboard, ...params } = opts;
    if (keyboard !== undefined && params.replyMarkup === undefined) {
      const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
      if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
    }
    if (caption !== undefined) params.caption = parseText(this._mtcute, caption, parseMode);
    const target = message && typeof message === 'object' && 'chatId' in message && 'message' in message
      && typeof message.message === 'number'
      ? message
      : { message };
    if (typeof raw.editMessage === 'function') return raw.editMessage({ ...target, media, ...params });
    throw new AuthError('underlying client cannot edit message media');
  }

  /**
   * Send a sticker.
   * @param {number|string} chatId
   * @param {any} sticker file id, path, or mtcute sticker media input
   * @param {object} [opts] forwarded to sendMedia (replyTo, silent, …)
   */
  async sendSticker(chatId, sticker, opts = {}) {
    const media = sticker !== null && typeof sticker === 'object' && !('type' in sticker) && 'file' in sticker
      ? { type: 'sticker', ...sticker }
      : sticker;
    return this.sendMedia(chatId, media, opts);
  }

  /**
   * Send a geolocation point.
   * @param {number|string} chatId
   * @param {number} latitude
   * @param {number} longitude
   * @param {object} [opts] forwarded (replyTo, silent, …)
   */
  async sendLocation(chatId, latitude, longitude, opts = {}) {
    return this.sendMedia(chatId, { type: 'geo', latitude, longitude }, opts);
  }

  /**
   * Send a venue (named place with address).
   * @param {number|string} chatId
   * @param {object} venue `{ latitude, longitude, title, address }`
   * @param {object} [opts] forwarded to sendMedia
   */
  async sendVenue(chatId, venue, opts = {}) {
    if (!venue || venue.latitude === undefined || venue.longitude === undefined || !venue.title) {
      throw new ConfigError('sendVenue: latitude, longitude and title are required');
    }
    return this.sendMedia(chatId, { type: 'venue', ...venue }, opts);
  }

  /**
   * Send a contact card.
   * @param {number|string} chatId
   * @param {object} contact `{ phone, firstName, lastName? }`
   *        (`phoneNumber` accepted as alias of `phone`)
   * @param {object} [opts] forwarded to sendMedia
   */
  async sendContact(chatId, contact, opts = {}) {
    const phone = contact?.phone ?? contact?.phoneNumber;
    if (!phone || !contact?.firstName) {
      throw new ConfigError('sendContact: phone and firstName are required');
    }
    return this.sendMedia(chatId, { type: 'contact', phone: String(phone), firstName: String(contact.firstName), lastName: contact.lastName }, opts);
  }

  /**
   * Send a dice roll. `emoji` is one of 🎲 🎯 🏀 ⚽ 🎳 🎰 (default 🎲).
   * @param {number|string} chatId
   * @param {string} [emoji='🎲']
   * @param {object} [opts] forwarded to sendMedia
   */
  async sendDice(chatId, emoji = '🎲', opts = {}) {
    return this.sendMedia(chatId, { type: 'dice', emoji: String(emoji) }, opts);
  }

  /**
   * Send a poll or quiz.
   * @param {number|string} chatId
   * @param {string} question
   * @param {string[]} answers answer texts
   * @param {object} [opts]
   * @param {boolean} [opts.quiz=false]        quiz mode (single correct answer)
   * @param {number} [opts.correctIndex=0]     quiz only: index of the correct answer
   * @param {boolean} [opts.public=true]       show who voted (non-quiz)
   * @param {boolean} [opts.multiple=false]    allow multiple answers (non-quiz)
   * @param {object} [opts.params]             extra mtcute poll params
   */
  async sendPoll(chatId, question, answers, opts = {}) {
    if (typeof question !== 'string' || !question) {
      throw new ConfigError('sendPoll: question is required');
    }
    if (!Array.isArray(answers) || answers.length < 2) {
      throw new ConfigError('sendPoll: at least two answers are required');
    }
    const media = opts.quiz
      ? { type: 'quiz', question, answers: [...answers], correctIndex: opts.correctIndex ?? 0 }
      : { type: 'poll', question, answers: [...answers], public: opts.public ?? true, multiple: opts.multiple ?? false };
    const { quiz: _q, correctIndex: _c, public: _p, multiple: _m, params = {}, ...rest } = opts;
    return this.sendMedia(chatId, { ...media, ...params }, rest);
  }

  /**
   * Create an invite link for a chat (admin rights required).
   * @param {number|string} chatId
   * @param {object} [params] `{ expires: Date|number(ms), usageLimit, withApproval }`
   * @returns {Promise<any>} the created invite link
   */
  async createInviteLink(chatId, params = {}) {
    const raw = this._requireRaw('create invite links');
    if (typeof raw.createInviteLink !== 'function') {
      throw new AuthError('underlying client cannot create invite links');
    }
    return raw.createInviteLink(chatId, params);
  }

  /** Fetch basic info about a chat/user (`Chat`/`User` object). */
  async getChat(chatId) {
    const raw = this._requireRaw('read chats');
    if (typeof raw.getChat !== 'function') {
      throw new AuthError('underlying client cannot read chats');
    }
    return raw.getChat(chatId);
  }

  /**
   * Collect chat members (Telegram caps member listing around 200).
   * @param {number|string} chatId
   * @param {object} [options]
   * @param {number} [options.limit=200]
   * @param {string} [options.filter='all'] 'all'|'bots'|'admins'|'banned'|…
   * @param {string} [options.query=''] name filter for eligible filters
   * @returns {Promise<any[]>}
   */
  async collectChatMembers(chatId, options = {}) {
    const raw = this._requireRaw('list chat members');
    if (typeof raw.getChatMembers !== 'function') {
      throw new AuthError('underlying client cannot list chat members');
    }
    const limit = Math.max(0, options.limit ?? 200);
    const out = [];
    let offset = 0;
    while (out.length < limit) {
      const page = await raw.getChatMembers(chatId, {
        query: options.query ?? '',
        filter: options.filter ?? 'all',
        offset,
        limit: Math.min(200, limit - out.length),
      });
      if (!page?.length) break;
      out.push(...page);
      offset += page.length;
      if (page.length < 1) break;
    }
    return out;
  }

  // ── Peers & users ──────────────────────────────────────────────────

  /** Full chat info (description, members count, linked chat, …). */
  async getFullChat(chatId) {
    const raw = this._requireRaw('read chats');
    if (typeof raw.getFullChat !== 'function') throw new AuthError('underlying client cannot read full chats');
    return raw.getFullChat(chatId);
  }

  /** Basic user info by id/username/phone. */
  async getUser(userId) {
    const raw = this._requireRaw('read users');
    if (typeof raw.getUser !== 'function') throw new AuthError('underlying client cannot read users');
    return raw.getUser(userId);
  }

  /** Full user info (profile extras, facts, …). */
  async getFullUser(userId) {
    const raw = this._requireRaw('read users');
    if (typeof raw.getFullUser !== 'function') throw new AuthError('underlying client cannot read full users');
    return raw.getFullUser(userId);
  }

  /** Resolve any peer reference to a Peer object (chat or user). */
  async getPeer(peer) {
    const raw = this._requireRaw('resolve peers');
    if (typeof raw.getPeer !== 'function') throw new AuthError('underlying client cannot resolve peers');
    return raw.getPeer(peer);
  }

  /** This account's public username, or null when unset. */
  async getMyUsername() {
    const raw = this._requireRaw('read profile');
    if (typeof raw.getMyUsername !== 'function') throw new AuthError('underlying client cannot read username');
    return raw.getMyUsername();
  }

  /**
   * Resolve any peer reference (id, @username, phone, 'me') to its
   * marked numeric id: users/chats as-is, channels as `-100…`.
   * @param {number|string} peerId
   * @param {boolean} [force=false] bypass cached resolution
   * @returns {Promise<number|null>} numeric id, or null when unextractable
   */
  async resolvePeerId(peerId, force = false) {
    const raw = this._requireRaw('resolve peers');
    if (typeof raw.resolvePeer !== 'function') throw new AuthError('underlying client cannot resolve peers');
    const resolved = await raw.resolvePeer(peerId, force);
    const num = (v) => {
      if (v === undefined || v === null) return null;
      if (typeof v === 'number') return v;
      if (typeof v.toNumber === 'function') return v.toNumber();
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    if (resolved === null || resolved === undefined) return null;
    if (typeof resolved === 'number') return resolved;
    const channelId = num(resolved.channelId);
    if (channelId !== null) return Number(`-100${channelId}`);
    return num(resolved.chatId) ?? num(resolved.userId);
  }

  // ── Media shortcuts (via sendMedia) ────────────────────────────────

  /** Send a video. `video` may be a file id/URL or `{ file, … }`. */
  async sendVideo(chatId, video, opts = {}) {
    return this.sendMedia(chatId, wrapMedia('video', video), opts);
  }

  /** Send a document/file. */
  async sendDocument(chatId, document, opts = {}) {
    return this.sendMedia(chatId, wrapMedia('document', document), opts);
  }

  /** Send an audio file. */
  async sendAudio(chatId, audio, opts = {}) {
    return this.sendMedia(chatId, wrapMedia('audio', audio), opts);
  }

  /** Send a voice message. */
  async sendVoice(chatId, voice, opts = {}) {
    return this.sendMedia(chatId, wrapMedia('voice', voice), opts);
  }

  /** Send an animation (GIF). */
  async sendAnimation(chatId, animation, opts = {}) {
    return this.sendMedia(chatId, wrapMedia('animation', animation), opts);
  }

  // ── Dialogs ────────────────────────────────────────────────────────

  /**
   * Collect dialogs via mtcute's async iterator.
   * @param {object} [options] `{ limit=100, params }` (params forwarded)
   * @returns {Promise<any[]>}
   */
  async collectDialogs(options = {}) {
    const raw = this._requireRaw('list dialogs');
    if (typeof raw.iterDialogs !== 'function') throw new AuthError('underlying client cannot iterate dialogs');
    const limit = Math.max(0, options.limit ?? 100);
    const out = [];
    for await (const dialog of raw.iterDialogs(options.params)) {
      out.push(dialog);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Find dialogs for the given peers (ids/usernames). */
  async findDialogs(peers) {
    const raw = this._requireRaw('find dialogs');
    if (typeof raw.findDialogs !== 'function') throw new AuthError('underlying client cannot find dialogs');
    return raw.findDialogs(peers);
  }

  /** Mark a chat as unread (optionally a topic via `params.topicPeer`). */
  async markChatUnread(chatId, params) {
    const raw = this._requireRaw('mark chats');
    if (typeof raw.markChatUnread !== 'function') throw new AuthError('underlying client cannot mark chats unread');
    return raw.markChatUnread(chatId, params);
  }

  /** Archive chats (move to the Archive folder). */
  async archiveChats(chats) {
    const raw = this._requireRaw('archive chats');
    if (typeof raw.archiveChats !== 'function') throw new AuthError('underlying client cannot archive chats');
    return raw.archiveChats(chats);
  }

  /** Unarchive chats (move back to the main list). */
  async unarchiveChats(chats) {
    const raw = this._requireRaw('unarchive chats');
    if (typeof raw.unarchiveChats !== 'function') throw new AuthError('underlying client cannot unarchive chats');
    return raw.unarchiveChats(chats);
  }

  /**
   * Notify that a chat was opened (keeps updates flowing for it).
   * Avoid opening more than a handful of chats at once.
   */
  async openChat(chatId) {
    const raw = this._requireRaw('open chats');
    if (typeof raw.openChat !== 'function') throw new AuthError('underlying client cannot open chats');
    return raw.openChat(chatId);
  }

  /** Notify that a chat was closed (undoes {@link Client#openChat}). */
  async closeChat(chatId) {
    const raw = this._requireRaw('close chats');
    if (typeof raw.closeChat !== 'function') throw new AuthError('underlying client cannot close chats');
    return raw.closeChat(chatId);
  }

  // ── Messages & history ─────────────────────────────────────────────

  /** Fetch messages by id (nulls where a message is inaccessible). */
  async getMessages(chatId, ids, fromReply = false) {
    const raw = this._requireRaw('read messages');
    if (typeof raw.getMessages !== 'function') throw new AuthError('underlying client cannot fetch messages');
    return raw.getMessages(chatId, ids, fromReply);
  }

  /** Fetch a message from any `t.me/…` link. */
  async getMessageByLink(link) {
    const raw = this._requireRaw('read messages');
    if (typeof raw.getMessageByLink !== 'function') throw new AuthError('underlying client cannot fetch by link');
    return raw.getMessageByLink(link);
  }

  /**
   * Delete dialog history. `params.mode`: 'delete' (messages + dialog)
   * or 'clear' (messages only); `params.maxId` bounds the deletion.
   */
  async deleteHistory(chatId, params) {
    const raw = this._requireRaw('delete history');
    if (typeof raw.deleteHistory !== 'function') throw new AuthError('underlying client cannot delete history');
    return raw.deleteHistory(chatId, params);
  }

  /** Mark history as read up to `params.maxId` (0 = everything). */
  async readHistory(chatId, params) {
    const raw = this._requireRaw('read history');
    if (typeof raw.readHistory !== 'function') throw new AuthError('underlying client cannot mark history read');
    return raw.readHistory(chatId, params);
  }

  /**
   * Async iterator over chat history (wrapper over raw `iterHistory`).
   * @param {number|string} chatId
   * @param {object} [params] forwarded (`limit`, `offset`, …)
   * @returns {AsyncIterable<any>}
   */
  iterHistory(chatId, params) {
    const raw = this._requireRaw('iterate history');
    if (typeof raw.iterHistory !== 'function') throw new AuthError('underlying client cannot iterate history');
    return raw.iterHistory(chatId, params);
  }

  // ── Chat management ────────────────────────────────────────────────

  /**
   * Create a legacy group with invited users.
   * @param {string} title
   * @param {any} users user id(s)/username(s)/phone(s) to invite
   * @param {object} [opts] `{ ttlPeriod }` seconds
   */
  async createGroup(title, users, opts = {}) {
    const raw = this._requireRaw('create groups');
    if (typeof raw.createGroup !== 'function') throw new AuthError('underlying client cannot create groups');
    return raw.createGroup({ title, users, ttlPeriod: opts.ttlPeriod });
  }

  /**
   * Create a supergroup (optionally a forum).
   * @param {string} title
   * @param {object} [opts] `{ description, forum, ttlPeriod }`
   */
  async createSupergroup(title, opts = {}) {
    const raw = this._requireRaw('create supergroups');
    if (typeof raw.createSupergroup !== 'function') throw new AuthError('underlying client cannot create supergroups');
    return raw.createSupergroup({
      title,
      description: opts.description,
      forum: opts.forum,
      ttlPeriod: opts.ttlPeriod,
    });
  }

  /** Create a broadcast channel. @param {string} title @param {object} [opts] `{ description }` */
  async createChannel(title, opts = {}) {
    const raw = this._requireRaw('create channels');
    if (typeof raw.createChannel !== 'function') throw new AuthError('underlying client cannot create channels');
    return raw.createChannel({ title, description: opts.description });
  }

  /** Join a chat by id/username/invite link. Returns join result info. */
  async joinChat(chatId) {
    const raw = this._requireRaw('join chats');
    if (typeof raw.joinChat !== 'function') throw new AuthError('underlying client cannot join chats');
    return raw.joinChat(chatId);
  }

  /** Leave a chat. @param {object} [opts] `{ clear }` clear history after leaving (legacy groups) */
  async leaveChat(chatId, opts = {}) {
    const raw = this._requireRaw('leave chats');
    if (typeof raw.leaveChat !== 'function') throw new AuthError('underlying client cannot leave chats');
    return raw.leaveChat(chatId, opts);
  }

  async setChatTitle(chatId, title) {
    const raw = this._requireRaw('edit chats');
    if (typeof raw.setChatTitle !== 'function') throw new AuthError('underlying client cannot set chat titles');
    return raw.setChatTitle(chatId, title);
  }

  async setChatDescription(chatId, description) {
    const raw = this._requireRaw('edit chats');
    if (typeof raw.setChatDescription !== 'function') throw new AuthError('underlying client cannot set chat descriptions');
    return raw.setChatDescription(chatId, description);
  }

  /** Set chat photo/video. `params`: `{ type?: 'photo'|'video', photo?, video? }` (forwarded). */
  async setChatPhoto(chatId, params = {}) {
    const raw = this._requireRaw('edit chats');
    if (typeof raw.setChatPhoto !== 'function') throw new AuthError('underlying client cannot set chat photos');
    return raw.setChatPhoto({ chatId, type: 'photo', ...params });
  }

  async deleteChatPhoto(chatId) {
    const raw = this._requireRaw('edit chats');
    if (typeof raw.deleteChatPhoto !== 'function') throw new AuthError('underlying client cannot delete chat photos');
    return raw.deleteChatPhoto(chatId);
  }

  /** Set (or clear with `null`) a public username. */
  async setChatUsername(chatId, username) {
    const raw = this._requireRaw('edit chats');
    if (typeof raw.setChatUsername !== 'function') throw new AuthError('underlying client cannot set chat usernames');
    return raw.setChatUsername(chatId, username);
  }

  /** Delete a legacy group chat you own. */
  async deleteGroup(chatId) {
    const raw = this._requireRaw('delete chats');
    if (typeof raw.deleteGroup !== 'function') throw new AuthError('underlying client cannot delete groups');
    return raw.deleteGroup(chatId);
  }

  /** Delete a supergroup you own. */
  async deleteSupergroup(chatId) {
    const raw = this._requireRaw('delete chats');
    if (typeof raw.deleteSupergroup !== 'function') throw new AuthError('underlying client cannot delete supergroups');
    return raw.deleteSupergroup(chatId);
  }

  /** Delete a channel you own. */
  async deleteChannel(chatId) {
    const raw = this._requireRaw('delete chats');
    if (typeof raw.deleteChannel !== 'function') throw new AuthError('underlying client cannot delete channels');
    return raw.deleteChannel(chatId);
  }

  /** Ban a member (requires admin rights). `params`: `{ untilDate, revokeMessages, … }`. */
  async banChatMember(chatId, participantId, params = {}) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.banChatMember !== 'function') throw new AuthError('underlying client cannot ban members');
    return raw.banChatMember({ chatId, participantId, ...params });
  }

  /** Unban a member (they may rejoin via public link/invite). */
  async unbanChatMember(chatId, participantId) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.unbanChatMember !== 'function') throw new AuthError('underlying client cannot unban members');
    return raw.unbanChatMember({ chatId, participantId });
  }

  /** Kick a member (ban + immediate unban). */
  async kickChatMember(chatId, userId) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.kickChatMember !== 'function') throw new AuthError('underlying client cannot kick members');
    return raw.kickChatMember({ chatId, userId });
  }

  /**
   * Restrict a member. `params.restrictions` is mtcute's permissions
   * object (see their docs); `{ untilDate }` optional.
   */
  async restrictChatMember(chatId, userId, params = {}) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.restrictChatMember !== 'function') throw new AuthError('underlying client cannot restrict members');
    return raw.restrictChatMember({ chatId, userId, ...params });
  }

  /** Grant/remove admin rights. `rights` is mtcute's admin-rights object. */
  async editAdminRights(chatId, userId, rights) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.editAdminRights !== 'function') throw new AuthError('underlying client cannot edit admin rights');
    return raw.editAdminRights({ chatId, userId, rights });
  }

  /** Single chat member lookup (null when not a member). */
  async getChatMember(chatId, userId) {
    const raw = this._requireRaw('read members');
    if (typeof raw.getChatMember !== 'function') throw new AuthError('underlying client cannot read members');
    return raw.getChatMember({ chatId, userId });
  }

  /** Set supergroup slow-mode delay in seconds (0 disables). */
  async setSlowMode(chatId, seconds) {
    const raw = this._requireRaw('moderate chats');
    if (typeof raw.setSlowMode !== 'function') throw new AuthError('underlying client cannot set slow mode');
    return raw.setSlowMode(chatId, seconds);
  }

  // ── Contacts ───────────────────────────────────────────────────────

  /** All contacts (users only). */
  async getContacts() {
    const raw = this._requireRaw('read contacts');
    if (typeof raw.getContacts !== 'function') throw new AuthError('underlying client cannot read contacts');
    return raw.getContacts();
  }

  /**
   * Add a contact. Accepts `(userId, firstName, lastName?)`
   * or a single params object `{ userId, firstName, lastName? }`.
   */
  async addContact(userIdOrParams, firstName, lastName) {
    const raw = this._requireRaw('add contacts');
    if (typeof raw.addContact !== 'function') throw new AuthError('underlying client cannot add contacts');
    const params = typeof userIdOrParams === 'object' && userIdOrParams !== null
      ? userIdOrParams
      : { userId: userIdOrParams, firstName, lastName };
    return raw.addContact(params);
  }

  /** Delete contacts by id/username. Returns the deleted users. */
  async deleteContacts(userIds) {
    const raw = this._requireRaw('delete contacts');
    if (typeof raw.deleteContacts !== 'function') throw new AuthError('underlying client cannot delete contacts');
    return raw.deleteContacts(userIds);
  }

  /** Import contacts (`[{ phoneNumber, firstName, lastName? }]`). */
  async importContacts(contacts) {
    const raw = this._requireRaw('import contacts');
    if (typeof raw.importContacts !== 'function') throw new AuthError('underlying client cannot import contacts');
    return raw.importContacts(contacts);
  }

  /** Block a user (they can no longer message you). */
  async blockUser(id) {
    const raw = this._requireRaw('block users');
    if (typeof raw.blockUser !== 'function') throw new AuthError('underlying client cannot block users');
    return raw.blockUser(id);
  }

  /** Unblock a user. */
  async unblockUser(id) {
    const raw = this._requireRaw('unblock users');
    if (typeof raw.unblockUser !== 'function') throw new AuthError('underlying client cannot unblock users');
    return raw.unblockUser(id);
  }

  // ── Bots ───────────────────────────────────────────────────────────

  /** Bot info (description, short description, commands…). Bots: own; users: any owned bot. */
  async getBotInfo(params = {}) {
    const raw = this._requireRaw('read bot info');
    if (typeof raw.getBotInfo !== 'function') throw new AuthError('underlying client cannot read bot info');
    return raw.getBotInfo(params);
  }

  /** Update bot info. `params`: `{ bot?, name?, description?, shortDescription? }`. */
  async setBotInfo(params = {}) {
    const raw = this._requireRaw('edit bot info');
    if (typeof raw.setBotInfo !== 'function') throw new AuthError('underlying client cannot edit bot info');
    return raw.setBotInfo(params);
  }

  /**
   * Current BotFather command menu as plain `{ command, description }[]`.
   * Pair with {@link Client#setCommands}.
   */
  async myCommands(params) {
    const raw = this._requireRaw('read bot commands');
    if (typeof raw.getMyCommands !== 'function') throw new AuthError('underlying client cannot read bot commands');
    const list = await raw.getMyCommands(params);
    return (list ?? []).map((c) => ({ command: c.command, description: c.description ?? '' }));
  }

  /** Delete the bot command menu for a scope (bots only). */
  async deleteMyCommands(params) {
    const raw = this._requireRaw('delete bot commands');
    if (typeof raw.deleteMyCommands !== 'function') throw new AuthError('underlying client cannot delete bot commands');
    return raw.deleteMyCommands(params);
  }

  // ── Forum topics ───────────────────────────────────────────────────

  /** One page of forum topics (array with `.total` and opaque `.next`). */
  async getForumTopics(chatId, params) {
    const raw = this._requireRaw('read forum topics');
    if (typeof raw.getForumTopics !== 'function') throw new AuthError('underlying client cannot read forum topics');
    return raw.getForumTopics(chatId, params);
  }

  /** Collect forum topics across pages. */
  async collectForumTopics(chatId, options = {}) {
    const limit = Math.max(0, options.limit ?? 100);
    const out = [];
    let offset;
    while (out.length < limit) {
      const page = await this.getForumTopics(chatId, {
        query: options.query,
        limit: Math.min(100, limit - out.length),
        offset,
      });
      if (!page?.length) break;
      out.push(...page);
      offset = page.next;
      if (!offset) break;
    }
    return out;
  }

  /** Create a forum topic. `opts`: `{ icon, sendAs }` (icon = RGB color number or custom emoji id). */
  async createForumTopic(chatId, title, opts = {}) {
    const raw = this._requireRaw('manage forum topics');
    if (typeof raw.createForumTopic !== 'function') throw new AuthError('underlying client cannot create forum topics');
    return raw.createForumTopic({ chatId, title, ...opts });
  }

  /** Edit a forum topic (title/icon/closed/hidden flags via `params`). */
  async editForumTopic(chatId, topicId, params = {}) {
    const raw = this._requireRaw('manage forum topics');
    if (typeof raw.editForumTopic !== 'function') throw new AuthError('underlying client cannot edit forum topics');
    return raw.editForumTopic({ chatId, topicId, ...params });
  }

  /** Pin/unpin a forum topic. */
  async toggleForumTopicPinned(chatId, topicId, pinned = true) {
    const raw = this._requireRaw('manage forum topics');
    if (typeof raw.toggleForumTopicPinned !== 'function') throw new AuthError('underlying client cannot pin forum topics');
    return raw.toggleForumTopicPinned({ chatId, topicId, pinned });
  }

  /** Close/reopen a forum topic. */
  async toggleForumTopicClosed(chatId, topicId, closed = true) {
    const raw = this._requireRaw('manage forum topics');
    if (typeof raw.toggleForumTopicClosed !== 'function') throw new AuthError('underlying client cannot close forum topics');
    return raw.toggleForumTopicClosed({ chatId, topicId, closed });
  }

  // ── Invite links ───────────────────────────────────────────────────

  /** One page of invite links (array with `.total` and opaque `.next`). */
  async getInviteLinks(chatId, params) {
    const raw = this._requireRaw('read invite links');
    if (typeof raw.getInviteLinks !== 'function') throw new AuthError('underlying client cannot read invite links');
    return raw.getInviteLinks(chatId, params);
  }

  /** Collect invite links across pages. */
  async collectInviteLinks(chatId, options = {}) {
    const limit = Math.max(0, options.limit ?? 100);
    const out = [];
    let offset;
    while (out.length < limit) {
      const page = await this.getInviteLinks(chatId, {
        admin: options.admin,
        revoked: options.revoked,
        limit: Math.min(100, limit - out.length),
        offset,
      });
      if (!page?.length) break;
      out.push(...page);
      offset = page.next;
      if (!offset) break;
    }
    return out;
  }

  /** Edit an invite link (expiry, usage limit, approval, name…). */
  async editInviteLink(chatId, link, params = {}) {
    const raw = this._requireRaw('edit invite links');
    if (typeof raw.editInviteLink !== 'function') throw new AuthError('underlying client cannot edit invite links');
    return raw.editInviteLink({ chatId, link, ...params });
  }

  /** Revoke an invite link. Returns the revoked link object. */
  async revokeInviteLink(chatId, link) {
    const raw = this._requireRaw('revoke invite links');
    if (typeof raw.revokeInviteLink !== 'function') throw new AuthError('underlying client cannot revoke invite links');
    return raw.revokeInviteLink(chatId, link);
  }

  /** Export (create or fetch) the primary invite link of a chat. */
  async exportInviteLink(chatId) {
    const raw = this._requireRaw('read invite links');
    if (typeof raw.exportInviteLink !== 'function') throw new AuthError('underlying client cannot export invite links');
    return raw.exportInviteLink(chatId);
  }

  /** The primary (permanent) invite link of a chat. */
  async getPrimaryInviteLink(chatId) {
    const raw = this._requireRaw('read invite links');
    if (typeof raw.getPrimaryInviteLink !== 'function') throw new AuthError('underlying client cannot read invite links');
    return raw.getPrimaryInviteLink(chatId);
  }

  // ── Reactions, votes, search, misc ─────────────────────────────────

  /**
   * Set reactions on a message. `emoji` is an emoji string, an array of
   * them, or `null` to remove all reactions.
   * @param {number|string} chatId
   * @param {number} messageId
   * @param {string|string[]|null} emoji
   * @param {object} [opts] `{ big }` big animated reaction
   */
  async sendReaction(chatId, messageId, emoji, opts = {}) {
    const raw = this._requireRaw('send reactions');
    if (typeof raw.sendReaction !== 'function') throw new AuthError('underlying client cannot send reactions');
    return raw.sendReaction({ chatId, message: messageId, emoji, big: opts.big });
  }

  /**
   * Vote in a poll (or retract with `null` options).
   * @param {number|string} chatId
   * @param {number} messageId
   * @param {number[]|null} options answer indexes (0-based)
   */
  async sendVote(chatId, messageId, options) {
    const raw = this._requireRaw('vote in polls');
    if (typeof raw.sendVote !== 'function') throw new AuthError('underlying client cannot vote in polls');
    return raw.sendVote({ chatId, message: messageId, options });
  }

  /**
   * Search messages (globally, or inside one chat).
   * @param {string} query
   * @param {object} [opts] `{ chatId, limit, offset, addOffset, minId, maxId }`
   */
  async searchMessages(query, opts = {}) {
    const raw = this._requireRaw('search messages');
    if (typeof raw.searchMessages !== 'function') throw new AuthError('underlying client cannot search messages');
    return raw.searchMessages({ query, ...opts });
  }

  /** Global search across chats. `opts`: `{ limit, filter, offset, minDate, maxDate }`. */
  async searchGlobal(query, opts = {}) {
    const raw = this._requireRaw('search messages');
    if (typeof raw.searchGlobal !== 'function') throw new AuthError('underlying client cannot search globally');
    return raw.searchGlobal({ query, ...opts });
  }

  /** Preview the link embed Telegram would generate for this text. */
  async getWebPagePreview(text) {
    const raw = this._requireRaw('fetch previews');
    if (typeof raw.getWebPagePreview !== 'function') throw new AuthError('underlying client cannot fetch link previews');
    return raw.getWebPagePreview(text);
  }

  /** Log out of this account/session (destructive — the client is unusable afterwards). */
  async logOut() {
    const raw = this._requireRaw('log out');
    if (typeof raw.logOut !== 'function') throw new AuthError('underlying client cannot log out');
    return raw.logOut();
  }

  /**
   * Upload a file and get a reusable uploaded-file reference
   * (pass to media methods instead of re-uploading the same bytes).
   * @param {any} file path/Buffer/Uint8Array/stream (mtcute UploadFileLike)
   * @param {object} [params] forwarded (`fileName`, `mimeType`, `progressCallback`, …)
   */
  async uploadFile(file, params = {}) {
    const raw = this._requireRaw('upload files');
    if (typeof raw.uploadFile !== 'function') throw new AuthError('underlying client cannot upload files');
    return raw.uploadFile({ file, ...params });
  }

  /** Download a file fully into memory as bytes. */
  async downloadBuffer(location, params) {
    const raw = this._requireRaw('download files');
    if (typeof raw.downloadAsBuffer !== 'function') throw new AuthError('underlying client cannot download to buffer');
    return raw.downloadAsBuffer(location, params);
  }

  // ── Full-API delegation helpers ────────────────────────────────────
  // Everything below is thin, faithful delegation to the equally-named
  // mtcute method (argument shapes documented per method), so the whole
  // high-level surface is reachable through one consistent client.

  /** Delegate to a raw mtcute method, with a friendly not-started error. */
  async _delegate(name, action, ...args) {
    const raw = this._requireRaw(action);
    const fn = raw[name];
    if (typeof fn !== 'function') throw new AuthError(`underlying client does not support ${name}()`);
    return fn.apply(raw, args);
  }

  /** Synchronous variant of {@link Client#_delegate} (iterators, sync checks). */
  _delegateSync(name, action, ...args) {
    const raw = this._requireRaw(action);
    const fn = raw[name];
    if (typeof fn !== 'function') throw new AuthError(`underlying client does not support ${name}()`);
    return fn.apply(raw, args);
  }

  /** Build an InputMessageId target from chat + message id (or pass objects through). */
  _msgTarget(chatIdOrMessage, messageId) {
    if (chatIdOrMessage !== null && typeof chatIdOrMessage === 'object' && messageId === undefined) {
      return chatIdOrMessage; // already a Message or { chatId, message }
    }
    return { chatId: chatIdOrMessage, message: messageId };
  }

  // ── Auth & password (none-interactive primitives) ──────────────────

  /** Hint of the current 2FA password, if one is set. */
  async getPasswordHint() { return this._delegate('getPasswordHint', 'read password hint'); }

  /** Whether the given 2FA password matches (string or params object). */
  async checkPassword(passwordOrParams) {
    const params = typeof passwordOrParams === 'string' ? { password: passwordOrParams } : passwordOrParams;
    return this._delegate('checkPassword', 'check password', params);
  }

  /** Recover a forgotten 2FA password with an email recovery code. */
  async recoverPassword(recoveryCodeOrParams) {
    const params = typeof recoveryCodeOrParams === 'string'
      ? { recoveryCode: recoveryCodeOrParams }
      : recoveryCodeOrParams;
    return this._delegate('recoverPassword', 'recover password', params);
  }

  /** Request a fresh recovery email code. */
  async sendRecoveryCode() { return this._delegate('sendRecoveryCode', 'request recovery code'); }

  /** Cancel a pending password-recovery email. */
  async cancelPasswordEmail() { return this._delegate('cancelPasswordEmail', 'cancel recovery email'); }

  /** Resend the password-recovery email. */
  async resendPasswordEmail() { return this._delegate('resendPasswordEmail', 'resend recovery email'); }

  /** Confirm a new password-recovery email address by code. */
  async verifyPasswordEmail(code) { return this._delegate('verifyPasswordEmail', 'verify password email', code); }

  /** Change the 2FA password. Accepts `(current, next, hint?)` or a params object. */
  async changeCloudPassword(currentOrParams, nextPassword, newHint) {
    const params = typeof currentOrParams === 'string'
      ? { currentPassword: currentOrParams, newPassword: String(nextPassword ?? ''), newHint }
      : currentOrParams;
    return this._delegate('changeCloudPassword', 'change password', params);
  }

  /** Enable 2FA. Accepts `(password, hint?)` or a params object. */
  async enableCloudPassword(passwordOrParams, hint) {
    const params = typeof passwordOrParams === 'string'
      ? { password: passwordOrParams, hint }
      : passwordOrParams;
    return this._delegate('enableCloudPassword', 'enable password', params);
  }

  /** Remove 2FA entirely (password required). */
  async removeCloudPassword(password) { return this._delegate('removeCloudPassword', 'remove password', password); }

  /** Send a login code to a phone. Returns SentCode (or the user if already authorized). */
  async sendCode(phoneOrParams, params) {
    const merged = typeof phoneOrParams === 'string' ? { phone: phoneOrParams, ...params } : phoneOrParams;
    return this._delegate('sendCode', 'send login code', merged);
  }

  /** Resend a login code. Accepts `(phone, phoneCodeHash)` or a params object. */
  async resendCode(phoneOrParams, phoneCodeHash) {
    const params = typeof phoneOrParams === 'string'
      ? { phone: phoneOrParams, phoneCodeHash }
      : phoneOrParams;
    return this._delegate('resendCode', 'resend login code', params);
  }

  /** Complete phone login. Params: `{ phone, phoneCodeHash, phoneCode }`. */
  async signIn(params) { return this._delegate('signIn', 'sign in', params); }

  /** Sign in with a bot token (alternative to start({ botToken })). */
  async signInBot(token) { return this._delegate('signInBot', 'sign in as bot', token); }

  /** Sign in via QR flow. Params include `qrCodeHandler(url, expires)`. */
  async signInQr(params) { return this._delegate('signInQr', 'sign in via QR', params); }

  /** Whether a peer object is this account itself. */
  isSelfPeer(peer) { return this._delegateSync('isSelfPeer', 'check peers', peer); }

  // ── Bots, games, widgets ───────────────────────────────────────────

  /** Answer a bot guest-chat query (bots only). */
  async answerBotGuestChatQuery(queryId, result) {
    return this._delegate('answerBotGuestChatQuery', 'answer guest queries', queryId, result);
  }

  /** Approve/decline a chat join request via a guard bot (bots only). */
  async answerChatJoinRequestQuery(queryId, answer) {
    return this._delegate('answerChatJoinRequestQuery', 'answer join requests', queryId, answer);
  }

  /** Answer a pre-checkout query for payments (bots only). */
  async answerPreCheckoutQuery(queryId, params) {
    return this._delegate('answerPreCheckoutQuery', 'answer pre-checkout', queryId, params);
  }

  /** Check whether a bot username is available/too taken. */
  async checkBotUsername(username, params) {
    return this._delegate('checkBotUsername', 'check bot usernames', username, params);
  }

  /** Create a new bot under a manager bot (bots only). Params forwarded. */
  async createBot(params) { return this._delegate('createBot', 'create bots', params); }

  /** Add an additional username to a bot you own. */
  async addBotUsername(botId, username) {
    return this._delegate('addBotUsername', 'manage bot usernames', botId, username);
  }

  /** Remove an additional username from a bot you own. */
  async removeBotUsername(botId, username) {
    return this._delegate('removeBotUsername', 'manage bot usernames', botId, username);
  }

  /** Current menu button configured for a user (bots only). */
  async getBotMenuButton(user) { return this._delegate('getBotMenuButton', 'read menu buttons', user); }

  /** Set the menu button shown to a user (bots only). */
  async setBotMenuButton(user, button) {
    return this._delegate('setBotMenuButton', 'set menu buttons', user, button);
  }

  /** Simulate a callback button press and get the answer (users only). */
  async getCallbackAnswer(params) { return this._delegate('getCallbackAnswer', 'simulate callbacks', params); }

  /** Fetch the message behind a callback query (bots only). */
  async getCallbackQueryMessage(id) {
    return this._delegate('getCallbackQueryMessage', 'resolve callback messages', id);
  }

  /** High scores for a game message. Accepts `(chatId, messageId, userId?)` or a params object. */
  async getGameHighScores(chatIdOrParams, messageId, userId) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object' && ('chatId' in chatIdOrParams || 'message' in chatIdOrParams))
      ? chatIdOrParams
      : { ...this._msgTarget(chatIdOrParams, messageId), userId };
    return this._delegate('getGameHighScores', 'read game scores', params);
  }

  /** High scores for an inline game message. */
  async getInlineGameHighScores(messageId, userId) {
    return this._delegate('getInlineGameHighScores', 'read game scores', messageId, userId);
  }

  /** Set a game score on a chat message. Accepts positional or params form. */
  async setGameScore(chatIdOrParams, messageId, userId, score, opts = {}) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object' && ('chatId' in chatIdOrParams || 'message' in chatIdOrParams))
      ? chatIdOrParams
      : { ...this._msgTarget(chatIdOrParams, messageId), userId, score, ...opts };
    return this._delegate('setGameScore', 'set game scores', params);
  }

  /** Set a game score on an inline message. */
  async setInlineGameScore(messageId, userId, score, opts = {}) {
    return this._delegate('setInlineGameScore', 'set game scores', { messageId, userId, score, ...opts });
  }

  /** Managed-bot access settings for a bot id. */
  async getManagedBotAccessSettings(botId) {
    return this._delegate('getManagedBotAccessSettings', 'read managed bots', botId);
  }

  /** Update managed-bot access settings. */
  async setManagedBotAccessSettings(botId, params) {
    return this._delegate('setManagedBotAccessSettings', 'edit managed bots', botId, params);
  }

  /** Token of a managed bot (optionally revoked/regenerated). */
  async getManagedBotToken(botId, params) {
    return this._delegate('getManagedBotToken', 'read managed bots', botId, params);
  }

  /** Get a prepared keyboard button object by id (users only). */
  async getPreparedKeyboardButton(botId, preparedId) {
    return this._delegate('getPreparedKeyboardButton', 'resolve keyboard buttons', botId, preparedId);
  }

  /** Prepare a keyboard button for sharing (users only). Returns prepared id. */
  async prepareKeyboardButton(userId, button) {
    return this._delegate('prepareKeyboardButton', 'prepare keyboard buttons', userId, button);
  }

  /** Prepare an inline message for sending in another chat (users only). */
  async prepareInlineMessage(params) {
    return this._delegate('prepareInlineMessage', 'prepare inline messages', params);
  }

  /** Grant/revoke a bot's emoji-status permission (users only). */
  async toggleEmojiStatusPermission(userId, allow) {
    return this._delegate('toggleEmojiStatusPermission', 'toggle emoji permissions', { userId, allow });
  }

  /** Open a webview (users only). `params` forwarded as-is. */
  async openWebview(params) { return this._delegate('openWebview', 'open webviews', params); }

  /** Open the join-confirmation webview returned by joinChat (users only). */
  async openJoinChatWebview(params) {
    return this._delegate('openJoinChatWebview', 'open webviews', params);
  }

  /** Close an opened webview. */
  async closeWebview(webview) { return this._delegate('closeWebview', 'close webviews', webview); }

  /** Answer a widget query with a result string (bots, widget context). */
  async answerWidgetQuery(queryId, result) {
    return this._delegate('answerWidgetQuery', 'answer widget queries', queryId, result);
  }

  /** Decode a widget's HTML payload to a string. */
  decodeWidgetHtml(widget) { return this._delegateSync('decodeWidgetHtml', 'decode widgets', widget); }

  /** Update an inline message's widget data. */
  async editInlineMessageWidgetData(params) {
    return this._delegate('editInlineMessageWidgetData', 'edit widget data', params);
  }

  /** Update a message's widget data. Accepts `(chatId, messageId, params?)` or params. */
  async editMessageWidgetData(chatIdOrParams, messageId, params = {}) {
    const merged = (chatIdOrParams && typeof chatIdOrParams === 'object' && ('chatId' in chatIdOrParams || 'message' in chatIdOrParams))
      ? chatIdOrParams
      : { ...this._msgTarget(chatIdOrParams, messageId), ...params };
    return this._delegate('editMessageWidgetData', 'edit widget data', merged);
  }

  /** Update shared widget state by widget id. */
  async editSharedWidgetData(params) {
    return this._delegate('editSharedWidgetData', 'edit widget data', params);
  }

  /** Fetch shared widget state (null when unchanged). Accepts positional or params. */
  async getWidgetPublicData(chatIdOrParams, messageId, params = {}) {
    const merged = (chatIdOrParams && typeof chatIdOrParams === 'object' && ('chatId' in chatIdOrParams || 'message' in chatIdOrParams))
      ? chatIdOrParams
      : { ...this._msgTarget(chatIdOrParams, messageId), ...params };
    return this._delegate('getWidgetPublicData', 'read widget data', merged);
  }

  /** Ask a widget query and wait for the bot's answer. Accepts positional or params. */
  async getWidgetQueryAnswer(chatIdOrParams, messageId, data, params = {}) {
    const merged = (chatIdOrParams && typeof chatIdOrParams === 'object' && ('chatId' in chatIdOrParams || 'message' in chatIdOrParams))
      ? chatIdOrParams
      : { ...this._msgTarget(chatIdOrParams, messageId), data, ...params };
    return this._delegate('getWidgetQueryAnswer', 'query widgets', merged);
  }

  // ── Chats, communities, folders (extended) ─────────────────────────

  /** Add members to a chat (optionally forwarding recent history). */
  async addChatMembers(chatId, users, params) {
    return this._delegate('addChatMembers', 'add chat members', chatId, users, params);
  }

  /** Delete a participant's messages in a chat (admin rights required). */
  async deleteUserHistory(chatIdOrParams, participantId) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, participantId };
    return this._delegate('deleteUserHistory', 'delete user history', params);
  }

  /** Edit a member's admin rank/title in a chat. */
  async editChatMemberRank(chatIdOrParams, participantId, rank) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, participantId, rank };
    return this._delegate('editChatMemberRank', 'edit member ranks', params);
  }

  /** Event log entries of a chat (admin actions, joins, edits…). */
  async getChatEventLog(chatId, params) {
    return this._delegate('getChatEventLog', 'read chat events', chatId, params);
  }

  /** Async iterator over the chat event log. */
  iterChatEventLog(chatId, params) {
    return this._delegateSync('iterChatEventLog', 'read chat events', chatId, params);
  }

  /** Preview a chat by invite link (title, participants count, …). */
  async getChatPreview(inviteLink) {
    return this._delegate('getChatPreview', 'preview chats', inviteLink);
  }

  /** Fetch several chats at once (nulls for inaccessible ones). */
  async getChats(chatIds) { return this._delegate('getChats', 'read chats', chatIds); }

  /** Fetch several peers (users/chats) at once. */
  async getPeers(chatIds) { return this._delegate('getPeers', 'read peers', chatIds); }

  /** Who becomes creator after the owner leaves (owner = current account). */
  async getCreatorAfterLeave(chatId) {
    return this._delegate('getCreatorAfterLeave', 'read chats', chatId);
  }

  /** Author of a message (users only). Accepts `(chatId, messageId)` or a Message. */
  async getMessageAuthor(chatIdOrMessage, messageId) {
    const target = this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getMessageAuthor', 'read message authors', target);
  }

  /** Similar public channels to a given channel. */
  async getSimilarChannels(channel) {
    return this._delegate('getSimilarChannels', 'find similar channels', channel);
  }

  /** Reorder a peer's usernames. */
  async reorderUsernames(peerId, order) {
    return this._delegate('reorderUsernames', 'reorder usernames', peerId, order);
  }

  /** Save (or clear with `null`) a message draft in a chat. */
  async saveDraft(chatId, draft) {
    return this._delegate('saveDraft', 'save drafts', chatId, draft);
  }

  /** Update profile accent color (account or chat). `params` forwarded. */
  async setChatColor(params) { return this._delegate('setChatColor', 'set chat colors', params); }

  /** Default permissions for new members. `restrictions` is mtcute's banned-rights object. */
  async setChatDefaultPermissions(chatId, restrictions) {
    return this._delegate('setChatDefaultPermissions', 'set chat permissions', chatId, restrictions);
  }

  /** Auto-delete period (seconds) for new messages in a chat. */
  async setChatTtl(chatId, period) {
    return this._delegate('setChatTtl', 'set chat TTL', chatId, period);
  }

  /** Enable/disable content protection (forwarding/saving) in a chat. */
  async toggleContentProtection(chatId, enabled, params) {
    return this._delegate('toggleContentProtection', 'toggle content protection', chatId, enabled, params);
  }

  /** Toggle a Fragment username on a peer. `params` forwarded. */
  async toggleFragmentUsername(params) {
    return this._delegate('toggleFragmentUsername', 'toggle Fragment usernames', params);
  }

  /** Toggle join-request approval mode (guard-bot groups). */
  async toggleJoinRequests(chatId, enabled, params) {
    return this._delegate('toggleJoinRequests', 'toggle join requests', chatId, enabled, params);
  }

  /** Toggle "only members can send messages" for anonymous-group chats. */
  async toggleJoinToSend(chatId, enabled) {
    return this._delegate('toggleJoinToSend', 'toggle join-to-send', chatId, enabled);
  }

  /** Transfer chat ownership. Accepts `(chatId, newOwnerId)` or a params object. */
  async transferChatOwnership(chatIdOrParams, newOwnerId) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, newOwnerId };
    return this._delegate('transferChatOwnership', 'transfer ownership', params);
  }

  /** Remove restrictions from a member (unban with content restore). */
  async unrestrictChatMember(chatIdOrParams, participantId) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, participantId };
    return this._delegate('unrestrictChatMember', 'unrestrict members', params);
  }

  /** Ban a participant from a community (all linked chats). */
  async banCommunityParticipant(communityIdOrParams, participantId, params = {}) {
    const merged = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, participantId, ...params };
    return this._delegate('banCommunityParticipant', 'moderate communities', merged);
  }

  /** Unban a participant from a community. */
  async unbanCommunityParticipant(communityIdOrParams, participantId) {
    const params = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, participantId };
    return this._delegate('unbanCommunityParticipant', 'moderate communities', params);
  }

  /** Create a community linking an existing chat. `params` forwarded. */
  async createCommunity(params) { return this._delegate('createCommunity', 'create communities', params); }

  /** Pending link requests to a community (one page). */
  async getCommunityLinkRequests(communityId, params) {
    return this._delegate('getCommunityLinkRequests', 'read communities', communityId, params);
  }

  /** Collect pending community link requests across pages. */
  async collectCommunityLinkRequests(communityId, options = {}) {
    const limit = Math.max(0, options.limit ?? 100);
    const out = [];
    let offset;
    while (out.length < limit) {
      const page = await this.getCommunityLinkRequests(communityId, {
        limit: Math.min(100, limit - out.length),
        offset,
      });
      if (!page?.length) break;
      out.push(...page);
      offset = page.next;
      if (!offset) break;
    }
    return out;
  }

  /** Chats of a community participant. `params` forwarded. */
  async getCommunityParticipantChats(params) {
    return this._delegate('getCommunityParticipantChats', 'read communities', params);
  }

  /** Communities this account belongs to. */
  async getJoinedCommunities() {
    return this._delegate('getJoinedCommunities', 'read communities');
  }

  /** Approve/decline one community link request. */
  async hideCommunityLinkRequest(communityIdOrParams, peerId, action) {
    const params = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, peerId, action };
    return this._delegate('hideCommunityLinkRequest', 'moderate communities', params);
  }

  /** Approve/decline ALL pending community link requests. */
  async hideAllCommunityLinkRequests(communityIdOrParams, action) {
    const params = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, action };
    return this._delegate('hideAllCommunityLinkRequests', 'moderate communities', params);
  }

  /** Link a chat to a community (or update its visibility). */
  async linkCommunityPeer(communityIdOrParams, peerId, params = {}) {
    const merged = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, peerId, ...params };
    return this._delegate('linkCommunityPeer', 'link communities', merged);
  }

  /** Unlink a chat from a community. */
  async unlinkCommunityPeer(communityIdOrParams, peerId) {
    const params = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, peerId };
    return this._delegate('unlinkCommunityPeer', 'link communities', params);
  }

  /** Collapse/expand a community in the chat list. */
  async toggleCommunityCollapsed(communityIdOrParams, collapsed) {
    const params = (communityIdOrParams && typeof communityIdOrParams === 'object')
      ? communityIdOrParams
      : { communityId: communityIdOrParams, collapsed };
    return this._delegate('toggleCommunityCollapsed', 'toggle communities', params);
  }

  /** Export a no-paid-messages token for a user (params forwarded). */
  async exportNoPaidMessagesToken(params) {
    return this._delegate('exportNoPaidMessagesToken', 'export paid-message tokens', params);
  }

  /** Import a no-paid-messages token to message a user for free. */
  async importNoPaidMessagesToken(userId, token) {
    return this._delegate('importNoPaidMessagesToken', 'import paid-message tokens', userId, token);
  }

  /** Attach a note to a contact. */
  async setContactNote(userId, note) {
    return this._delegate('setContactNote', 'set contact notes', userId, note);
  }

  // ── Folders ────────────────────────────────────────────────────────

  /** Create a dialog folder. `folder` is a TL dialog-filter object (title required). */
  async createFolder(folder) { return this._delegate('createFolder', 'create folders', folder); }

  /** Delete a folder by id/filter object. */
  async deleteFolder(id) { return this._delegate('deleteFolder', 'delete folders', id); }

  /** Edit a folder. `params` forwarded (folder/id/title…). */
  async editFolder(params) { return this._delegate('editFolder', 'edit folders', params); }

  /** Find a folder by title/emoji/id. */
  async findFolder(params) { return this._delegate('findFolder', 'find folders', params); }

  /** All dialog filters (folders), raw TL shape. */
  async getFolders() { return this._delegate('getFolders', 'read folders'); }

  /** Dialogs for the given peers (nulls where absent). */
  async getPeerDialogs(peers) { return this._delegate('getPeerDialogs', 'read dialogs', peers); }

  /** Set the order of folder ids. */
  async setFoldersOrder(order) { return this._delegate('setFoldersOrder', 'order folders', order); }

  /** Preview a chatlist (folder invite) link. */
  async getChatlistPreview(link) { return this._delegate('getChatlistPreview', 'preview chatlists', link); }

  // ── Ephemeral messages & welcome messages ──────────────────────────

  /** Delete an ephemeral (guest-chat) message. `params` forwarded. */
  async deleteEphemeralMessage(params) {
    return this._delegate('deleteEphemeralMessage', 'delete ephemeral messages', params);
  }

  /** Edit an ephemeral message. `params` forwarded. */
  async editEphemeralMessage(params) {
    return this._delegate('editEphemeralMessage', 'edit ephemeral messages', params);
  }

  /** Answer data for an ephemeral callback query. `params` forwarded. */
  async getEphemeralCallbackAnswer(params) {
    return this._delegate('getEphemeralCallbackAnswer', 'answer ephemeral callbacks', params);
  }

  /** Welcome messages configured for guest chats in a chat. */
  async getWelcomeMessages(chatId) {
    return this._delegate('getWelcomeMessages', 'read welcome messages', chatId);
  }

  /** Delete one welcome message of a chat. */
  async deleteWelcomeMessage(chatId, messageId) {
    return this._delegate('deleteWelcomeMessage', 'delete welcome messages', chatId, messageId);
  }

  /** Delete all welcome messages of a chat. */
  async deleteAllWelcomeMessages(chatId) {
    return this._delegate('deleteAllWelcomeMessages', 'delete welcome messages', chatId);
  }

  /**
   * Send an ephemeral (guest-chat) message.
   * `chatId` may be `null` for guest chats. `opts.parseMode` applies to text.
   */
  async sendEphemeralMessage(chatId, receiverId, text, opts = {}) {
    const { parseMode, ...params } = opts;
    return this._delegate('sendEphemeralMessage', 'send ephemeral messages', chatId, receiverId, parseText(this._mtcute, text, parseMode), params);
  }

  /** Resolve keyboard→replyMarkup for send-variant opts, returning { parseMode, params }. */
  _prepSendOpts(opts = {}) {
    const { parseMode, keyboard, replyKeyboard, ...params } = opts;
    if (params.replyMarkup === undefined) {
      if (replyKeyboard !== undefined) {
        const rows = typeof replyKeyboard.build === 'function' ? replyKeyboard.build() : replyKeyboard;
        if (Array.isArray(rows) && rows.length) params.replyMarkup = toReplyMarkup(rows, this._mtcute);
      } else if (keyboard !== undefined) {
        const rows = typeof keyboard.build === 'function' ? keyboard.build() : keyboard;
        if (Array.isArray(rows) && rows.length) params.replyMarkup = toInlineMarkup(rows, this._mtcute);
      }
    }
    return { parseMode, params };
  }

  /** Parse an opts.caption (when present) according to parseMode. */
  _prepCaption(opts = {}) {
    const { parseMode, params } = this._prepSendOpts(opts);
    if (params.caption !== undefined) params.caption = parseText(this._mtcute, params.caption, parseMode);
    return params;
  }

  // ── Message-relative sends (answer/comment/reply/quote) ────────────

  /** Send text to the same chat as `message`. */
  async answerText(message, text, opts = {}) {
    const { parseMode, params } = this._prepSendOpts(opts);
    return this._delegate('answerText', 'answer messages', message, parseText(this._mtcute, text, parseMode), params);
  }

  /** Send a text comment under `message` (channel discussion). */
  async commentText(message, text, opts = {}) {
    const { parseMode, params } = this._prepSendOpts(opts);
    return this._delegate('commentText', 'comment messages', message, parseText(this._mtcute, text, parseMode), params);
  }

  /** Send text in reply to `message`. */
  async replyText(message, text, opts = {}) {
    const { parseMode, params } = this._prepSendOpts(opts);
    return this._delegate('replyText', 'reply to messages', message, parseText(this._mtcute, text, parseMode), params);
  }

  /** Reply quoting `text` from `message` (quote fields via opts). */
  async quoteWithText(message, text, opts = {}) {
    const { parseMode, params } = this._prepSendOpts(opts);
    return this._delegate('quoteWithText', 'quote messages', message, { ...params, text: parseText(this._mtcute, text, parseMode) });
  }

  /** Send media to the same chat as `message`. */
  async answerMedia(message, media, opts = {}) {
    return this._delegate('answerMedia', 'answer media', message, media, this._prepCaption(opts));
  }

  /** Send media as a comment under `message`. */
  async commentMedia(message, media, opts = {}) {
    return this._delegate('commentMedia', 'comment media', message, media, this._prepCaption(opts));
  }

  /** Send media in reply to `message`. */
  async replyMedia(message, media, opts = {}) {
    return this._delegate('replyMedia', 'reply media', message, media, this._prepCaption(opts));
  }

  /** Reply quoting `message` with media. */
  async quoteWithMedia(message, media, opts = {}) {
    const params = this._prepCaption(opts);
    return this._delegate('quoteWithMedia', 'quote media', message, { ...params, media });
  }

  /** Send a media group to the same chat as `message`. */
  async answerMediaGroup(message, medias, opts = {}) {
    const { params } = this._prepSendOpts(opts);
    return this._delegate('answerMediaGroup', 'answer media groups', message, medias, params);
  }

  /** Send a media group as a comment under `message`. */
  async commentMediaGroup(message, medias, opts = {}) {
    const { params } = this._prepSendOpts(opts);
    return this._delegate('commentMediaGroup', 'comment media groups', message, medias, params);
  }

  /** Send a media group in reply to `message`. */
  async replyMediaGroup(message, medias, opts = {}) {
    const { params } = this._prepSendOpts(opts);
    return this._delegate('replyMediaGroup', 'reply media groups', message, medias, params);
  }

  /** Reply quoting `message` with a media group. */
  async quoteWithMediaGroup(message, medias, opts = {}) {
    const { params } = this._prepSendOpts(opts);
    return this._delegate('quoteWithMediaGroup', 'quote media groups', message, { ...params, medias });
  }

  // ── Copy / forward (object forms) ──────────────────────────────────

  /**
   * Copy a message without the forward attribution.
   * Forms: `sendCopy(params)` | `sendCopy(toChatId, fromChatId, messageId, opts?)`.
   */
  async sendCopy(toChatIdOrParams, fromChatId, messageId, opts = {}) {
    const params = (toChatIdOrParams && typeof toChatIdOrParams === 'object' && 'toChatId' in toChatIdOrParams)
      ? toChatIdOrParams
      : { toChatId: toChatIdOrParams, fromChatId, message: messageId, ...opts };
    return this._delegate('sendCopy', 'copy messages', params);
  }

  /**
   * Copy a whole message group.
   * Forms: `sendCopyGroup(params)` | `sendCopyGroup(toChatId, fromChatId, messageIds, opts?)`.
   */
  async sendCopyGroup(toChatIdOrParams, fromChatId, messageIds, opts = {}) {
    const params = (toChatIdOrParams && typeof toChatIdOrParams === 'object' && 'toChatId' in toChatIdOrParams)
      ? toChatIdOrParams
      : { toChatId: toChatIdOrParams, fromChatId, messages: messageIds, ...opts };
    return this._delegate('sendCopyGroup', 'copy message groups', params);
  }

  /** Forward Message objects (all from one chat) to another chat. */
  async forwardMessagesObjects(toChatId, messages, opts = {}) {
    return this._delegate('forwardMessages', 'forward messages', { toChatId, messages, ...opts });
  }

  /** Delete Message objects (alternative to deleteMessages by id). */
  async deleteMessagesObjects(messages, params) {
    return this._delegate('deleteMessages', 'delete messages', messages, params);
  }

  /** Edit an inline message by id (text/media/markup via params). */
  async editInlineMessage(messageIdOrParams, params = {}) {
    const merged = (messageIdOrParams && typeof messageIdOrParams === 'object' && ('messageId' in messageIdOrParams))
      ? messageIdOrParams
      : { messageId: messageIdOrParams, ...params };
    return this._delegate('editInlineMessage', 'edit inline messages', merged);
  }

  // ── Polls, todos, reactions management ─────────────────────────────

  /** Add a suggested answer to a poll. */
  async addPollAnswer(chatIdOrMessage, messageId, answer, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('addPollAnswer', 'add poll answers', { ...target, answer, ...opts });
  }

  /** Delete a suggested poll answer by its option data. */
  async deletePollAnswer(chatIdOrMessage, messageId, option) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined && option === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('deletePollAnswer', 'delete poll answers', { ...target, option });
  }

  /** Close a poll. Returns the resulting Poll object. */
  async closePoll(chatIdOrMessage, messageId, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('closePoll', 'close polls', { ...target, ...opts });
  }

  /** Latest poll results. `opts.poll` may carry the known poll version. */
  async getPollResults(chatIdOrMessage, messageId, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getPollResults', 'read poll results', { ...target, ...opts });
  }

  /** Poll statistics graph (as data). `opts.dark` for dark-theme styling. */
  async getPollStats(chatIdOrMessage, messageId, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getPollStats', 'read poll stats', { ...target, ...opts });
  }

  /** Append items to a todo-list message. */
  async appendTodoList(chatIdOrMessage, messageId, items, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('appendTodoList', 'append todo items', { ...target, items, ...opts });
  }

  /** Mark todo items completed/incomplete. */
  async toggleTodoCompleted(chatIdOrMessage, messageId, completed, incomplete) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('toggleTodoCompleted', 'toggle todo items', { ...target, completed, incomplete });
  }

  /** Remove all reactions of a sender from a message. */
  async deleteMessageReactionsFromSender(chatIdOrMessage, messageId, sender, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('deleteMessageReactionsFromSender', 'delete reactions', { ...target, sender, ...opts });
  }

  /** Delete a sender's recent reactions in a chat. */
  async deleteRecentReactionsFromSender(chatId, senderId) {
    return this._delegate('deleteRecentReactionsFromSender', 'delete reactions', chatId, senderId);
  }

  /** Reactions of a single message by id. `params`: `{ topicId }` for forums. */
  async readReactions(chatId, params) {
    return this._delegate('readReactions', 'read reactions', chatId, params);
  }

  /** Users who reacted to a message (one page). */
  async getReactionUsers(chatIdOrMessage, messageId, params = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getReactionUsers', 'read reaction users', { ...target, ...params });
  }

  /** Collect users who reacted to a message across pages. */
  async collectReactionUsers(chatId, messageId, options = {}) {
    const limit = Math.max(0, options.limit ?? 100);
    const out = [];
    let offset;
    while (out.length < limit) {
      const page = await this.getReactionUsers(chatId, messageId, {
        emoji: options.emoji,
        limit: Math.min(100, limit - out.length),
        offset,
      });
      if (!page?.length) break;
      out.push(...page);
      offset = page.next;
      if (!offset) break;
    }
    return out;
  }

  /** Async iterator over reaction users. */
  iterReactionUsers(chatIdOrMessage, messageId, params = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegateSync('iterReactionUsers', 'read reaction users', { ...target, ...params });
  }

  /** Send a paid (stars) reaction to a message. */
  async sendPaidReaction(chatIdOrMessage, messageId, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('sendPaidReaction', 'send paid reactions', { ...target, ...opts });
  }

  // ── Scheduled, discussion, facts, misc message reads ───────────────

  /** Delete scheduled messages by id. */
  async deleteScheduledMessages(chatId, ids) {
    return this._delegate('deleteScheduledMessages', 'delete scheduled messages', chatId, ids);
  }

  /** All scheduled messages in a chat. */
  async getAllScheduledMessages(chatId) {
    return this._delegate('getAllScheduledMessages', 'read scheduled messages', chatId);
  }

  /** Fetch scheduled messages by id. */
  async getScheduledMessages(chatId, messageIds) {
    return this._delegate('getScheduledMessages', 'read scheduled messages', chatId, messageIds);
  }

  /** Send (publish) scheduled messages now. */
  async sendScheduled(peer, ids) {
    return this._delegate('sendScheduled', 'send scheduled messages', peer, ids);
  }

  /** Message effects available for sending (premium/custom). */
  async getAvailableMessageEffects() {
    return this._delegate('getAvailableMessageEffects', 'list message effects');
  }

  /** The discussion-group message linked to a channel post. */
  async getDiscussionMessage(chatIdOrMessage, messageId) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getDiscussionMessage', 'read discussion messages', target);
  }

  /** Fact checks attached to messages (nulls where none). */
  async getFactCheck(chatId, msgIds) {
    return this._delegate('getFactCheck', 'read fact checks', chatId, msgIds);
  }

  /** All messages of an album/group by any member. */
  async getMessageGroup(chatIdOrMessage, messageId) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('getMessageGroup', 'read message groups', target);
  }

  /** Reactions for Message objects (nulls where unavailable). */
  async getMessageReactions(messages) {
    return this._delegate('getMessageReactions', 'read reactions', messages);
  }

  /** Reactions for messages by id in one chat. */
  async getMessageReactionsById(chatId, messages) {
    return this._delegate('getMessageReactionsById', 'read reactions', chatId, messages);
  }

  /** Fetch messages from peer cache without resolving peers (advanced). */
  async getMessagesUnsafe(messageIds, fromReply = false) {
    return this._delegate('getMessagesUnsafe', 'read messages', messageIds, fromReply);
  }

  /** The message a given message replies to, if any. */
  async getReplyTo(message) {
    return this._delegate('getReplyTo', 'read replies', message);
  }

  /** Polls with unread votes (one page; `.next` is a numeric offset). */
  async getUnreadPollVotes(chatId, params) {
    return this._delegate('getUnreadPollVotes', 'read poll votes', chatId, params);
  }

  /** Async iterator over polls with unread votes. */
  iterUnreadPollVotes(chatId, params) {
    return this._delegateSync('iterUnreadPollVotes', 'read poll votes', chatId, params);
  }

  /** Mark poll votes as read. */
  async readPollVotes(chatId, params) {
    return this._delegate('readPollVotes', 'read poll votes', chatId, params);
  }

  /** Search messages by hashtag (one page). */
  async searchHashtag(hashtag, params) {
    return this._delegate('searchHashtag', 'search hashtags', hashtag, params);
  }

  /** Async iterator over hashtag search results. */
  iterSearchHashtag(hashtag, params) {
    return this._delegateSync('iterSearchHashtag', 'search hashtags', hashtag, params);
  }

  /** Global search over channel posts (one page). */
  async searchPostsGlobal(query, params) {
    return this._delegate('searchPostsGlobal', 'search posts', query, params);
  }

  /** Unpin every pinned message in a chat (optionally one topic). */
  async unpinAllMessages(chatId, params) {
    return this._delegate('unpinAllMessages', 'unpin messages', chatId, params);
  }

  /** Unpin one message. Accepts `(chatId, messageId)` or a Message/target. */
  async unpinMessage(chatIdOrMessage, messageId) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('unpinMessage', 'unpin messages', target);
  }

  /** Approve a suggested post (optionally rescheduling it). */
  async approveSuggestedPost(chatIdOrMessage, messageId, params = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('approveSuggestedPost', 'approve suggested posts', { ...target, ...params });
  }

  /** Decline a suggested post, optionally with a comment. */
  async declineSuggestedPost(chatIdOrMessage, messageId, comment) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    const params = typeof comment === 'object' && comment !== null ? comment : { comment };
    return this._delegate('declineSuggestedPost', 'decline suggested posts', { ...target, ...params });
  }

  /** Translate a message to a language (ISO code). Returns entities text. */
  async translateMessage(chatIdOrMessage, messageId, toLanguage, opts = {}) {
    const target = (chatIdOrMessage && typeof chatIdOrMessage === 'object' && ('chatId' in chatIdOrMessage || 'message' in chatIdOrMessage) && messageId === undefined)
      ? chatIdOrMessage
      : this._msgTarget(chatIdOrMessage, messageId);
    return this._delegate('translateMessage', 'translate messages', { ...target, toLanguage, ...opts });
  }

  /** Translate arbitrary text. Tone via `opts.tone`. */
  async translateText(text, toLanguage, opts) {
    return this._delegate('translateText', 'translate text', text, toLanguage, opts);
  }

  // ── Drafts & files (extended) ──────────────────────────────────────

  /** Create a streaming draft session (bots). `params` forwarded. */
  async createStreamingDraft(chatId, params) {
    return this._delegate('createStreamingDraft', 'create drafts', chatId, params);
  }

  /** Create a rich streaming draft session (bots). `params` forwarded. */
  async createRichStreamingDraft(chatId, params) {
    return this._delegate('createRichStreamingDraft', 'create drafts', chatId, params);
  }

  /** Stop a bot streaming draft. */
  async stopBotDraft(chatId, draftId, params) {
    return this._delegate('stopBotDraft', 'stop drafts', chatId, draftId, params);
  }

  /** Download one precise chunk of a file. `params` forwarded. */
  async downloadChunk(params) {
    return this._delegate('downloadChunk', 'download files', params);
  }

  /** Download a file as an async iterable of byte chunks. */
  downloadAsIterable(location, params) {
    return this._delegateSync('downloadAsIterable', 'download files', location, params);
  }

  /** Download a file as a web-style ReadableStream (with buffering options). */
  downloadAsStream(location, params) {
    return this._delegateSync('downloadAsStream', 'download files', location, params);
  }

  /** Upload/normalize a media input, returning the uploaded media object. */
  async uploadMedia(media, params) {
    return this._delegate('uploadMedia', 'upload media', media, params);
  }

  // ── Forums (extended) ──────────────────────────────────────────────

  /** Fetch forum topics by id (nulls where inaccessible). */
  async getForumTopicsById(chatId, ids) {
    return this._delegate('getForumTopicsById', 'read forum topics', chatId, ids);
  }

  /** Async iterator over forum topics. */
  iterForumTopics(chatId, params) {
    return this._delegateSync('iterForumTopics', 'read forum topics', chatId, params);
  }

  /** Update forum settings: `null` resets, or `{ isForum, … }`. */
  async updateForumSettings(chatId, settings) {
    return this._delegate('updateForumSettings', 'edit forum settings', chatId, settings);
  }

  /** Hide/show the general topic. `params` forwarded. */
  async toggleGeneralTopicHidden(params) {
    return this._delegate('toggleGeneralTopicHidden', 'toggle general topic', params);
  }

  /** Reorder pinned forum topics. */
  async reorderPinnedForumTopics(chatIdOrParams, order) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, order };
    return this._delegate('reorderPinnedForumTopics', 'reorder forum topics', params);
  }

  /** Delete a topic's history. Accepts `(chatId, topicId, params?)`. */
  async deleteForumTopicHistory(chatId, topicId, params) {
    return this._delegate('deleteForumTopicHistory', 'delete topic history', chatId, topicId, params);
  }

  // ── Invite link members & join requests ────────────────────────────

  /** One page of members who joined via an invite link. */
  async getInviteLinkMembers(chatId, params) {
    return this._delegate('getInviteLinkMembers', 'read invite members', chatId, params);
  }

  /** Async iterator over invite-link members. */
  iterInviteLinkMembers(chatId, params) {
    return this._delegateSync('iterInviteLinkMembers', 'read invite members', chatId, params);
  }

  /** A single invite link of a chat by its URL. */
  async getInviteLink(chatId, link) {
    return this._delegate('getInviteLink', 'read invite links', chatId, link);
  }

  /** Approve/decline one join request. Accepts positional or params form. */
  async hideJoinRequest(chatIdOrParams, user, action) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, user, action };
    return this._delegate('hideJoinRequest', 'moderate join requests', params);
  }

  /** Approve/decline ALL pending join requests of a chat. */
  async hideAllJoinRequests(chatIdOrParams, action) {
    const params = (chatIdOrParams && typeof chatIdOrParams === 'object')
      ? chatIdOrParams
      : { chatId: chatIdOrParams, action };
    return this._delegate('hideAllJoinRequests', 'moderate join requests', params);
  }

  // ── Star gifts ─────────────────────────────────────────────────────

  /** Accept (save/convert) a received star gift. `params` forwarded. */
  async acceptStarGift(params) { return this._delegate('acceptStarGift', 'accept star gifts', params); }

  /** Buy a resale star gift by slug. `params` forwarded. */
  async buyResaleGift(params) { return this._delegate('buyResaleGift', 'buy star gifts', params); }

  /** Display a unique gift from a linked TON wallet. `params` forwarded. */
  async displayStarGiftFromLinkedWallet(params) {
    return this._delegate('displayStarGiftFromLinkedWallet', 'display star gifts', params);
  }

  /** Resale listings for a gift archetype (one page). `params` forwarded. */
  async getStarGiftResaleOptions(params) {
    return this._delegate('getStarGiftResaleOptions', 'read star gift resale', params);
  }

  /** Fetch saved star gifts by reference. */
  async getSavedStarGiftsById(gifts) {
    return this._delegate('getSavedStarGiftsById', 'read saved gifts', gifts);
  }

  /** One page of a peer's saved star gifts. `params` forwarded. */
  async getSavedStarGifts(params) {
    return this._delegate('getSavedStarGifts', 'read saved gifts', params);
  }

  /** Async iterator over a peer's saved star gifts. */
  iterSavedStarGifts(params) {
    return this._delegateSync('iterSavedStarGifts', 'read saved gifts', params);
  }

  /** TON deposit info for gifting a unique gift. Accepts `(slug, recipient, params?)` or params. */
  async getStarGiftDepositInfo(slugOrParams, recipient, params = {}) {
    const merged = (slugOrParams && typeof slugOrParams === 'object')
      ? slugOrParams
      : { slug: slugOrParams, recipient, ...params };
    return this._delegate('getStarGiftDepositInfo', 'read star gift deposits', merged);
  }

  /** All purchasable star-gift options. */
  async getStarGiftOptions() { return this._delegate('getStarGiftOptions', 'read star gifts'); }

  /** Upgrade options (stars needed, attributes) for a gift. */
  async getStarGiftUpgradeOptions(giftId) {
    return this._delegate('getStarGiftUpgradeOptions', 'read star gifts', giftId);
  }

  /** Current value (floor price) of a unique gift by slug. Accepts slug or params. */
  async getStarGiftValue(slugOrParams) {
    const params = typeof slugOrParams === 'string' ? { slug: slugOrParams } : slugOrParams;
    return this._delegate('getStarGiftValue', 'read star gifts', params);
  }

  /** Withdrawal URL for a gift to a linked wallet. Accepts positional or params. */
  async getStarGiftWithdrawalUrl(giftOrParams, password) {
    const params = (giftOrParams && typeof giftOrParams === 'object')
      ? giftOrParams
      : { gift: giftOrParams, password };
    return this._delegate('getStarGiftWithdrawalUrl', 'withdraw star gifts', params);
  }

  /** A unique star gift by slug. */
  async getUniqueStarGift(slug) { return this._delegate('getUniqueStarGift', 'read star gifts', slug); }

  /** Prepay a star-gift upgrade (returns the upgrade message). */
  async prepayStarGiftUpgrade(params) {
    return this._delegate('prepayStarGiftUpgrade', 'upgrade star gifts', params);
  }

  /** Accept/decline a received star-gift offer. `options` forwarded. */
  async resolveStarGiftOffer(options) {
    return this._delegate('resolveStarGiftOffer', 'resolve star gift offers', options);
  }

  /** Send a star-gift offer to a peer. `params` forwarded. */
  async sendStarGiftOffer(params) {
    return this._delegate('sendStarGiftOffer', 'send star gift offers', params);
  }

  /** Gift a star gift to a peer. `params` forwarded. */
  async sendStarGift(params) { return this._delegate('sendStarGift', 'send star gifts', params); }

  /** Change the resale price of your gift. `params` forwarded. */
  async setResaleStarGiftPrice(params) {
    return this._delegate('setResaleStarGiftPrice', 'price star gifts', params);
  }

  /** Transfer a unique gift to another user. `params` forwarded. */
  async transferStarGift(params) {
    return this._delegate('transferStarGift', 'transfer star gifts', params);
  }

  /** Upgrade a regular gift into a unique one. `params` forwarded. */
  async upgradeStarGift(params) { return this._delegate('upgradeStarGift', 'upgrade star gifts', params); }

  /** Withdraw a gift to a linked TON wallet. Accepts positional or params. */
  async withdrawStarGiftToLinkedWallet(giftOrParams, password, params = {}) {
    const merged = (giftOrParams && typeof giftOrParams === 'object')
      ? giftOrParams
      : { gift: giftOrParams, password, ...params };
    return this._delegate('withdrawStarGiftToLinkedWallet', 'withdraw star gifts', merged);
  }

  // ── Boosts, business, premium ──────────────────────────────────────

  /** Boost a channel/group with one of your boost slots. */
  async applyBoost(peerId) { return this._delegate('applyBoost', 'boost chats', peerId); }

  /** Whether you currently have a boost slot available. */
  async canApplyBoost() { return this._delegate('canApplyBoost', 'check boosts'); }

  /** Statistics of boosts for a peer. */
  async getBoostStats(peerId) { return this._delegate('getBoostStats', 'read boosts', peerId); }

  /** One page of boosters of a peer. */
  async getBoosts(peerId, params) { return this._delegate('getBoosts', 'read boosts', peerId, params); }

  /** Async iterator over boosters of a peer. */
  iterBoosters(peerId, params) {
    return this._delegateSync('iterBoosters', 'read boosts', peerId, params);
  }

  /** Your boost slots. */
  async getMyBoostSlots() { return this._delegate('getMyBoostSlots', 'read boosts'); }

  /** Stars balance/transactions for a peer. `params` forwarded. */
  async getStarsTransactions(peerId, params) {
    return this._delegate('getStarsTransactions', 'read stars transactions', peerId, params);
  }

  /** Async iterator over star transactions. */
  iterStarsTransactions(peerId, params) {
    return this._delegateSync('iterStarsTransactions', 'read stars transactions', peerId, params);
  }

  /** Create a business chat link (deep link opening a chat with preset text). */
  async createBusinessChatLink(text, opts = {}) {
    const params = (text && typeof text === 'object') ? text : { text, ...opts };
    return this._delegate('createBusinessChatLink', 'create business links', params);
  }

  /** Edit a business chat link. */
  async editBusinessChatLink(link, params) {
    return this._delegate('editBusinessChatLink', 'edit business links', link, params);
  }

  /** Delete a business chat link. */
  async deleteBusinessChatLink(link) {
    return this._delegate('deleteBusinessChatLink', 'delete business links', link);
  }

  /** All business chat links of this account. */
  async getBusinessChatLinks() {
    return this._delegate('getBusinessChatLinks', 'read business links');
  }

  /** A business connection by id. */
  async getBusinessConnection(connectionId) {
    return this._delegate('getBusinessConnection', 'read business connections', connectionId);
  }

  /** Set business intro (greeting shown to new clients). `params` forwarded. */
  async setBusinessIntro(params) {
    return this._delegate('setBusinessIntro', 'set business intro', params);
  }

  /** Set business work hours. `params` forwarded. */
  async setBusinessWorkHours(params) {
    return this._delegate('setBusinessWorkHours', 'set business hours', params);
  }

  // ── Stickers ───────────────────────────────────────────────────────

  /** Add a sticker to a set you own. Returns the updated set. */
  async addStickerToSet(setId, sticker, params) {
    return this._delegate('addStickerToSet', 'edit sticker sets', setId, sticker, params);
  }

  /** Create a new sticker set. `params` forwarded (owner, title, stickers, type…). */
  async createStickerSet(params) {
    return this._delegate('createStickerSet', 'create sticker sets', params);
  }

  /** Remove a sticker from a set you own. */
  async deleteStickerFromSet(sticker) {
    return this._delegate('deleteStickerFromSet', 'edit sticker sets', sticker);
  }

  /** Fetch a sticker set by id/short name. */
  async getStickerSet(setId) { return this._delegate('getStickerSet', 'read sticker sets', setId); }

  /** Sticker sets installed/owned by this account (one page). */
  async getMyStickerSets(params) {
    return this._delegate('getMyStickerSets', 'read sticker sets', params);
  }

  /** All sticker sets installed on this account. */
  async getInstalledStickers() {
    return this._delegate('getInstalledStickers', 'read sticker sets');
  }

  /** Move a sticker to a new position within its set. */
  async moveStickerInSet(sticker, position) {
    return this._delegate('moveStickerInSet', 'edit sticker sets', sticker, position);
  }

  /** Replace a sticker in a set with a new file/item. */
  async replaceStickerInSet(sticker, newSticker, params) {
    return this._delegate('replaceStickerInSet', 'edit sticker sets', sticker, newSticker, params);
  }

  /** Set the sticker set used by a chat/group. */
  async setChatStickerSet(chatId, setId) {
    return this._delegate('setChatStickerSet', 'set chat sticker sets', chatId, setId);
  }

  /** Set the thumbnail of a sticker set. */
  async setStickerSetThumb(id, thumb, params) {
    return this._delegate('setStickerSetThumb', 'edit sticker sets', id, thumb, params);
  }

  /** Custom-emoji stickers by document id (nulls where unavailable). */
  async getCustomEmojis(ids) { return this._delegate('getCustomEmojis', 'read custom emojis', ids); }

  /** Custom-emoji stickers used inside the given messages. */
  async getCustomEmojisFromMessages(messages) {
    return this._delegate('getCustomEmojisFromMessages', 'read custom emojis', messages);
  }

  // ── Stories ────────────────────────────────────────────────────────

  /** Whether stories can be sent as this peer. */
  async canSendStory(peerId) { return this._delegate('canSendStory', 'check stories', peerId); }

  /** Delete stories by id (optionally of another peer). `params` forwarded. */
  async deleteStories(params) { return this._delegate('deleteStories', 'delete stories', params); }

  /** Edit a story (caption/privacy/period). `params` forwarded. */
  async editStory(params) { return this._delegate('editStory', 'edit stories', params); }

  /** All stories (own + contacts) state. `params` forwarded (offset, state…). */
  async getAllStories(params) { return this._delegate('getAllStories', 'read stories', params); }

  /** Async iterator over all stories. */
  iterAllStories(params) { return this._delegateSync('iterAllStories', 'read stories', params); }

  /** Stories of a peer (active set). */
  async getPeerStories(peerId) { return this._delegate('getPeerStories', 'read stories', peerId); }

  /** Profile stories of a peer — pinned highlights etc. (one page). */
  async getProfileStories(peerId, params) {
    return this._delegate('getProfileStories', 'read stories', peerId, params);
  }

  /** Async iterator over profile stories. */
  iterProfileStories(peerId, params) {
    return this._delegateSync('iterProfileStories', 'read stories', peerId, params);
  }

  /** Fetch stories of a peer by id. */
  async getStoriesById(peerId, storyIds) {
    return this._delegate('getStoriesById', 'read stories', peerId, storyIds);
  }

  /** Interactions on your stories by id. */
  async getStoriesInteractions(peerId, storyIds) {
    return this._delegate('getStoriesInteractions', 'read story interactions', peerId, storyIds);
  }

  /** Public link to a story. */
  async getStoryLink(peerId, storyId) {
    return this._delegate('getStoryLink', 'read stories', peerId, storyId);
  }

  /** Viewers of a story. `params`: `{ onlyContacts, offset, limit }`. */
  async getStoryViewers(peerId, storyId, params) {
    return this._delegate('getStoryViewers', 'read story viewers', peerId, storyId, params);
  }

  /** Async iterator over story viewers. */
  iterStoryViewers(peerId, storyId, params) {
    return this._delegateSync('iterStoryViewers', 'read story viewers', peerId, storyId, params);
  }

  /** Hide story views (stealth mode). `params` forwarded. */
  async hideMyStoriesViews(params) {
    return this._delegate('hideMyStoriesViews', 'hide story views', params);
  }

  /** Mark stories of a peer as viewed. */
  async incrementStoriesViews(peerId, ids) {
    return this._delegate('incrementStoriesViews', 'mark story views', peerId, ids);
  }

  /** React to a story. `reaction` is an emoji string or InputReaction. */
  async sendStoryReaction(peerIdOrParams, storyId, reaction, opts = {}) {
    const params = (peerIdOrParams && typeof peerIdOrParams === 'object' && ('peerId' in peerIdOrParams || 'peer' in peerIdOrParams))
      ? peerIdOrParams
      : { peerId: peerIdOrParams, storyId, reaction, ...opts };
    return this._delegate('sendStoryReaction', 'react to stories', params);
  }

  /** Post a story. `params` forwarded: `{ peer?, media, caption?, privacyRules, … }`. */
  async sendStory(params) { return this._delegate('sendStory', 'send stories', params); }

  /** Archive/unarchive a peer's stories. */
  async togglePeerStoriesArchived(peerId, archived) {
    return this._delegate('togglePeerStoriesArchived', 'toggle story archives', peerId, archived);
  }

  /** Pin/unpin stories to a profile. `params` forwarded. */
  async toggleStoriesPinned(params) {
    return this._delegate('toggleStoriesPinned', 'pin stories', params);
  }

  // ── Profile, settings, misc peers ──────────────────────────────────

  /** Delete profile photos by id (users only). */
  async deleteProfilePhotos(ids) {
    return this._delegate('deleteProfilePhotos', 'delete profile photos', ids);
  }

  /** Set close friends (people whose stories you see first). */
  async editCloseFriends(ids) {
    return this._delegate('editCloseFriends', 'edit close friends', ids);
  }

  /** Raw form of {@link Client#editCloseFriends} (ids already resolved). */
  async editCloseFriendsRaw(ids) {
    return this._delegate('editCloseFriendsRaw', 'edit close friends', ids);
  }

  /** Public chats you share with a user. */
  async getCommonChats(userId) {
    return this._delegate('getCommonChats', 'read common chats', userId);
  }

  /** Current global auto-delete TTL (seconds, 0 = off). */
  async getGlobalTtl() { return this._delegate('getGlobalTtl', 'read TTL settings'); }

  /** Set the global auto-delete TTL (seconds, 0 disables). */
  async setGlobalTtl(period) { return this._delegate('setGlobalTtl', 'set TTL settings', period); }

  /** Privacy-related peer settings snapshot. */
  async getPeerSettings(peerId) {
    return this._delegate('getPeerSettings', 'read peer settings', peerId);
  }

  /** One profile photo by id (null when unavailable). */
  async getProfilePhoto(userId, photoId) {
    return this._delegate('getProfilePhoto', 'read profile photos', userId, photoId);
  }

  /** One page of a user's profile photos. */
  async getProfilePhotos(userId, params) {
    return this._delegate('getProfilePhotos', 'read profile photos', userId, params);
  }

  /** Async iterator over profile photos. */
  iterProfilePhotos(userId, params) {
    return this._delegateSync('iterProfilePhotos', 'read profile photos', userId, params);
  }

  /** Async iterator over chat members (unbounded variant of collectChatMembers). */
  iterChatMembers(chatId, params) {
    return this._delegateSync('iterChatMembers', 'read chat members', chatId, params);
  }

  /** Saved (profile) music page of a user. `params` forwarded. */
  async getSavedMusic(params) { return this._delegate('getSavedMusic', 'read saved music', params); }

  /** Saved music by audio id. `params` forwarded. */
  async getSavedMusicById(params) {
    return this._delegate('getSavedMusicById', 'read saved music', params);
  }

  /** Ids of audios saved to your profile music. */
  async getSavedMusicIds() { return this._delegate('getSavedMusicIds', 'read saved music'); }

  /** Save an audio to your profile music. `params` forwarded. */
  async saveMusicToProfile(params) {
    return this._delegate('saveMusicToProfile', 'save profile music', params);
  }

  /** Remove an audio from your profile music. `params` forwarded. */
  async unsaveMusicFromProfile(params) {
    return this._delegate('unsaveMusicFromProfile', 'save profile music', params);
  }

  /** Fetch several users at once (nulls where inaccessible). */
  async getUsers(ids) { return this._delegate('getUsers', 'read users', ids); }

  /** Whether a peer is available/cached locally (sync when possible). */
  isPeerAvailable(peerId) {
    return this._delegateSync('isPeerAvailable', 'check peers', peerId);
  }

  /** Resolve many peer references at once (nulls where unresolvable). */
  async resolvePeerMany(peerIds) {
    return this._delegate('resolvePeerMany', 'resolve peers', peerIds);
  }

  /** Resolve a peer to an InputUser (users only). */
  async resolveUser(peerId, force) {
    return this._delegate('resolveUser', 'resolve peers', peerId, force);
  }

  /** Resolve a peer to an InputChannel (channels only). */
  async resolveChannel(peerId, force) {
    return this._delegate('resolveChannel', 'resolve peers', peerId, force);
  }

  /** Resolve a phone number to an input peer. */
  async resolvePhoneNumber(phone, force) {
    return this._delegate('resolvePhoneNumber', 'resolve phones', phone, force);
  }

  /** Set a custom-emoji status. Accepts positional or params form. */
  async setEmojiStatus(peerIdOrParams, emoji, opts = {}) {
    const params = (peerIdOrParams && typeof peerIdOrParams === 'object' && ('peerId' in peerIdOrParams))
      ? peerIdOrParams
      : { peerId: peerIdOrParams, emoji, ...opts };
    return this._delegate('setEmojiStatus', 'set emoji statuses', params);
  }

  /** Set your birthday. `birthday`: `{ day, month, year? }`. */
  async setMyBirthday(birthday) {
    return this._delegate('setMyBirthday', 'set birthday', birthday);
  }

  /** Set your profile photo/video. `params`: `{ type, media, … }` forwarded. */
  async setMyProfilePhoto(params) {
    return this._delegate('setMyProfilePhoto', 'set profile photo', params);
  }

  /** Set (or clear with null) your own public username. Returns updated user. */
  async setMyUsername(username) {
    return this._delegate('setMyUsername', 'set username', username);
  }

  /** Appear online/offline (one-shot presence update). */
  async sendOnline(online) { return this._delegate('sendOnline', 'set presence', online); }

  /** Toggle persistent online presence (auto-renewed by mtcute). */
  async setOnline(online = true) { return this._delegate('setOnline', 'set presence', online); }

  /** Update your profile (first/last name, bio…). `params` forwarded. */
  async updateProfile(params) { return this._delegate('updateProfile', 'update profile', params); }

  // ── Takeout, collectibles, search iterators, rich drafts ───────────

  /** Start a takeout session (data export). `params` forwarded. */
  async initTakeoutSession(params) {
    return this._delegate('initTakeoutSession', 'start takeout', params);
  }

  /** Info about a collectible phone number/username (price, availability). */
  async getCollectibleInfo(kind, item) {
    return this._delegate('getCollectibleInfo', 'read collectibles', kind, item);
  }

  /** Async iterator over message search results in a chat. */
  iterSearchMessages(params) {
    return this._delegateSync('iterSearchMessages', 'search messages', params);
  }

  /** Async iterator over global search results. */
  iterSearchGlobal(params) {
    return this._delegateSync('iterSearchGlobal', 'search messages', params);
  }

  /**
   * Send a rich message (rich-text content). Accepts
   * `(chatId, content, opts?)` or `(chatId, params)` with `params.content`.
   */
  async sendRichMessage(chatId, contentOrParams, opts = {}) {
    const params = (contentOrParams && typeof contentOrParams === 'object' && 'content' in contentOrParams)
      ? contentOrParams
      : { content: contentOrParams, ...opts };
    return this._delegate('sendRichMessage', 'send rich messages', chatId, params);
  }

  /** Default chat permissions applied to new members (bots only). `params`: `{ target: 'channel'|'group', rights }`. */
  async setMyDefaultRights(params) {
    return this._delegate('setMyDefaultRights', 'set default rights', params);
  }

  /** Join chats from a chatlist (folder invite) link. `params.peers`: subset to join. */
  async joinChatlist(link, params) {
    return this._delegate('joinChatlist', 'join chatlists', link, params);
  }

  /** Pin/unpin star gifts on a peer's profile. `params` forwarded. */
  async togglePinnedStarGifts(params) {
    return this._delegate('togglePinnedStarGifts', 'pin star gifts', params);
  }

  /** Async iterator over a chat's invite links. */
  iterInviteLinks(chatId, params) {
    return this._delegateSync('iterInviteLinks', 'read invite links', chatId, params);
  }

  /** Mark a peer's stories as read up to `maxId`. Returns the read ids. */
  async readStories(peerId, maxId) {
    return this._delegate('readStories', 'read stories', peerId, maxId);
  }

  /**
   * One-shot chat action (typing/uploading…). Prefer {@link Client#setTyping}
   * for continuous status while a handler runs.
   */
  async sendTyping(chatId, status = 'typing', params) {
    const raw = this._requireRaw('send chat actions');
    if (typeof raw.sendTyping === 'function') return raw.sendTyping(chatId, status, params);
    return this.setTyping(chatId, status);
  }

  /** Clear the bot's command list for a scope. Bots only. */
  async clearCommands(opts = {}) {
    const raw = this._requireRaw('clear bot commands');
    if (typeof raw.setMyCommands !== 'function') {
      throw new AuthError('underlying client cannot clear bot commands (bots only)');
    }
    return raw.setMyCommands({ commands: null, scope: opts.scope, langCode: opts.langCode });
  }

  /**
   * Send a photo. Shorthand for {@link sendMedia} with a photo media.
   * @param {number|string} chatId
   * @param {any} photo file id, path, or mtcute photo media input
   * @param {object} [opts] see sendMedia
   */
  async sendPhoto(chatId, photo, opts = {}) {
    const media = this._mtcute && photo !== null && typeof photo === 'object' && !('type' in photo)
      ? this._mtcute.InputMedia?.photo?.(photo) ?? photo
      : photo;
    return this.sendMedia(chatId, media, opts);
  }

  /**
   * Delete messages by id from a chat.
   * @param {number|string} chatId
   * @param {number|number[]} ids
   * @param {object} [params] forwarded (e.g. `{ revoke: true }`)
   */
  async deleteMessages(chatId, ids, params) {
    const raw = this._requireRaw('delete messages');
    const list = Array.isArray(ids) ? ids : [ids];
    if (typeof raw.deleteMessagesById === 'function') {
      return raw.deleteMessagesById(chatId, list, params);
    }
    throw new AuthError('underlying client cannot delete messages by id');
  }

  /**
   * Forward messages by id between chats (max 100 per call on Telegram).
   * @param {number|string} toChatId
   * @param {number|string} fromChatId
   * @param {number|number[]} ids
   * @param {object} [params] forwarded (`silent`, `schedule`, …)
   */
  async forwardMessages(toChatId, fromChatId, ids, params = {}) {
    const raw = this._requireRaw('forward messages');
    const list = Array.isArray(ids) ? ids : [ids];
    if (typeof raw.forwardMessagesById === 'function') {
      return raw.forwardMessagesById({ toChatId, fromChatId, messages: list, ...params });
    }
    throw new AuthError('underlying client cannot forward messages');
  }

  /**
   * Pin a message in a chat.
   * @param {any} message mtcute Message or `{ chatId, message }` id pair
   * @param {object} [params] forwarded (`silent`, `notify`, …)
   */
  async pinMessage(message, params = {}) {
    const raw = this._requireRaw('pin messages');
    const target = message && typeof message === 'object' && 'chatId' in message && 'message' in message
      && typeof message.message === 'number'
      ? message
      : { message };
    if (typeof raw.pinMessage === 'function') return raw.pinMessage({ ...target, ...params });
    throw new AuthError('underlying client cannot pin messages');
  }
  // ── Low-level & missing public mtcute surface ──────────────────────

  /** Open the raw connection to Telegram (normally handled by start()). */
  async connect() { return this._delegate('connect', 'connect'); }

  /** Close the raw connection (normally handled by stop()). */
  async disconnect() { return this._delegate('disconnect', 'disconnect'); }

  /** Send a raw MTProto request. `request` is a TL object, e.g. `{ _: 'help.getConfig' }`. */
  async call(request, params) { return this._delegate('call', 'call MTProto', request, params); }

  /** Resolve any peer reference to an InputPeer. */
  async resolvePeer(peerId, force) { return this._delegate('resolvePeer', 'resolve peers', peerId, force); }

  /** Preload peer data and dialogs so later lookups stay cached. */
  async prepare() { return this._delegate('prepare', 'prepare the client'); }

  /** Iterate dialogs lazily (sync iterator of Dialog objects). */
  iterDialogs(params) { return this._delegateSync('iterDialogs', 'iterate dialogs', params); }

  /** Download a file to a Buffer. */
  async downloadAsBuffer(media, params) { return this._delegate('downloadAsBuffer', 'download media', media, params); }

  /** Download a file as a Node.js readable stream. */
  downloadAsNodeStream(media, params) { return this._delegateSync('downloadAsNodeStream', 'download media', media, params); }

  /** Edit a message by its id (mtcute `editMessage` shape). */
  async editMessage(params) { return this._delegate('editMessage', 'edit messages', params); }

  /** Delete messages by id in one chat. */
  async deleteMessagesById(chatId, ids, params) { return this._delegate('deleteMessagesById', 'delete messages', chatId, ids, params); }

  /** Forward messages by id from one chat to another. */
  async forwardMessagesById(params) { return this._delegate('forwardMessagesById', 'forward messages', params); }

  /** Members of a chat, with optional filters and paging. */
  async getChatMembers(chatId, params) { return this._delegate('getChatMembers', 'read chat members', chatId, params); }

  /** Answer a callback query from an inline button. */
  async answerCallbackQuery(queryId, params) { return this._delegate('answerCallbackQuery', 'answer callbacks', queryId, params); }

  /** Answer an inline query with results. */
  async answerInlineQuery(queryId, results, params) { return this._delegate('answerInlineQuery', 'answer inline queries', queryId, results, params); }

  /** Read the bot command list for a scope. */
  async getMyCommands(params) { return this._delegate('getMyCommands', 'read bot commands', params); }

  /** Set the bot command list for a scope. */
  async setMyCommands(commands, params) { return this._delegate('setMyCommands', 'set bot commands', commands, params); }

  /** Compute SRP parameters for the 2FA password check. */
  async computeSrpParams(request, password) { return this._delegate('computeSrpParams', 'compute SRP', request, password); }

  /** Compute a new 2FA password hash. */
  async computeNewPasswordHash(algo, password) { return this._delegate('computeNewPasswordHash', 'compute password hash', algo, password); }

  /** Move the primary connection to another data center. */
  async changePrimaryDc(dcId) { return this._delegate('changePrimaryDc', 'change DC', dcId); }

  /** Current primary data center id. */
  getPrimaryDcId() { return this._delegateSync('getPrimaryDcId', 'read DC'); }

  /** Number of connections in the DC pool. */
  getPoolSize() { return this._delegateSync('getPoolSize', 'read pool size'); }

  /** API credentials in use (id and hash). */
  getApiCredentials() { return this._delegateSync('getApiCredentials', 'read API credentials'); }
}
