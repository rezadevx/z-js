import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { StorageError } from '../core/errors.js';

/**
 * Small JSON key/value store. With a file path it persists atomically
 * (write to a temp file, then rename) with debounced saves. Without a path
 * it is memory-only.
 */
export class JsonStore {
  /**
   * @param {string|null} [file=null] JSON file path, or null for memory-only
   * @param {{ debounceMs?: number }} [options]
   */
  constructor(file = null, options = {}) {
    this.file = file;
    this.debounceMs = options.debounceMs ?? 250;
    this._data = {};
    this._timer = null;
    this._saving = Promise.resolve();
  }

  /** Read the file into memory. A missing file starts empty. */
  async load() {
    if (!this.file) return this;
    let raw;
    try {
      raw = await fsp.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return this;
      throw new StorageError(`cannot read ${this.file}`, err);
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('root must be an object');
      }
      this._data = parsed;
    } catch (err) {
      throw new StorageError(`corrupt JSON in ${this.file}`, err);
    }
    return this;
  }

  get size() {
    return Object.keys(this._data).length;
  }

  has(key) {
    return Object.prototype.hasOwnProperty.call(this._data, key);
  }

  get(key, fallback = undefined) {
    return this.has(key) ? this._data[key] : fallback;
  }

  set(key, value) {
    this._data[key] = value;
    this._schedule();
    return this;
  }

  /** @returns {boolean} true if the key existed */
  delete(key) {
    if (!this.has(key)) return false;
    delete this._data[key];
    this._schedule();
    return true;
  }

  merge(obj) {
    Object.assign(this._data, obj);
    this._schedule();
    return this;
  }

  /** Shallow copy of every entry. */
  all() {
    return { ...this._data };
  }

  _schedule() {
    if (!this.file) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this._write().catch(() => {});
    }, this.debounceMs);
    this._timer.unref?.();
  }

  _write() {
    // Serialise writes so two saves never race on the same temp file.
    this._saving = this._saving.then(() => this._writeNow());
    return this._saving;
  }

  async _writeNow() {
    const dir = path.dirname(this.file);
    await fsp.mkdir(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(this._data, null, 2), 'utf8');
      await fsp.rename(tmp, this.file);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw new StorageError(`cannot write ${this.file}`, err);
    }
  }

  /** Write pending changes now. No-op for memory-only stores. */
  async flush() {
    if (!this.file) return;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    await this._write();
  }

  /** Flush and stop the debounce timer. */
  async close() {
    await this.flush();
  }
}
