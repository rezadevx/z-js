import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { FakeClient } from '../src/telegram/fake.js';
import { UserbotRouter } from '../src/userbot/router.js';
import { BotRouter } from '../src/bot/router.js';
import { registerCoreCommands, AfkManager } from '../src/userbot/kit.js';
import { PagedMenu } from '../src/ui/paged-menu.js';
import { loginInteractive, loginBot, loginWithSession, loginWithQr } from '../src/telegram/auth.js';
import { AuthError } from '../src/core/errors.js';
import { sendTyping, typingMiddleware } from '../src/telegram/actions.js';
import { createLogger, fileSink } from '../src/core/logger.js';
import { Client } from '../src/telegram/client.js';

describe('registerCoreCommands', () => {
  it('answers ping/alive/id/sysinfo', async () => {
    const fake = new FakeClient();
    const ub = new UserbotRouter();
    registerCoreCommands(ub, { version: '9.9.9', startedAt: Date.now() - 65_000 });

    await fake.dispatch(ub, '.ping');
    assert.match(fake.edits.at(-1)?.text ?? '', /pong — \d+ms/);

    await fake.dispatch(ub, '.alive');
    assert.match(fake.texts().at(-1), /alive/);
    assert.match(fake.texts().at(-1), /1m 5s/);
    assert.match(fake.texts().at(-1), /version: 9\.9\.9/);

    await fake.dispatch(ub, '.id');
    assert.match(fake.texts().at(-1), /chat: 7/);
    assert.match(fake.texts().at(-1), /sender: 7/);

    await fake.dispatch(ub, '.pong'); // alias
    assert.match(fake.edits.at(-1)?.text ?? '', /pong/);

    await fake.dispatch(ub, '.sysinfo');
    assert.match(fake.texts().at(-1), /node:/);
    assert.match(fake.texts().at(-1), /cpu:/);
  });
});

describe('AfkManager', () => {
  it('notifies each private sender once, clears on outgoing, persists', async () => {
    const fake = new FakeClient();
    const store = new Map();
    const afk = new AfkManager({ store, selfId: 7 });
    const ub = new UserbotRouter();
    ub.use(afk.middleware());
    afk.registerCommands(ub);
    ub.command('ping', async (ctx) => ctx.reply('pong'));

    await fake.dispatch(ub, '.afk lunch break');
    assert.equal(afk.active, true);
    assert.equal(store.get('afk').reason, 'lunch break');
    assert.match(fake.texts().at(-1), /AFK set/);
    const awayCount = () => fake.texts().filter((t) => t.includes('AFK (')).length;
    assert.equal(awayCount(), 0); // setting AFK does not notify yourself

    await fake.dispatch(ub, 'hello?', { senderId: 42 });
    await fake.dispatch(ub, 'you there?', { senderId: 42 });
    assert.equal(awayCount(), 1); // once per sender

    await fake.dispatch(ub, 'hi', { senderId: 43 });
    assert.equal(awayCount(), 2);

    // Re-instantiating from the same store restores the state.
    const restored = new AfkManager({ store });
    assert.equal(restored.active, true);
    assert.equal(restored.info().reason, 'lunch break');

    // Any outgoing message clears AFK.
    await fake.dispatch(ub, '.ping', { outgoing: true });
    assert.equal(afk.active, false);
    assert.equal(store.has('afk'), false);

    await fake.dispatch(ub, 'hello again', { senderId: 42 });
    assert.equal(awayCount(), 2);
  });

  it('.unafk replies and never triggers an away message to self', async () => {
    const fake = new FakeClient();
    const afk = new AfkManager({ selfId: 7 });
    const ub = new UserbotRouter();
    ub.use(afk.middleware());
    afk.registerCommands(ub);
    await fake.dispatch(ub, '.afk busy');
    await fake.dispatch(ub, '.unafk');
    assert.equal(afk.active, false);
    assert.match(fake.texts().at(-1), /AFK cleared/);
    assert.equal(fake.texts().filter((t) => t.includes('AFK (')).length, 0);
  });
});

describe('PagedMenu', () => {
  it('pages through items with in-place edits', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    const menu = new PagedMenu({ perPage: 5, header: '<b>Items</b>' });
    menu.attach(bot);
    const items = Array.from({ length: 12 }, (_, i) => `item${i + 1}`);
    bot.command('list', async (ctx) => menu.show(ctx, items));

    await fake.dispatch(bot, '/list');
    const first = fake.sent.at(-1);
    assert.match(first.text, /1\. item1/);
    assert.match(first.text, /5\. item5/);
    assert.ok(!first.text.includes('item6'));
    assert.deepEqual(
      first.opts.keyboard[0].map((b) => b.data),
      ['page:1', 'page:2'],
    );

    await fake.dispatchCallback(bot, 'page:3');
    assert.equal(fake.edits.length, 1);
    assert.match(fake.edits[0].text, /11\. item11/);
    assert.match(fake.edits[0].text, /12\. item12/);
  });

  it('answers expired lists gracefully', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    const menu = new PagedMenu({});
    menu.attach(bot);
    await fake.dispatchCallback(bot, 'page:2', { chatId: 31337 });
    assert.match(fake.callbacks.at(-1).params.text, /expired/);
  });
});

describe('auth helpers', () => {
  function stubClient(behavior) {
    return {
      captured: null,
      async start(params) {
        this.captured = params;
        if (behavior) await behavior(params);
        return { id: 1 };
      },
      async input(label) { return `answer:${label.trim()}`; },
    };
  }

  it('loginInteractive wires prompts (defaults use client.input)', async () => {
    const client = stubClient();
    const me = await loginInteractive(client);
    assert.equal(me.id, 1);
    assert.equal(await client.captured.phone(), 'answer:Phone number:');
    assert.equal(await client.captured.code(), 'answer:Login code:');
  });

  it('loginBot trims and rejects empty tokens', async () => {
    const client = stubClient();
    await loginBot(client, ' 123:abc ');
    assert.equal(client.captured.botToken, '123:abc');
    await assert.rejects(loginBot(client, '  '), AuthError);
    await assert.rejects(loginInteractive({}), AuthError);
  });

  it('loginWithSession validates and forwards force', async () => {
    const client = stubClient();
    await loginWithSession(client, 'SESSION', true);
    assert.deepEqual([client.captured.session, client.captured.sessionForce], ['SESSION', true]);
    await assert.rejects(loginWithSession(client, ''), AuthError);
  });

  it('loginWithQr passes the handler through', async () => {
    const seen = [];
    const client = stubClient(async (params) => {
      params.qrCodeHandler('https://t.me/qr#abc', new Date(0));
    });
    await loginWithQr(client, (url, expires) => seen.push([url, expires.getTime()]));
    assert.deepEqual(seen, [['https://t.me/qr#abc', 0]]);
  });
});

describe('chat actions', () => {
  it('sendTyping delegates and typingMiddleware wraps the handler', async () => {
    const fake = new FakeClient();
    await sendTyping(fake, 555, 'upload_photo');
    assert.deepEqual(fake.calls.at(-1), { method: 'setTyping', args: [555, 'upload_photo'] });

    const bot = new BotRouter();
    bot.command('slow', { middleware: [typingMiddleware()] }, async (ctx) => ctx.reply('done'));
    await fake.dispatch(bot, '/slow');
    const typingCalls = fake.calls.filter((c) => c.method === 'setTyping');
    assert.deepEqual(typingCalls.at(-2).args, [7, 'typing']);
    assert.deepEqual(typingCalls.at(-1).args, [7, 'cancel']);
  });
});

describe('logger fileSink', () => {
  let dir;
  before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zjs-log-')); });
  after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('appends formatted lines to the file', async () => {
    const file = path.join(dir, 'nested', 'app.log');
    const log = createLogger({ name: 't', level: 'info', color: false, sink: fileSink(file) });
    log.info('hello %s', 'world');
    log.warn('careful');
    const content = await fs.readFile(file, 'utf8');
    assert.match(content, /hello world/);
    assert.match(content, /careful/);
  });
});

describe('Client session/history/typing (fake raw)', () => {
  function wired(raw) {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    client._raw = raw;
    client._mtcute = { thtml: (s) => s, md: (s) => s };
    return client;
  }

  it('export/import session delegate', async () => {
    const calls = [];
    const client = wired({
      async exportSession() { calls.push('export'); return 'SESS'; },
      async importSession(s, f) { calls.push(['import', s, f]); },
    });
    assert.equal(await client.exportSession(), 'SESS');
    await client.importSession('SESS', true);
    assert.deepEqual(calls, ['export', ['import', 'SESS', true]]);
  });

  it('collectHistory follows opaque offsets until limit', async () => {
    const getHistory = async (chatId, params) => {
      if (!params.offset) return Object.assign([{ id: 3 }, { id: 2 }], { total: 3, next: { id: 2, date: 0 } });
      return Object.assign([{ id: 1 }], { total: 3 });
    };
    const client = wired({ getHistory });
    const all = await client.collectHistory('me', { limit: 10, pageSize: 2 });
    assert.deepEqual(all.map((m) => m.id), [3, 2, 1]);
    const firstPage = await client.getHistory('me', { limit: 2 });
    assert.equal(firstPage.total, 3);
  });

  it('setTyping/cancelTyping map to raw.setTyping params', async () => {
    const calls = [];
    const client = wired({ async setTyping(p) { calls.push(p); } });
    await client.setTyping(42);
    await client.cancelTyping(42);
    assert.deepEqual(calls, [
      { peerId: 42, status: 'typing' },
      { peerId: 42, status: 'cancel' },
    ]);
  });
});
