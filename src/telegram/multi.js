/**
 * Multi-client manager: run a bot plus several userbots from one process.
 * Each named client owns its session file; starts/stops are concurrent
 * and failure-isolated (one bad account never blocks the others).
 */

import { HandlerError } from '../core/errors.js';
import { Client } from './client.js';
import { createLogger } from '../core/logger.js';

export class ClientManager {
  /**
   * @param {object} [options]
   * @param {(options: object) => Client} [options.factory]
   *        client factory (injectable for tests)
   * @param {object} [options.logger]
   */
  constructor(options = {}) {
    this._factory = options.factory ?? ((opts) => new Client(opts));
    this.log = options.logger ?? createLogger({ name: 'z-js:multi', level: 'silent' });
    /** @type {Map<string, Client>} */
    this._clients = new Map();
  }

  get size() {
    return this._clients.size;
  }

  names() {
    return [...this._clients.keys()];
  }

  /** @returns {Client[]} all registered clients, in insertion order */
  get clients() {
    return [...this._clients.values()];
  }

  has(name) {
    return this._clients.has(name);
  }

  get(name) {
    return this._clients.get(name);
  }

  /**
   * Register a client by name. Pass Client options (a client is created
   * via the factory) or an already-constructed client.
   * @param {string} name
   * @param {object|Client} optionsOrClient
   * @returns {Client} the registered client
   */
  add(name, optionsOrClient) {
    const key = String(name);
    if (!key) throw new HandlerError('ClientManager.add: name is required');
    if (this._clients.has(key)) throw new HandlerError(`ClientManager: duplicate client "${key}"`);
    const isClient = optionsOrClient
      && typeof optionsOrClient === 'object'
      && typeof optionsOrClient.start === 'function'
      && typeof optionsOrClient.send === 'function';
    const client = isClient
      ? optionsOrClient
      : this._factory({ name: key, ...(optionsOrClient ?? {}) });
    this._clients.set(key, client);
    return client;
  }

  /** Remove a client (without stopping it). Returns it, or undefined. */
  remove(name) {
    const client = this._clients.get(name);
    if (client) this._clients.delete(name);
    return client;
  }

  /** Stop and unregister one client. */
  async stopOne(name) {
    const client = this._clients.get(name);
    if (!client) return false;
    this._clients.delete(name);
    await client.stop?.();
    return true;
  }

  /**
   * Start every registered client concurrently. Individual failures are
   * collected, logged, and reported — never thrown — so one expired
   * session doesn't take the whole process down.
   *
   * @param {object|Map<string, object>|((name: string, client: Client) => object)} [params]
   *        start params for all clients, per-name params, or a resolver
   * @returns {Promise<{ started: string[], failed: Array<{ name: string, error: unknown }> }>}
   */
  async startAll(params) {
    const resolve = (name, client) => {
      if (typeof params === 'function') return params(name, client) ?? {};
      if (params instanceof Map) return params.get(name) ?? {};
      return params ?? {};
    };
    const results = await Promise.allSettled(
      [...this._clients.entries()].map(async ([name, client]) => {
        await client.start(resolve(name, client));
        return name;
      }),
    );
    const started = [];
    const failed = [];
    results.forEach((result, i) => {
      const name = this.names()[i];
      if (result.status === 'fulfilled') started.push(result.value);
      else {
        failed.push({ name, error: result.reason });
        this.log.error?.(`client "${name}" failed to start: ${result.reason?.message ?? result.reason}`);
      }
    });
    return { started, failed };
  }

  /** Stop every client concurrently (failure-isolated). */
  async stopAll() {
    const results = await Promise.allSettled(
      [...this._clients.values()].map((client) => client.stop?.()),
    );
    const failed = results.filter((r) => r.status === 'rejected');
    for (const r of failed) {
      this.log.error?.(`error while stopping a client: ${r.reason?.message ?? r.reason}`);
    }
    return { stopped: results.length - failed.length, failed: failed.length };
  }

  /**
   * Send the same text from every started client (e.g. fan-out alerts).
   * @returns {Promise<Array<{ name: string, ok: boolean, error?: unknown }>>}
   */
  async broadcast(chatId, text, opts) {
    return Promise.all(
      [...this._clients.entries()].map(async ([name, client]) => {
        try {
          await client.send(chatId, text, opts);
          return { name, ok: true };
        } catch (error) {
          return { name, ok: false, error };
        }
      }),
    );
  }
}
