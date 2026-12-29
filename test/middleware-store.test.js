import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { FakeClient } from '../src/telegram/fake.js';
import { BotRouter } from '../src/bot/router.js';
import { traceMiddleware, recoverMiddleware, timingMiddleware } from '../src/core/middleware.js';
import { createLogger } from '../src/core/logger.js';
import { sleep } from '../src/core/errors.js';
import { JsonStore } from '../src/storage/json-store.js';
import { UserStore } from '../src/storage/user-store.js';

function captureLogger() {
  const lines = [];
  const log = createLogger({ name: 't', level: 'debug', color: false, sink: (line) => lines.push(line) });
  return { lines, log };
}

describe('traceMiddleware', () => {
  it('logs update summary before and after the handler', async () => {
    const { lines, log } = captureLogger();
    const fake = new FakeClient();
    const bot = new BotRouter();
    bot.use(traceMiddleware({ logger: log }));
    bot.command('echo', async (ctx) => ctx.reply(ctx.argString));
    await fake.dispatch(bot, '/echo hi');
    assert.ok(lines.some((l) => l.includes('→ message') && l.includes('cmd=echo')));
    assert.ok(lines.some((l) => l.includes('← message') && /\(\d+ms\)/.test(l)));
  });
});

describe('recoverMiddleware', () => {
  it('catches handler errors, reports and replies instead of propagating', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    const seen = [];
    bot.command('boom', {
      middleware: [recoverMiddleware({ onError: (e) => seen.push(e.message) })],
    }, async () => { throw new Error('kaboom'); });
    await fake.dispatch(bot, '/boom');
    assert.deepEqual(seen, ['kaboom']);
    assert.equal(fake.texts().at(-1), '⚠️ kaboom');
    assert.equal(bot.stats().errors, 0); // recovered before router-level reporting
  });
});

describe('timingMiddleware', () => {
  it('warns when a handler exceeds the budget', async () => {
    const { lines, log } = captureLogger();
    const fake = new FakeClient();
    const bot = new BotRouter();
    bot.command('slow', { middleware: [timingMiddleware({ logger: log, slowMs: 5 })] }, async () => {
      await sleep(30);
    });
    bot.command('fast', { middleware: [timingMiddleware({ logger: log, slowMs: 1000 })] }, async () => {});
    await fake.dispatch(bot, '/slow');
    await fake.dispatch(bot, '/fast');
    const slowLines = lines.filter((l) => l.includes('slow handler'));
    assert.equal(slowLines.length, 1);
    assert.match(slowLines[0], /cmd=slow/);
  });
});

describe('UserStore (memory)', () => {
  it('supports get/set/has/delete/clear/incr/push/merge', () => {
    const store = new UserStore();
    assert.equal(store.get(1, 'name'), undefined);
    store.set(1, 'name', 'Reza');
    assert.equal(store.get(1, 'name'), 'Reza');
    assert.equal(store.has(1, 'name'), true);
    assert.equal(store.incr(1, 'count'), 1);
    assert.equal(store.incr(1, 'count', 4), 5);
    assert.deepEqual(store.push(1, 'tags', 'a'), ['a']);
    assert.deepEqual(store.push(1, 'tags', 'b'), ['a', 'b']);
    store.merge(2, { x: 1 });
    assert.deepEqual(store.userIds().sort(), ['1', '2']);
    assert.deepEqual(store.all(1), { name: 'Reza', count: 5, tags: ['a', 'b'] });
    assert.equal(store.delete(1, 'name'), true);
    assert.equal(store.has(1, 'name'), false);
    assert.equal(store.clear(1), true);
    assert.equal(store.get(1, 'count'), undefined);
    assert.deepEqual(store.userIds(), ['2']);
  });
});

describe('UserStore (persisted via JsonStore)', () => {
  let dir;
  before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zjs-userstore-')); });
  after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('round-trips through disk', async () => {
    const file = path.join(dir, 'state.json');
    const backing = new JsonStore(file, { debounceMs: 5 });
    await backing.load();
    const users = new UserStore({ store: backing });
    users.set(42, 'level', 7);
    users.push(42, 'badges', 'gold');
    users.set(7, 'name', 'Bot');
    await users.flush();

    const backing2 = new JsonStore(file);
    await backing2.load();
    const reopened = new UserStore({ store: backing2 });
    assert.equal(reopened.get(42, 'level'), 7);
    assert.deepEqual(reopened.get(42, 'badges'), ['gold']);
    assert.equal(reopened.get(7, 'name'), 'Bot');
    assert.deepEqual(reopened.userIds().sort(), ['42', '7']);

    reopened.clear(42);
    await reopened.flush();
    const backing3 = new JsonStore(file);
    await backing3.load();
    const again = new UserStore({ store: backing3 });
    assert.equal(again.get(42, 'level'), undefined);
    assert.equal(again.get(7, 'name'), 'Bot');
  });
});
