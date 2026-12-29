/**
 * PagedMenu — a numbered list with prev/next buttons, edited in place.
 *
 * The items shown last per chat are cached, so `attach(router)` can
 * serve page callbacks without the caller re-sending the list.
 *
 * @example
 * const menu = new PagedMenu({ perPage: 5 })
 * menu.attach(router)
 * router.command('plugins', async (ctx) => {
 *   await menu.show(ctx, pluginNames, { header: '<b>Plugins</b>' })
 * })
 */

import { HandlerError } from '../core/errors.js';
import { paginate, pageKeyboard, parsePageData } from '../core/pagination.js';
import { escapeHtml } from './format.js';

export class PagedMenu {
  /**
   * @param {object} [options]
   * @param {string} [options.prefix='page'] callback data prefix (`page:<n>`)
   * @param {number} [options.perPage=5]
   * @param {string|string[]|Function} [options.header]
   *        static header, or `(pageInfo) => string` (HTML when parseMode='html')
   * @param {(item: any, absoluteIndex: number) => string} [options.renderItem]
   *        line renderer; default escapes stringified items
   * @param {'html'|'plain'} [options.parseMode='html']
   * @param {string} [options.emptyText='(empty)']
   */
  constructor(options = {}) {
    this.prefix = options.prefix ?? 'page';
    this.perPage = options.perPage ?? 5;
    this.header = options.header ?? null;
    this.renderItem = options.renderItem ?? ((item, i) => escapeHtml(String(item)));
    this.parseMode = options.parseMode ?? 'html';
    this.emptyText = options.emptyText ?? '(empty)';
    /** @type {Map<any, any[]>} last items per chatId */
    this._cache = new Map();
  }

  /** Forget cached items for a chat (e.g. when the list regenerates). */
  forget(chatId) {
    return this._cache.delete(chatId);
  }

  _render(items, page) {
    const info = paginate(items, page, this.perPage);
    const header = typeof this.header === 'function' ? this.header(info) : this.header;
    const lines = [];
    if (header) lines.push(String(header));
    if (!info.items.length) {
      lines.push(this.emptyText);
    } else {
      info.items.forEach((item, i) => {
        lines.push(`${info.offset + i + 1}. ${this.renderItem(item, info.offset + i)}`);
      });
    }
    return {
      text: lines.join('\n'),
      keyboard: pageKeyboard({ page: info.page, pages: info.pages, prefix: this.prefix }),
      parseMode: this.parseMode,
      info,
    };
  }

  /**
   * Show `items` (sending, or editing in place for callback contexts).
   * @param {any} ctx router context
   * @param {any[]} items
   * @param {number} [page=1]
   * @returns {Promise<{ info: object }>}
   */
  async show(ctx, items, page = 1) {
    const list = [...(items ?? [])];
    if (ctx.chatId !== undefined) this._cache.set(ctx.chatId, list);
    const view = this._render(list, page);
    if (ctx.kind === 'callback') {
      await ctx.answer().catch(() => undefined);
      await ctx.edit(view.text, view);
    } else {
      await ctx.reply(view.text, view);
    }
    return { info: view.info };
  }

  /**
   * Handle a `<prefix>:<page>` callback against the cached list.
   * Returns `true` when handled.
   * @param {any} ctx
   */
  async handleCallback(ctx) {
    const page = parsePageData(ctx.data, this.prefix);
    if (page === null) return false;
    const items = ctx.chatId !== undefined ? this._cache.get(ctx.chatId) : undefined;
    if (!items) {
      await ctx.answer?.('List expired — reopen it').catch(() => undefined);
      return true;
    }
    await this.show(ctx, items, page);
    return true;
  }

  /**
   * Register the `<prefix>:` callback pattern on a router.
   * @param {object} router anything with onCallback()
   * @returns {this}
   */
  attach(router) {
    if (typeof router?.onCallback !== 'function') {
      throw new HandlerError('PagedMenu.attach: router needs onCallback()');
    }
    router.onCallback(`${this.prefix}:`, async (ctx) => {
      await this.handleCallback(ctx);
    });
    return this;
  }
}
