/**
 * Userbot starter kit: everyday commands (ping/alive/id/sysinfo) and an
 * AFK manager, ready to bolt onto any UserbotRouter.
 *
 * @example
 * import { registerCoreCommands, AfkManager } from 'z-js'
 *
 * const afk = new AfkManager()
 * userbot.use(afk.middleware())
 * registerCoreCommands(userbot, { version: '1.0.0' })
 * afk.registerCommands(userbot)
 */

import os from 'node:os';
import { bold, escapeHtml, humanBytes, humanDuration } from '../ui/format.js';
import { HandlerError } from '../core/errors.js';

/**
 * Register the classic userbot utility commands on `router`.
 *
 * - `ping` (alias `pong`) — edits the command message with the
 *   round-trip milliseconds (falls back to a reply).
 * - `alive` — uptime, library name/version.
 * - `id` (alias `getid`) — chat/sender/message ids.
 * - `sysinfo` (alias `sys`) — OS, Node version, memory, CPU count.
 *
 * @param {object} router UserbotRouter (or compatible command registrar)
 * @param {object} [options]
 * @param {string} [options.name='z-js']
 * @param {string} [options.version] shown by .alive
 * @param {number} [options.startedAt=Date.now()] process start timestamp
 * @returns {object} the router
 */
export function registerCoreCommands(router, options = {}) {
  const name = options.name ?? 'z-js';
  const version = options.version ?? '';
  const startedAt = options.startedAt ?? Date.now();

  router.command('ping', { aliases: ['pong'] }, async (ctx) => {
    const t0 = Date.now();
    const latency = Math.max(0, Date.now() - t0);
    const text = `pong — ${latency}ms`;
    try {
      await ctx.edit(text);
    } catch {
      await ctx.reply(text);
    }
  });

  router.command('alive', { aliases: ['uptime'] }, async (ctx) => {
    const up = humanDuration(Date.now() - startedAt);
    const lines = [
      `${bold(`${escapeHtml(name)} alive`)}`,
      `uptime: ${escapeHtml(up)}`,
    ];
    if (version) lines.push(`version: ${escapeHtml(String(version))}`);
    lines.push(`node: ${escapeHtml(process.version)}`);
    await ctx.reply(lines.join('\n'), { parseMode: 'html' });
  });

  router.command('id', { aliases: ['getid'] }, async (ctx) => {
    const lines = [
      `chat: ${ctx.chatId ?? '-'}`,
      `sender: ${ctx.senderId ?? '-'}`,
      `message: ${ctx.message?.id ?? '-'}`,
    ];
    await ctx.reply(lines.join('\n'));
  });

  router.command('sysinfo', { aliases: ['sys'] }, async (ctx) => {
    const mem = process.memoryUsage();
    const lines = [
      `${bold('sysinfo')}`,
      `os: ${escapeHtml(os.platform())}/${escapeHtml(os.arch())}`,
      `node: ${escapeHtml(process.version)}`,
      `cpu: ${os.cpus().length} cores`,
      `ram: ${escapeHtml(humanBytes(mem.rss))} rss · ${escapeHtml(humanBytes(mem.heapUsed))} heap`,
      `uptime: ${escapeHtml(humanDuration(os.uptime() * 1000))}`,
    ];
    await ctx.reply(lines.join('\n'), { parseMode: 'html' });
  });

  return router;
}

/**
 * AFK mode: set a reason, incoming private messages get one away-reply
 * per sender, and your next outgoing message clears the state.
 *
 * State can persist through any synchronous `{ get, set, delete }`
 * store (a `Map`, or z-js `JsonStore`).
 */
export class AfkManager {
  /**
   * @param {object} [options]
   * @param {{ get: Function, set: Function, delete: Function }} [options.store]
   * @param {string} [options.key='afk']
   * @param {string} [options.defaultReason='away']
   * @param {(ctx: any, info: { reason: string, since: number }) => string} [options.format]
   *        away message builder (plain text)
   * @param {number} [options.selfId] your own user id — never notified
   *        (so your own .unafk/.afk commands don't trigger the away text)
   */
  constructor(options = {}) {
    this._store = options.store ?? null;
    this._selfId = options.selfId !== undefined ? Number(options.selfId) : null;
    this._key = options.key ?? 'afk';
    this._defaultReason = options.defaultReason ?? 'away';
    this._format = options.format ?? ((ctx, info) => {
      const away = humanDuration(Date.now() - info.since);
      return `🌙 AFK (${away}): ${info.reason}\nI'll reply when I'm back.`;
    });
    /** @type {Set<any>} senders already notified in this AFK session */
    this._notified = new Set();
    this._state = this._load();
  }

  _load() {
    try {
      const saved = this._store?.get(this._key);
      if (saved && typeof saved === 'object' && typeof saved.since === 'number') {
        return { reason: String(saved.reason ?? this._defaultReason), since: saved.since };
      }
    } catch {
      // A broken store must never break startup; start fresh.
    }
    return null;
  }

  _persist() {
    if (!this._store) return;
    try {
      if (this._state) this._store.set(this._key, this._state);
      else this._store.delete(this._key);
    } catch {
      // Persistence is best-effort by design.
    }
  }

  get active() {
    return this._state !== null;
  }

  /** @returns {{ reason: string, since: number } | null} */
  info() {
    return this._state ? { ...this._state } : null;
  }

  /** Enter AFK mode. @param {string} [reason] @returns {{ reason: string, since: number }} */
  set(reason) {
    this._state = { reason: String(reason ?? '').trim() || this._defaultReason, since: Date.now() };
    this._notified.clear();
    this._persist();
    return this.info();
  }

  /** Leave AFK mode. Returns the previous info, or null when inactive. */
  clear() {
    const prev = this.info();
    this._state = null;
    this._notified.clear();
    this._persist();
    return prev;
  }

  /**
   * Middleware: outgoing messages clear AFK; incoming private messages
   * from new senders receive the away reply once. Never blocks routing.
   * @returns {Function} middleware
   */
  middleware() {
    return async (ctx, next) => {
      if (!this._state) return next();
      if (ctx.isOutgoing) {
        this.clear();
        return next();
      }
      if (this._selfId !== null && Number(ctx.senderId) === this._selfId) {
        return next(); // never notify yourself (e.g. running .unafk)
      }
      const isPrivate = ctx.chatId !== undefined && ctx.senderId !== undefined
        && Number(ctx.chatId) === Number(ctx.senderId);
      if (isPrivate && !this._notified.has(ctx.senderId)) {
        this._notified.add(ctx.senderId);
        try {
          await ctx.reply(this._format(ctx, this._state));
        } catch {
          // Reply failures (blocked bot, deleted chat…) stay silent.
        }
      }
      return next();
    };
  }

  /**
   * Register `.afk [reason]` and `.unafk` commands on a router.
   * @param {object} router
   * @returns {object} the router
   */
  registerCommands(router) {
    if (typeof router?.command !== 'function') {
      throw new HandlerError('AfkManager.registerCommands: router needs command()');
    }
    router.command('afk', async (ctx) => {
      const info = this.set(ctx.argString);
      await ctx.reply(`🌙 AFK set: ${info.reason}`);
    });
    router.command('unafk', async (ctx) => {
      const prev = this.clear();
      await ctx.reply(prev ? '☀️ AFK cleared — I\'m back.' : 'Not AFK right now.');
    });
    return router;
  }
}
