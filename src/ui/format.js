/**
 * Pure text-formatting helpers for Telegram HTML parse mode.
 * Everything here is a string-in/string-out function: no I/O, no timers,
 * safe on hot paths.
 */

/** Escape a string for inclusion in Telegram HTML markup. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Wrap escaped text in a tag. Internal text is always escaped first. */
function wrap(tag, value) {
  return `<${tag}>${escapeHtml(value)}</${tag}>`;
}

export const bold = (v) => wrap('b', v);
export const italic = (v) => wrap('i', v);
export const underline = (v) => wrap('u', v);
export const strike = (v) => wrap('s', v);
export const code = (v) => wrap('code', v);
export const spoiler = (v) => wrap('tg-spoiler', v);

/** Monospace pre block; `lang` becomes `language-<lang>` when given. */
export function pre(value, lang) {
  const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
  return `<pre${cls}>${escapeHtml(value)}</pre>`;
}

/** Blockquote (`<blockquote>`); multi-line values keep their line breaks. */
export const quote = (v) => wrap('blockquote', v);

/** Inline link with escaped text and URL. */
export function link(text, url) {
  return `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`;
}

/**
 * Mention a user by id (`tg://user?id=…`), the standard Bot API trick.
 * @param {string} text display name (escaped)
 * @param {number|string} userId
 */
export function mention(text, userId) {
  return link(text, `tg://user?id=${encodeURIComponent(String(userId))}`);
}

const SMALL_CAPS = {
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ',
  j: 'ᴊ', k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ',
  s: 'ꜱ', t: 'ᴛ', u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};

/** Map a-zA-Z to Telegram-renderable small capitals (ꜰ/x/q have no glyph). */
export function smallCaps(text) {
  return String(text).replace(/[a-zA-Z]/g, (ch) => {
    const low = ch.toLowerCase();
    return SMALL_CAPS[low] ?? ch;
  });
}

/**
 * Progress bar like `██████░░░░ 60%`.
 * @param {number} ratio 0..1 (clamped)
 * @param {number} [width=10]
 * @param {{ filled?: string, empty?: string, showPercent?: boolean }} [opts]
 */
export function progressBar(ratio, width = 10, opts = {}) {
  const filled = opts.filled ?? '█';
  const empty = opts.empty ?? '░';
  const r = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  const n = Math.round(r * width);
  const bar = filled.repeat(n) + empty.repeat(Math.max(0, width - n));
  return opts.showPercent === false ? bar : `${bar} ${Math.round(r * 100)}%`;
}

/** Human-readable byte size, binary units (KiB/MiB/…). */
export function humanBytes(bytes, decimals = 1) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let value = n;
  let unit = 'B';
  for (const u of units) {
    value /= 1024;
    unit = u;
    if (value < 1024) break;
  }
  return `${value.toFixed(decimals)} ${unit}`;
}

/**
 * Compact duration: `1500 -> "1.5s"`, `3661000 -> "1h 1m 1s"`.
 * @param {number} ms
 * @returns {string}
 */
export function humanDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '0ms';
  if (n < 1000) return `${Math.round(n)}ms`;
  const totalSec = Math.floor(n / 1000);
  const parts = [];
  const units = [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ];
  let rest = totalSec;
  for (const [suffix, size] of units) {
    const v = Math.floor(rest / size);
    if (v > 0) {
      parts.push(`${v}${suffix}`);
      rest -= v * size;
    }
  }
  return parts.join(' ');
}

/** Truncate to `max` chars, appending an ellipsis only when cut. */
export function truncate(text, max, ellipsis = '…') {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  const keep = Math.max(0, max - ellipsis.length);
  return s.slice(0, keep) + ellipsis;
}

/**
 * Split text into chunks of at most `maxLength` characters (Telegram's
 * message limit is 4096), preferring newline/space boundaries so words
 * are rarely cut. Joining is not guaranteed lossless at boundaries —
 * chunks keep their trailing separator where possible.
 *
 * @param {string} text
 * @param {number} [maxLength=4096]
 * @returns {string[]}
 */
export function chunkText(text, maxLength = 4096) {
  const s = String(text ?? '');
  if (!s) return [''];
  if (s.length <= maxLength) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > maxLength) {
    const window = rest.slice(0, maxLength);
    const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    if (cut > maxLength * 0.5) {
      chunks.push(rest.slice(0, cut + 1));
      rest = rest.slice(cut + 1);
    } else {
      chunks.push(window);
      rest = rest.slice(maxLength);
    }
  }
  if (rest) chunks.push(rest);
  return chunks;
}
