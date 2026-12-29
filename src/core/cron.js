/**
 * Minimal 5-field cron expressions: `minute hour day-of-month month day-of-week`.
 *
 * Supported syntax per field: `*`, `*\/n`, `a`, `a-b`, `a-b/n`, `a/n`,
 * and comma lists of those. Day-of-week: 0–7 (0 and 7 both Sunday).
 * When both day-of-month and day-of-week are restricted, a date matches
 * when EITHER matches (classic cron semantics).
 *
 * Times are local time. {@link parseCron} validates eagerly and throws
 * on malformed expressions.
 */

import { HandlerError } from './errors.js';

const MINUTE = [0, 59];
const HOUR = [0, 23];
const DAY_OF_MONTH = [1, 31];
const MONTH = [1, 12];
const DAY_OF_WEEK = [0, 7];

function parseField(field, [min, max], name) {
  const values = new Set();
  const add = (v) => {
    if (!Number.isInteger(v) || v < min || v > max) {
      throw new HandlerError(`cron ${name}: value ${v} out of range ${min}-${max}`);
    }
    values.add(v);
  };
  for (const token of field.split(',')) {
    if (!token) throw new HandlerError(`cron ${name}: empty list item`);
    const [base, stepText] = token.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) {
      throw new HandlerError(`cron ${name}: invalid step "${stepText}"`);
    }
    let lo;
    let hi;
    if (base === '*') {
      lo = min;
      hi = max;
    } else if (base.includes('-')) {
      const [a, b] = base.split('-').map(Number);
      if (!Number.isInteger(a) || !Number.isInteger(b)) {
        throw new HandlerError(`cron ${name}: invalid range "${base}"`);
      }
      lo = a;
      hi = b;
      if (lo > hi) throw new HandlerError(`cron ${name}: range ${lo}-${hi} is inverted`);
    } else {
      const a = Number(base);
      if (!Number.isInteger(a)) throw new HandlerError(`cron ${name}: invalid value "${base}"`);
      lo = a;
      hi = stepText === undefined ? a : max;
    }
    for (let v = lo; v <= hi; v += step) add(v);
  }
  return values;
}

/**
 * @typedef {object} ParsedCron
 * @property {string} expr
 * @property {Set<number>} minute
 * @property {Set<number>} hour
 * @property {Set<number>} dayOfMonth
 * @property {Set<number>} month
 * @property {Set<number>} dayOfWeek  normalized: 7 → 0 (Sunday)
 * @property {(date: Date) => boolean} matches
 * @property {(from?: Date) => Date|null} next
 * @property {(count: number, from?: Date) => Date[]} nextN
 */

/**
 * Parse a 5-field cron expression.
 * @param {string} expr e.g. `'0 9 * * 1-5'` (weekdays at 09:00)
 * @returns {ParsedCron}
 * @throws {HandlerError} on malformed input
 */
export function parseCron(expr) {
  const text = String(expr ?? '').trim();
  const fields = text.split(/\s+/);
  if (fields.length !== 5) {
    throw new HandlerError(`cron: expected 5 fields, got ${fields.length} in "${text}"`);
  }
  const minute = parseField(fields[0], MINUTE, 'minute');
  const hour = parseField(fields[1], HOUR, 'hour');
  const dayOfMonth = parseField(fields[2], DAY_OF_MONTH, 'day-of-month');
  const month = parseField(fields[3], MONTH, 'month');
  const dowRaw = parseField(fields[4], DAY_OF_WEEK, 'day-of-week');
  const dayOfWeek = new Set([...dowRaw].map((v) => (v === 7 ? 0 : v)));

  const domRestricted = dayOfMonth.size < 31;
  const dowRestricted = dowRaw.size < 7;

  function dayMatches(date) {
    const dom = dayOfMonth.has(date.getDate());
    const dow = dayOfWeek.has(date.getDay());
    if (domRestricted && dowRestricted) return dom || dow;
    return dom && dow;
  }

  function matches(date) {
    return minute.has(date.getMinutes())
      && hour.has(date.getHours())
      && month.has(date.getMonth() + 1)
      && dayMatches(date);
  }

  function next(from = new Date()) {
    const cursor = new Date(from.getTime());
    cursor.setSeconds(0, 0);
    cursor.setMinutes(cursor.getMinutes() + 1);
    const limit = new Date(from.getTime());
    limit.setFullYear(limit.getFullYear() + 4);
    let guard = 0;
    while (cursor <= limit) {
      guard++;
      if (guard > 3_000_000) return null;
      if (!month.has(cursor.getMonth() + 1)) {
        cursor.setDate(1);
        cursor.setHours(0, 0, 0, 0);
        cursor.setMonth(cursor.getMonth() + 1);
        continue;
      }
      if (!dayMatches(cursor)) {
        cursor.setHours(0, 0, 0, 0);
        cursor.setDate(cursor.getDate() + 1);
        continue;
      }
      if (!hour.has(cursor.getHours())) {
        cursor.setMinutes(0, 0, 0);
        cursor.setHours(cursor.getHours() + 1);
        continue;
      }
      if (!minute.has(cursor.getMinutes())) {
        cursor.setMinutes(cursor.getMinutes() + 1, 0);
        continue;
      }
      return new Date(cursor.getTime());
    }
    return null;
  }

  function nextN(count, from = new Date()) {
    const out = [];
    let cursor = from;
    for (let i = 0; i < count; i++) {
      const hit = next(cursor);
      if (!hit) break;
      out.push(hit);
      cursor = hit;
    }
    return out;
  }

  return { expr: text, minute, hour, dayOfMonth, month, dayOfWeek, matches, next, nextN };
}

/**
 * Convenience: next run date for an expression.
 * @param {string} expr
 * @param {Date} [from]
 * @returns {Date|null}
 */
export function nextCronDate(expr, from = new Date()) {
  return parseCron(expr).next(from);
}
