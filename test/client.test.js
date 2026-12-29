import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as zjs from '../src/index.js';
import { Client } from '../src/telegram/client.js';
import { ClientManager } from '../src/telegram/multi.js';
import { BotRouter } from '../src/bot/router.js';
import { ConfigError, AuthError } from '../src/core/errors.js';

describe('package root', () => {
  it('exposes the public API without needing credentials or network', () => {
    for (const name of [
      'Client', 'ClientManager', 'BotRouter', 'UserbotRouter', 'JsonStore',
      'Keyboard', 'Menu', 'parseCommand', 'loadConfig', 'createLogger', 'TtlCache',
      'retry', 'Backoff', 'Scheduler', 'paginate', 'pageKeyboard', 'createI18n',
      'ConversationManager', 'loadPlugins', 'broadcast', 'BroadcastJob',
      'FakeClient', 'ReplyKeyboard', 'withTimeout', 'debounce', 'throttle',
      'parseDuration', 'parseBytes', 'parseUserRef', 'inlineArticle', 'InlineResults',
      'cooldown', 'onlyChatIds', 'TimeoutError',
      'registerCoreCommands', 'AfkManager', 'PagedMenu', 'loginInteractive',
      'loginWithQr', 'loginBot', 'loginWithSession', 'sendTyping',
      'typingMiddleware', 'fileSink', 'parseCron', 'nextCronDate',
      'shutdownAll', 'installGracefulShutdown', 'formatHelp',
      'registerHelpCommand', 'syncBotCommands', 'parseMessageLink',
      'traceMiddleware', 'recoverMiddleware', 'timingMiddleware', 'UserStore',
    ]) {
      assert.ok(zjs[name] !== undefined, `missing export: ${name}`);
    }
  });
});

describe('Client (no network)', () => {
  it('validates credentials in the constructor', () => {
    assert.throws(() => new Client({}), ConfigError);
    assert.throws(() => new Client({ apiId: 1 }), ConfigError);
    assert.throws(() => new Client({ apiId: 'x', apiHash: 'h' }), ConfigError);
  });

  it('resolves the session file and starts unstarted', () => {
    const client = new Client({ apiId: 1, apiHash: 'h', name: 'bot' });
    assert.equal(client.started, false);
    assert.equal(client.raw, undefined);
    assert.match(client.sessionFile, /storage[/\\]main\.session$/);
    const custom = new Client({ apiId: 1, apiHash: 'h', session: '/tmp/custom.session' });
    assert.equal(custom.sessionFile, '/tmp/custom.session');
  });

  it('send before start rejects with AuthError', async () => {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    await assert.rejects(client.send('me', 'hi'), AuthError);
  });

  it('editText delegates to raw.editMessage (Message object and id pair)', async () => {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    let got;
    client._raw = { async editMessage(params) { got = params; return params; } };
    const message = { id: 5 };
    await client.editText(message, 'new text');
    assert.equal(got.message, message);
    assert.equal(got.text, 'new text');
    await client.editText({ chatId: 100, message: 9 }, 'second');
    assert.deepEqual([got.chatId, got.message, got.text], [100, 9, 'second']);
  });

  it('attach() is idempotent per router', () => {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    const router = new BotRouter();
    assert.equal(client.attach(router), client);
    client.attach(router);
    assert.equal(client._attached.size, 1);
    assert.throws(() => client.attach({}), TypeError);
  });
});

describe('ClientManager', () => {
  function fakeFactory(calls) {
    return (opts) => ({
      name: opts.name,
      opts,
      async start(params) { calls.push(['start', opts.name, params]); if (opts.failStart) throw new Error('nope'); },
      async stop() { calls.push(['stop', opts.name]); },
      async send(chatId, text) { calls.push(['send', opts.name, chatId, text]); },
    });
  }

  it('registers, starts concurrently, isolates failures, broadcasts', async () => {
    const calls = [];
    const manager = new ClientManager({ factory: fakeFactory(calls) });
    manager.add('bot', { failStart: false });
    manager.add('bad', { failStart: true });
    manager.add('user');

    const result = await manager.startAll((name) => (name === 'bot' ? { botToken: 'T' } : {}));
    assert.deepEqual(result.started.sort(), ['bot', 'user']);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].name, 'bad');

    const sent = await manager.broadcast('me', 'hello');
    assert.ok(sent.every((r) => r.ok));
    assert.equal(calls.filter((c) => c[0] === 'send').length, 3);

    const stopped = await manager.stopAll();
    assert.equal(stopped.stopped, 3);
  });

  it('rejects duplicate names and can remove clients', async () => {
    const manager = new ClientManager({ factory: fakeFactory([]) });
    manager.add('a', {});
    assert.throws(() => manager.add('a', {}), /duplicate/);
    assert.equal(manager.remove('a').name, 'a');
    assert.equal(manager.size, 0);
  });
});
