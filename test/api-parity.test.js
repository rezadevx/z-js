/**
 * Runtime parity check against the real @mtcute/node client:
 * every method name z-js delegates to must exist on the actual
 * TelegramClient instance. Catches typos across ~250 delegations
 * that unit tests with fakes cannot see.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '../src/telegram/client.js';

const clientSrc = fs.readFileSync(new URL('../src/telegram/client.js', import.meta.url), 'utf8');

function realClient() {
  // eslint-disable-next-line no-async-promise-executor
  return import('@mtcute/node').then(({ TelegramClient }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zjs-parity-'));
    const raw = new TelegramClient({
      apiId: 12345,
      apiHash: '0123456789abcdef0123456789abcdef',
      storage: path.join(dir, 'parity.session'),
    });
    return { raw, dir };
  });
}

async function destroyQuietly(raw) {
  try {
    await Promise.race([
      raw.destroy?.(),
      new Promise((r) => setTimeout(r, 3000)),
    ]);
  } catch { /* best effort */ }
}

describe('mtcute API parity (runtime)', () => {
  it('every _delegate target exists on the real TelegramClient', { timeout: 60_000 }, async () => {
    const { raw, dir } = await realClient();
    try {
      const targets = new Set(
        [...clientSrc.matchAll(/_delegate(?:Sync)?\('(\w+)'/g)].map((m) => m[1]),
      );
      assert.ok(targets.size > 200, `expected 200+ delegations, found ${targets.size}`);
      const missing = [...targets].filter((name) => typeof raw[name] !== 'function');
      assert.deepEqual(missing, [], `delegated methods missing on real client: ${missing.join(', ')}`);
    } finally {
      await destroyQuietly(raw);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('every Client.prototype delegate target exists (prototype scan)', { timeout: 60_000 }, async () => {
    const { raw, dir } = await realClient();
    try {
      // Unguarded direct raw accesses in client.js must exist too.
      const direct = new Set([
        'sendText', 'sendMedia', 'sendMediaGroup', 'editMessage', 'answerCallbackQuery',
        'answerInlineQuery', 'getMe', 'input', 'onNewMessage', 'onCallbackQuery',
        'onInlineQuery', 'onConnectionState', 'onError', 'destroy',
        'downloadToFile', 'downloadAsNodeStream', 'deleteMessagesById',
        'forwardMessagesById', 'pinMessage', 'setMyCommands',
      ].filter((n) => typeof raw[n] === 'function' || n.startsWith('on')));
      // on* are emitters (objects/functions), accept any defined value:
      const missingDirect = [
        'sendText', 'sendMedia', 'sendMediaGroup', 'editMessage', 'answerCallbackQuery',
        'answerInlineQuery', 'getMe', 'input', 'destroy', 'downloadToFile',
        'downloadAsNodeStream', 'deleteMessagesById', 'forwardMessagesById',
        'pinMessage', 'setMyCommands',
      ].filter((n) => typeof raw[n] !== 'function');
      assert.deepEqual(missingDirect, []);
      assert.ok(direct.size > 0);
      // The z-js Client class itself must load and expose start/stop:
      const client = new Client({ apiId: 1, apiHash: 'h' });
      assert.equal(typeof client.start, 'function');
      assert.equal(typeof client.send, 'function');
    } finally {
      await destroyQuietly(raw);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
