/**
 * Pagination helpers: slice a list into pages and render the matching
 * prev/current/next callback keyboard as plain rows (compatible with
 * the z-js ui Keyboard and `client.send(..., { keyboard })`).
 */

function assertPageArgs(page, perPage) {
  if (!Number.isInteger(perPage) || perPage <= 0) {
    throw new RangeError(`perPage must be a positive integer, got ${perPage}`);
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new RangeError(`page must be a positive integer, got ${page}`);
  }
}

/**
 * @template T
 * @param {T[]} items
 * @param {number} page 1-based
 * @param {number} [perPage=10]
 * @returns {{ items: T[], page: number, pages: number, total: number,
 *   perPage: number, hasPrev: boolean, hasNext: boolean, offset: number }}
 */
export function paginate(items, page, perPage = 10) {
  assertPageArgs(page, perPage);
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const clamped = Math.min(page, pages);
  const offset = (clamped - 1) * perPage;
  return {
    items: items.slice(offset, offset + perPage),
    page: clamped,
    pages,
    total,
    perPage,
    hasPrev: clamped > 1,
    hasNext: clamped < pages,
    offset,
  };
}

/** Encode callback data for a page jump: `<prefix>:<page>`. */
export function encodePageData(prefix, page) {
  return `${prefix}:${Math.max(1, Math.floor(page) || 1)}`;
}

/**
 * Parse callback data produced by {@link encodePageData}.
 * @param {string} data
 * @param {string} prefix
 * @returns {number|null} the 1-based page, or null when it doesn't match
 */
export function parsePageData(data, prefix) {
  const head = `${prefix}:`;
  const text = String(data ?? '');
  if (!text.startsWith(head)) return null;
  const page = Number.parseInt(text.slice(head.length), 10);
  return Number.isInteger(page) && page >= 1 ? page : null;
}

/**
 * Build a one-row navigation keyboard: `◀ Prev | 2/5 | Next ▶`.
 * The current/total button is inert (data points at the current page).
 *
 * @param {object} args
 * @param {number} args.page
 * @param {number} args.pages
 * @param {string} [args.prefix='page']
 * @param {string} [args.prevText='◀ Prev']
 * @param {string} [args.nextText='Next ▶']
 * @returns {Array<Array<{ text: string, data: string }>>}
 */
export function pageKeyboard({ page, pages, prefix = 'page', prevText = '◀ Prev', nextText = 'Next ▶' } = {}) {
  const current = Math.max(1, Math.floor(page) || 1);
  const total = Math.max(1, Math.floor(pages) || 1);
  const row = [];
  if (current > 1) row.push({ text: prevText, data: encodePageData(prefix, current - 1) });
  row.push({ text: `${current}/${total}`, data: encodePageData(prefix, current) });
  if (current < total) row.push({ text: nextText, data: encodePageData(prefix, current + 1) });
  return [row];
}

/**
 * Render a page of titled items as numbered lines, e.g.
 * `1. Alpha\n2. Beta`. `title` may be a string field name or a function.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T, index: number) => string} [title]
 * @returns {string}
 */
export function numberedList(items, title = (item) => String(item)) {
  return items.map((item, i) => `${i + 1}. ${title(item, i)}`).join('\n');
}
