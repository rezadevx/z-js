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
}
