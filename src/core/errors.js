/**
 * z-js error types.
 *
 * Every error raised by the library itself extends {@link ZError} so callers
 * can distinguish library failures from platform/Telegram failures with a
 * single `instanceof` check. Telegram RPC errors come from mtcute and are
 * inspected through the helpers below (never by string matching).
 */

/** Base class for every error thrown by z-js. */
export class ZError extends Error {
  /**
   * @param {string} message  Human readable message.
   * @param {string} code     Stable machine-readable code.
   * @param {unknown} [cause] Original error, if any.
   */
  constructor(message, code = 'Z_ERROR', cause) {
    super(message, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
  }
}

/** Invalid or missing configuration value. */
export class ConfigError extends ZError {
  constructor(message, cause) {
    super(message, 'CONFIG_ERROR', cause);
  }
}

/** Authentication / authorization flow failed. */
export class AuthError extends ZError {
  constructor(message, cause) {
    super(message, 'AUTH_ERROR', cause);
  }
}

/** A command/handler rejected the caller (not enough privileges). */
export class AccessDeniedError extends ZError {
  constructor(message = 'Access denied') {
    super(message, 'ACCESS_DENIED');
  }
}

/** Storage (session store, JSON store) failure. */
export class StorageError extends ZError {
  constructor(message, cause) {
    super(message, 'STORAGE_ERROR', cause);
  }
}

/** A handler failed or returned an invalid result. */
export class HandlerError extends ZError {
  constructor(message, cause) {
    super(message, 'HANDLER_ERROR', cause);
  }
}

/**
 * Describe any thrown value in a compact, log-friendly shape.
 *
 * Recognises mtcute RPC errors (which expose `code` and `text`, and for
 * flood waits a normalised `text` like `FLOOD_WAIT_%d` with `seconds`).
 *
 * @param {unknown} err
 * @returns {{
 *   name: string, message: string, code: number|null, rpc: string|null,
 *   floodWait: number|null, description: string
 * }}
 */
export function describeError(err) {
  if (err instanceof Error) {
    const e = /** @type {any} */ (err);
    const rpc = typeof e.text === 'string' ? e.text : null;
    const floodWait = rpc === 'FLOOD_WAIT_%d' && Number.isFinite(e.seconds) ? e.seconds : null;
    const code = typeof e.code === 'number' ? e.code : null;
    return {
      name: e.name || 'Error',
      message: e.message || String(err),
      code,
      rpc,
      floodWait,
      description: rpc ? `Telegram RPC error ${code ?? '?'}: ${rpc}` : e.message || String(err),
    };
  }
  return {
    name: typeof err,
    message: String(err),
    code: null,
    rpc: null,
    floodWait: null,
    description: String(err),
  };
}

/**
 * Extract a short, user-presentable reason from a thrown value.
 *
 * RPC errors are rendered as `RPC_TEXT` (without the numeric prefix), plain
 * errors keep their message. Never throws.
 *
 * @param {unknown} err
 * @returns {string}
 */
export function shortError(err) {
  const d = describeError(err);
  return d.rpc || d.message || 'Unknown error';
}

/**
 * Whether an error is a flood wait and how long to wait.
 *
 * @param {unknown} err
 * @returns {number|null} Seconds to wait, or `null` when not a flood wait.
 */
export function floodWaitSeconds(err) {
  return describeError(err).floodWait;
}

/**
 * Wrap an async function with a delay between calls (simple serial queue).
 *
 * Useful for broadcast loops so Telegram does not answer with flood waits.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {number} delayMs
 * @returns {Promise<T>}
 */
export async function withDelay(fn, delayMs) {
  const result = await fn();
  if (delayMs > 0) await sleep(delayMs);
  return result;
}

/**
 * Promise-based sleep.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
