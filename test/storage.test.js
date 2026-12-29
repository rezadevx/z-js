import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { JsonStore } from '../src/storage/json-store.js';
import { StorageError } from '../src/core/errors.js';

let dir;
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zjs-store-'));
});
after(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('JsonStore', () => {
  it('round-trips through disk atomically', async () => {
    const file = path.join(dir, 'nested', 'data.json');
    const store = new JsonStore(file, { debounceMs: 5 });
    await store.load();
    store.set('a', 1);
    store.set('b', { nested: [1, 2] });
    await store.flush();

    const reopened = new JsonStore(file);
    await reopened.load();
    assert.equal(reopened.get('a'), 1);
    assert.deepEqual(reopened.get('b'), { nested: [1, 2] });
    assert.equal(reopened.size, 2);
    // Atomic write leaves no temp file behind.
    const entries = await fs.readdir(path.dirname(file));
    assert.deepEqual(entries, ['data.json']);
  });

  it('debounced saves happen without an explicit flush', async () => {
    const file = path.join(dir, 'debounced.json');
    const store = new JsonStore(file, { debounceMs: 5 });
    store.set('k', 'v');
    await new Promise((r) => setTimeout(r, 40));
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(raw, { k: 'v' });
    await store.close();
  });

  it('missing file starts empty; corrupt JSON raises StorageError', async () => {
    const missing = new JsonStore(path.join(dir, 'absent.json'));
    await missing.load();
    assert.equal(missing.size, 0);
    assert.equal(missing.get('nope', 'fallback'), 'fallback');

    const corruptFile = path.join(dir, 'corrupt.json');
    await fs.writeFile(corruptFile, '{not json', 'utf8');
    await assert.rejects(new JsonStore(corruptFile).load(), StorageError);
  });

  it('memory-only store (no file) works without touching disk', async () => {
    const store = new JsonStore();
    store.merge({ x: 1, y: 2 });
    assert.equal(store.delete('x'), true);
    assert.deepEqual(store.all(), { y: 2 });
    await store.flush();
    assert.equal(store.file, null);
  });
});
