/**
 * Login helpers: interactive phone/OTP flow, QR login, bot-token login,
 * and session-string login. All delegate to `client.start(params)`,
 * which is exactly mtcute's start — these helpers just remove the
 * boilerplate (and the foot-guns) from user code.
 */

import { AuthError } from '../core/errors.js';

/**
 * Interactive user login. Prompts default to `client.input(...)` with
 * sensible labels; override any of them for your own UI (web, TUI…).
 * Existing sessions skip every prompt automatically.
 *
 * @param {object} client z-js Client (needs `start()` and `input()`), or
 *        any object exposing both with compatible signatures
 * @param {object} [prompts]
 * @param {(text: string) => Promise<string>} [prompts.phone]
 * @param {(text: string) => Promise<string>} [prompts.code]
 * @param {(text: string) => Promise<string>} [prompts.password]
 * @param {(type: 'code'|'password') => Promise<void>} [prompts.invalidCode]
 * @param {boolean} [prompts.forceSms]
 * @returns {Promise<any>} the authorized user (`me`)
 */
export async function loginInteractive(client, prompts = {}) {
  if (typeof client?.start !== 'function') {
    throw new AuthError('loginInteractive: client needs a start() method');
  }
  const ask = (custom, label) => custom ?? (async () => client.input(label));
  return client.start({
    phone: ask(prompts.phone, 'Phone number: '),
    code: ask(prompts.code, 'Login code: '),
    password: ask(prompts.password, '2FA password (empty if none): '),
    invalidCodeCallback: prompts.invalidCode,
    forceSms: prompts.forceSms,
  });
}

/**
 * QR-code login (scan with Telegram → Settings → Devices).
 * `onUrl(url, expires)` fires whenever a fresh login URL is issued.
 *
 * @param {object} client
 * @param {(url: string, expires: Date) => void} [onUrl]
 *        default: prints the URL to stdout
 * @returns {Promise<any>} the authorized user (`me`)
 */
export async function loginWithQr(client, onUrl) {
  if (typeof client?.start !== 'function') {
    throw new AuthError('loginWithQr: client needs a start() method');
  }
  const handler = onUrl ?? ((url, expires) => {
    console.log(`Open this link in Telegram:\n${url}\n(expires ${expires.toISOString()})`);
  });
  return client.start({ qrCodeHandler: handler });
}

/**
 * Bot login by token.
 * @param {object} client
 * @param {string} botToken from @BotFather
 * @returns {Promise<any>} the bot user (`me`)
 */
export async function loginBot(client, botToken) {
  if (typeof client?.start !== 'function') {
    throw new AuthError('loginBot: client needs a start() method');
  }
  const token = String(botToken ?? '').trim();
  if (!token) throw new AuthError('loginBot: botToken is required');
  return client.start({ botToken: token });
}

/**
 * Login from an exported session string (see `client.exportSession()`).
 * Treat the string like a password — it IS the account credential.
 *
 * @param {object} client
 * @param {string} session exported session string
 * @param {boolean} [force=false] overwrite an existing stored session
 * @returns {Promise<any>} the authorized user (`me`)
 */
export async function loginWithSession(client, session, force = false) {
  if (typeof client?.start !== 'function') {
    throw new AuthError('loginWithSession: client needs a start() method');
  }
  const value = String(session ?? '').trim();
  if (!value) throw new AuthError('loginWithSession: session string is required');
  return client.start({ session: value, sessionForce: Boolean(force) });
}
