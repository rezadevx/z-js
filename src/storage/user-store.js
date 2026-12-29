import { JsonStore } from './json-store.js';

/**
 * Per-user key/value data. Layout in the backing store: one root key per
 * user id holding a plain object. Works with any store that exposes
 * get/set/delete/all (z-js JsonStore qualifies). Without a backing store it
 * uses a memory-only JsonStore.
 */
export class UserStore {
  /** @param {{ store?: { get, set, delete, all, flush? } }} [options] */
  constructor({ store } = {}) {
    this.store = store ?? new JsonStore();
  }

  _id(uid) {
    return String(uid);
  }

  _obj(uid) {
    return this.store.get(this._id(uid), {}) ?? {};
  }

  _put(uid, obj) {
    this.store.set(this._id(uid), obj);
  }

  get(uid, key) {
    return this._obj(uid)[key];
  }

  has(uid, key) {
    return Object.prototype.hasOwnProperty.call(this._obj(uid), key);
  }

  set(uid, key, value) {
    const obj = this._obj(uid);
    obj[key] = value;
    this._put(uid, obj);
    return value;
  }

  /** Add `by` to a numeric key (missing counts as 0). Returns the new value. */
  incr(uid, key, by = 1) {
    return this.set(uid, key, (Number(this.get(uid, key)) || 0) + by);
  }

  /** Append to an array key. Returns the whole array. */
  push(uid, key, value) {
    const cur = this.get(uid, key);
    const list = Array.isArray(cur) ? [...cur, value] : [value];
    this.set(uid, key, list);
    return list;
  }

  merge(uid, obj) {
    const cur = this._obj(uid);
    this._put(uid, Object.assign(cur, obj));
    return this.all(uid);
  }

  /** @returns {boolean} true if the key existed */
  delete(uid, key) {
    const obj = this._obj(uid);
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
    delete obj[key];
    this._put(uid, obj);
    return true;
  }

  /** Remove all data for a user. @returns {boolean} true if the user had data */
  clear(uid) {
    return this.store.delete(this._id(uid));
  }

  all(uid) {
    return { ...this._obj(uid) };
  }

  userIds() {
    return Object.keys(this.store.all());
  }

  async flush() {
    await this.store.flush?.();
  }
}
