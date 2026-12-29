/**
 * Tiny structured logger, zero dependencies.
 *
 * Levels: debug < info < warn < error < fatal. Output goes to stdout/stderr
 * and may be redirected with a custom `sink` (handy for tests or files).
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * Logger sink appending to a file (directories are created).
 * Synchronous writes keep ordering exact; fine for the log volumes a
 * bot produces. Pair with `createLogger({ sink: fileSink('logs/app.log'), color: false })`.
 *
 * @param {string} filePath
 * @returns {(line: string, level: string) => void}
 */
export function fileSink(filePath) {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return (line) => {
    fs.appendFileSync(resolved, `${line}\n`, 'utf8');
  };
}

export const LOG_LEVELS = Object.freeze({
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
  silent: 100,
});

const ANSI = {
  debug: '\x1b[35m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
  fatal: '\x1b[31;1m',
  reset: '\x1b[0m',
  dim: '\x1b[2m',
};

/** Resolve a level name or number into a numeric level. */
export function resolveLevel(level = 'info') {
  if (typeof level === 'number') return level;
  const n = LOG_LEVELS[String(level).toLowerCase()];
  return n === undefined ? LOG_LEVELS.info : n;
}

function stamp(date = new Date()) {
  return date.toISOString().replace('T', ' ').slice(0, 23);
}

/**
 * Create a logger.
 *
 * @param {object} [options]
 * @param {string} [options.name]   Component name printed in brackets.
 * @param {string|number} [options.level='info']
 * @param {boolean} [options.color] Force ANSI colors (default: auto on TTY).
 * @param {(line: string, level: string) => void} [options.sink] Custom writer.
 * @returns {ReturnType<typeof makeLogger>}
 */
export function createLogger(options = {}) {
  const name = options.name || 'z-js';
  const min = resolveLevel(options.level ?? process.env.Z_LOG_LEVEL ?? 'info');
  const color = options.color ?? Boolean(process.stdout.isTTY);
  const sink = options.sink || defaultSink;

  /**
   * @param {'debug'|'info'|'warn'|'error'|'fatal'} level
   * @param {string} message
   * @param {unknown[]} args
   */
  function write(level, message, args) {
    if (LOG_LEVELS[level] < min) return;
    const text = interpolate(message, args);
    const plain = `${stamp()} [${level.toUpperCase()}] ${name}: ${text}`;
    const line = color
      ? `${ANSI[level]}${plain}${ANSI.reset}`
      : plain;
    sink(line, level);
    if (level === 'fatal' && !options.noExit) {
      process.exitCode = 1;
    }
  }

  const logger = {
    name,
    level: min,
    debug: (m, ...a) => write('debug', m, a),
    info: (m, ...a) => write('info', m, a),
    warn: (m, ...a) => write('warn', m, a),
    error: (m, ...a) => write('error', m, a),
    fatal: (m, ...a) => write('fatal', m, a),
    /** Create a child logger sharing the same level/sink. */
    child(subName) {
      return createLogger({ ...options, name: `${name}:${subName}` });
    },
    /** Return a logger that prints nothing. */
    silent() {
      return createLogger({ ...options, level: 'silent' });
    },
  };
  return logger;
}

function defaultSink(line, level) {
  if (level === 'error' || level === 'fatal') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

/**
 * `printf`-style interpolation: `%s` consumes the next argument.
 * Extra arguments are appended as JSON when there is no placeholder left.
 */
function interpolate(message, args) {
  let i = 0;
  let out = String(message).replace(/%s/g, () => {
    if (i >= args.length) return '%s';
    const v = args[i++];
    return typeof v === 'string' ? v : safeJson(v);
  });
  if (i < args.length) {
    out += ' ' + args.slice(i).map((v) => (typeof v === 'string' ? v : safeJson(v))).join(' ');
  }
  return out;
}

function safeJson(value) {
  try {
    if (value instanceof Error) return value.message;
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Shared default logger (info level). */
export const logger = createLogger({ name: 'z-js' });
