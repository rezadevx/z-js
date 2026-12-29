/**
 * Declarative inline menus with in-place page swaps.
 *
 * Pages are registered once; `menu.show(ctx, 'home')` sends the first
 * page, and callback buttons (`<prefix>:<pageId>`) edit that same
 * message — no message spam, one message per menu session.
 *
 * @example
 * const menu = new Menu()
 *   .page('home', { text: '<b>Home</b>', keyboard: (s, rows) => rows.button('About', 'menu:about') })
 *   .page('about', { text: 'About…', back: 'home' })
 * menu.attach(router)          // handles menu:* callbacks
 * router.command('menu', (ctx) => menu.show(ctx, 'home'))
 */

import { HandlerError } from '../core/errors.js';
import { Keyboard } from './keyboards.js';

function resolveValue(value, state, ctx) {
  return typeof value === 'function' ? value(state, ctx) : value;
}

export class Menu {
  /**
   * @param {object} [options]
   * @param {string} [options.prefix='menu'] callback data prefix (`menu:<id>`)
   * @param {object} [options.state={}] shared mutable state for page fns
   * @param {string} [options.backText='⬅️ Back']
   */
  constructor(options = {}) {
    this.prefix = options.prefix ?? 'menu';
    this.state = options.state ?? {};
    this.backText = options.backText ?? '⬅️ Back';
    /** @type {Map<string, object>} */
    this._pages = new Map();
  }

  /** @returns {string[]} registered page ids */
  pages() {
    return [...this._pages.keys()];
  }

  has(pageId) {
    return this._pages.has(String(pageId));
  }

  /**
   * Register a page. `text` and `keyboard` may be values or
   * `(state, ctx) => value` functions evaluated on every render, so
   * pages always reflect current state.
   *
   * Keyboard forms: a {@link Keyboard}, plain rows, or a function
   * returning either (a function may also receive a fresh Keyboard
   * builder as its first argument via `buildKeyboard` — see below).
   *
   * @param {string} pageId
   * @param {object} def
   * @param {string|Function} def.text
   * @param {Keyboard|Array|Function|undefined} [def.keyboard]
   * @param {string} [def.back] page id for the automatic back button
   * @param {string} [def.parseMode='html']
   * @returns {this}
   */
  page(pageId, def = {}) {
    const id = String(pageId);
    if (!id || id.includes(':')) throw new HandlerError(`Menu.page: invalid page id "${pageId}"`);
    if (def.text === undefined) throw new HandlerError(`Menu.page("${id}"): text is required`);
    this._pages.set(id, {
      text: def.text,
      keyboard: def.keyboard,
      back: def.back ?? null,
      parseMode: def.parseMode ?? 'html',
    });
    return this;
  }

  /** Builder-style keyboard: `menu.buildKeyboard((kb) => kb.button(...))`. */
  buildKeyboard(build) {
    const kb = new Keyboard();
    build(kb);
    return kb;
  }

  _render(pageId, ctx) {
    const page = this._pages.get(String(pageId));
    if (!page) throw new HandlerError(`Menu: unknown page "${pageId}"`);
    const text = resolveValue(page.text, this.state, ctx);
    let keyboard = resolveValue(page.keyboard, this.state, ctx);
    if (keyboard instanceof Keyboard) keyboard = keyboard.build();
    const rows = (keyboard ?? []).map((row) => row.map((b) => ({ ...b })));
    if (page.back) {
      rows.push([{ text: this.backText, data: `${this.prefix}:${page.back}` }]);
    }
    return { text: String(text), keyboard: rows, parseMode: page.parseMode };
  }

  /**
   * Show a page: edits the originating message for callback contexts,
   * sends a new message otherwise.
   * @param {any} ctx router context
   * @param {string} pageId
   * @param {object} [state] merge into menu state before rendering
   */
  async show(ctx, pageId, state) {
    if (state) Object.assign(this.state, state);
    const view = this._render(pageId, ctx);
    if (ctx.kind === 'callback') {
      await ctx.answer().catch(() => undefined);
      return ctx.edit(view.text, view);
    }
    return ctx.reply(view.text, view);
  }

  /**
   * Handle a callback context whose data is `<prefix>:<pageId>`.
   * Returns `true` when handled.
   * @param {any} ctx
   */
  async handleCallback(ctx) {
    const data = String(ctx.data ?? '');
    const head = `${this.prefix}:`;
    if (!data.startsWith(head)) return false;
    const pageId = data.slice(head.length);
    if (!this._pages.has(pageId)) {
      await ctx.answer?.('Unknown page').catch(() => undefined);
      return true;
    }
    await this.show(ctx, pageId);
    return true;
  }

  /**
   * Register the `<prefix>:` callback pattern on a router.
   * @param {object} router BotRouter (anything with onCallback)
   * @returns {this}
   */
  attach(router) {
    if (typeof router?.onCallback !== 'function') {
      throw new HandlerError('Menu.attach: router needs onCallback()');
    }
    router.onCallback(`${this.prefix}:`, async (ctx) => {
      await this.handleCallback(ctx);
    });
    return this;
  }
}
