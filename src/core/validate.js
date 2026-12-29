/**
 * Input parsing/validation helpers shared by commands and config:
 * human durations (`1h30m`), byte sizes (`1.5MiB`), and Telegram user
 * references (numeric id, `@username`, `t.me/…` links).
 * All functions are pure and return `null` (never throw) on bad input,
 * except where documented.
 */

const DURATION_UNITS = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/**
 * Parse a duration into milliseconds.
 * Accepts numbers (already ms), bare numeric strings (ms), and
 * composite unit strings: `'500ms'`, `'90s'`, `'1h30m'`, `'2d12h'`.
 * Returns `null` for anything unparseable or negative.
 *
 * @param {number|string} input
 * @returns {number|null}
 */
export function parseDuration(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? input : null;
  if (typeof input !== 'string') return null;
  const text = input.trim().toLowerCase();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text));
  const parts = [...text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d|w)/g)];
  if (!parts.length) return null;
  // The whole string must be consumed by unit parts (allowing spaces).
  const joined = parts.map((p) => p[0]).join('');
  if (joined !== text.replace(/\s+/g, '')) return null;
  let total = 0;
  for (const [, value, unit] of parts) total += Number(value) * DURATION_UNITS[unit];
  return Math.round(total);
}

const BYTE_UNITS = {
  b: 1,
  kb: 1000,
  mb: 1000 ** 2,
  gb: 1000 ** 3,
  tb: 1000 ** 4,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/**
 * Parse a byte size into bytes.
 * Accepts numbers and strings like `'512'`, `'1.5kb'`, `'2MiB'`, `'1 GB'`.
 * Decimal units (KB/MB) are ×1000, binary (KiB/MiB) ×1024.
 * Returns `null` on invalid input.
 *
 * @param {number|string} input
 * @returns {number|null}
 */
export function parseBytes(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? Math.round(input) : null;
  if (typeof input !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(input.trim());
  if (!match) return null;
  const unit = (match[2] || 'b').toLowerCase();
  const factor = BYTE_UNITS[unit];
  if (factor === undefined) return null;
  return Math.round(Number(match[1]) * factor);
}

/** Telegram usernames: 5–32 chars, letters/digits/underscore, letter first. */
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

/**
 * Whether `name` looks like a Telegram username (without the `@`).
 * @param {unknown} name
 * @returns {boolean}
 */
export function isUsername(name) {
  return typeof name === 'string' && USERNAME_RE.test(name.replace(/^@/, ''));
}

/**
 * Parse a Telegram user reference into `{ kind: 'id', id }` or
 * `{ kind: 'username', username }` (lowercase, no `@`). Returns `null`
 * when unparseable.
 *
 * Accepted forms:
 * - number / numeric string (incl. negative marked ids)
 * - `@username`, `username`
 * - `t.me/username`, `https://t.me/username`, `telegram.me/…`
 * - `t.me/c/123456/78` → channel id `-100123456`
 * - `tg://user?id=12345`
 *
 * @param {number|string} input
 * @returns {{ kind: 'id', id: number } | { kind: 'username', username: string } | null}
 */
export function parseUserRef(input) {
  if (typeof input === 'number') {
    return Number.isSafeInteger(input) && input !== 0 ? { kind: 'id', id: input } : null;
  }
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text) return null;

  const tgUser = /^tg:\/\/user\?id=(-?\d+)$/.exec(text);
  if (tgUser) return { kind: 'id', id: Number(tgUser[1]) };

  const channelLink = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/c\/(\d+)(?:\/\d+)?$/i.exec(text);
  if (channelLink) return { kind: 'id', id: Number(`-100${channelLink[1]}`) };

  const link = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/@?([A-Za-z][A-Za-z0-9_]*)(?:[/?#].*)?$/i.exec(text);
  if (link) {
    return isUsername(link[1]) ? { kind: 'username', username: link[1].toLowerCase() } : null;
  }

  if (/^-?\d+$/.test(text)) {
    const id = Number(text);
    return id !== 0 && Number.isSafeInteger(id) ? { kind: 'id', id } : null;
  }

  const bare = text.replace(/^@/, '');
  return isUsername(bare) ? { kind: 'username', username: bare.toLowerCase() } : null;
}

/**
 * Parse a Telegram message link into `{ chat, messageId }`.
 * `chat` is a username (string) for public links, or the marked
 * numeric id (`-100…`) for private `t.me/c/…` links.
 * Returns `null` when the input is not a message link.
 *
 * @example
 * parseMessageLink('https://t.me/durov/123')   // { chat: 'durov', messageId: 123 }
 * parseMessageLink('t.me/c/123456/78')          // { chat: -100123456, messageId: 78 }
 * parseMessageLink('https://t.me/+AbCdEf')      // null (invite link)
 *
 * @param {string} input
 * @returns {{ chat: string|number, messageId: number } | null}
 */
export function parseMessageLink(input) {
  if (typeof input !== 'string') return null;
  const text = input.trim();

  const pub = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/@?([A-Za-z][A-Za-z0-9_]{4,31})\/(\d+)(?:[/?#].*)?$/i.exec(text);
  if (pub) {
    const messageId = Number(pub[2]);
    return Number.isSafeInteger(messageId) && messageId > 0
      ? { chat: pub[1].toLowerCase(), messageId }
      : null;
  }

  const priv = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/c\/(\d+)\/(\d+)(?:[/?#].*)?$/i.exec(text);
  if (priv) {
    const messageId = Number(priv[2]);
    return Number.isSafeInteger(messageId) && messageId > 0
      ? { chat: Number(`-100${priv[1]}`), messageId }
      : null;
  }

  return null;
}
