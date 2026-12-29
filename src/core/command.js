/**
 * Command parsing — pure functions, no I/O, no Telegram types.
 * Kept allocation-light: the message text is scanned once and the common
 * "not a command" path returns before any array/object work happens.
 */

/**
 * Normalise a command name for registration/lookup: strips any leading
 * prefix characters (`/`, `.`, `!`, …) and an `@BotName` suffix, lowercases.
 *
 * @param {string} name
 * @returns {string}
 */
export function normalizeCommand(name) {
  return String(name)
    .trim()
    .replace(/^[^A-Za-z0-9_]+/, '')
    .split('@')[0]
    .toLowerCase();
}

/**
 * Split an argument string, honouring single/double quotes and backslash
 * escapes inside double quotes. Unterminated quotes take the rest as-is.
 *
 * @example
 * splitArgs('hello "two words" it\'s') // ['hello', 'two words', "it's"]
 * @param {string} input
 * @returns {string[]}
 */
export function splitArgs(input) {
  const out = [];
  if (!input) return out;
  let cur = '';
  let quote = null;
  let has = false; // current token started (allows empty "" args)
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        cur += input[++i];
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (has || cur) {
        out.push(cur);
        cur = '';
        has = false;
      }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

/**
 * Resolve the accepted prefixes into a list of strings.
 * A string argument is treated as a set of one-character prefixes
 * (`".!"` → `['.', '!']`); pass an array for multi-character prefixes
 * (`['.', '>>']`).
 *
 * @param {string|string[]} prefixes
 * @returns {string[]}
 */
export function normalizePrefixes(prefixes) {
  if (Array.isArray(prefixes)) return prefixes.filter(Boolean);
  return [...String(prefixes ?? '.')].filter(Boolean);
}

/**
 * Parse a message text into a command, if it is one.
 *
 * @param {unknown} text
 * @param {string|string[]} [prefixes='.']
 * @returns {{ prefix: string, command: string, mention: string|null,
 *   argString: string, args: string[], raw: string } | null}
 */
export function parseCommand(text, prefixes = '.') {
  if (typeof text !== 'string' || !text) return null;
  const list = normalizePrefixes(prefixes);
  let prefix = null;
  for (const p of list) {
    if (text.startsWith(p) && (prefix === null || p.length > prefix.length)) {
      prefix = p;
    }
  }
  if (!prefix) return null;
  const rest = text.slice(prefix.length);
  const match = /^([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(rest);
  if (!match) return null;
  const argString = (match[3] ?? '').trim();
  return {
    prefix,
    command: match[1].toLowerCase(),
    mention: match[2] ?? null,
    argString,
    args: argString ? splitArgs(argString) : [],
    raw: text,
  };
}
