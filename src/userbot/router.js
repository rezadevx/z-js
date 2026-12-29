/**
 * Userbot router — prefix commands on a user account, owner/sudo guards.
 *
 * Privilege model: when `ownerId`/`sudoers` are configured, only
 * privileged senders (or this account itself, i.e. outgoing messages)
 * trigger handlers; everyone else is ignored before parsing.
 * With neither configured, every sender is accepted (useful in tests
 * and single-user setups where the account only sees its own chats).
 */

import { Router, splitRegistration } from '../core/router.js';
import { idSet, isPrivileged, onlyPrivileged } from '../core/guards.js';

export class UserbotRouter extends Router {
  /**
   * @param {object} [options] forwarded to Router; `prefixes` defaults to `['.']`
   * @param {number} [options.ownerId]
   * @param {number[]} [options.sudoers]
   */
  constructor(options = {}) {
    super({ prefixes: ['.'], ...options });
    this.ownerId = options.ownerId ? Number(options.ownerId) : 0;
    this._sudoers = idSet(options.sudoers ?? []);
    this._privileged = idSet([
      ...(this.ownerId ? [this.ownerId] : []),
      ...this._sudoers,
    ]);
    this._hasPrivileges = this._privileged.size > 0;
  }

  /** @returns {Set<number>} owner + sudo ids */
  get privilegedIds() {
    return new Set(this._privileged);
  }

  isOwner(id) {
    return this.ownerId !== 0 && Number(id) === this.ownerId;
  }

  isSudo(id) {
    return this._sudoers.has(Number(id));
  }

  isPrivileged(id) {
    return this._privileged.has(Number(id));
  }

  /** Middleware restricting a handler to owner/sudo senders of this router. */
  onlyPrivileged(message) {
    return onlyPrivileged(this._privileged, message);
  }

  /** @returns {boolean} whether privileged ids are configured */
  get protects() {
    return this._hasPrivileges;
  }

  _acceptMessage(ctx) {
    if (!this._hasPrivileges) return true;
    return ctx.isOutgoing || isPrivileged(ctx, this._privileged);
  }

  /**
   * Register a command, with optional `ownerOnly` / `sudoOnly` sugar
   * (both mean the privileged set) on top of the base options
   * (`middleware`, `guards`). Chainable.
   *
   * @example
   * router.command('ping', async (ctx) => ctx.reply('pong'))
   * router.command('restart', { ownerOnly: true }, async (ctx) => { ... })
   * @overload
   * @param {string} name
   * @param {import('../core/router.js').Handler} handler
   * @returns {this}
   * @overload
   * @param {string} name
   * @param {object} options
   * @param {import('../core/router.js').Handler} handler
   * @returns {this}
   */
  command(name, ...args) {
    const { options, handler } = splitRegistration(args);
    const effective = { ...options };
    if ((effective.ownerOnly || effective.sudoOnly) && this._hasPrivileges) {
      effective.guards = [this.onlyPrivileged(), ...(effective.guards ?? [])];
    }
    return super.command(name, effective, handler);
  }
}
