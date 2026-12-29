import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FakeClient } from '../src/telegram/fake.js';
import { BotRouter } from '../src/bot/router.js';

describe('command aliases', () => {
  it('dispatches aliases to the same handler and lists primaries only', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    let runs = 0;
    bot.command('ping', { aliases: ['p', 'pong'] }, async () => { runs++; });
    await fake.dispatch(bot, '/ping');
    await fake.dispatch(bot, '/p');
    await fake.dispatch(bot, '/PONG');
    assert.equal(runs, 3);
    assert.deepEqual(bot.commands(), ['ping']);
    assert.deepEqual(bot.allCommandNames(), ['p', 'ping', 'pong']);
    assert.equal(bot.hasCommand('pong'), true);
  });

  it('rejects duplicate primaries and aliases', () => {
    const bot = new BotRouter();
    bot.command('ping', { aliases: ['p'] }, async () => {});
    assert.throws(() => bot.command('ping', async () => {}), /duplicate/);
    assert.throws(() => bot.command('other', { aliases: ['p'] }, async () => {}), /duplicate/);
    assert.throws(() => bot.command('x', { aliases: ['x'] }, async () => {}), /invalid alias/);
  });
});

describe('router stats', () => {
  it('counts received/handled/ignored/errors', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter({ onError: () => {} });
    bot.command('ok', async (ctx) => ctx.reply('ok'));
    bot.command('boom', async () => { throw new Error('x'); });
    await fake.dispatch(bot, '/ok');
    await fake.dispatch(bot, '/boom');
    await fake.dispatch(bot, '/unknown');
    await fake.dispatch(bot, 'plain text');
    const s = bot.stats();
    assert.equal(s.received, 4);
    assert.equal(s.handled, 2); // /ok + /boom (error still "handled")
    assert.equal(s.ignored, 2);
    assert.equal(s.errors, 1);
    assert.equal(s.commands, 2);
  });
});

describe('autoAnswerCallback', () => {
  it('answers unanswered callbacks with the configured toast', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter({ autoAnswerCallback: 'done' });
    bot.onCallback('a:', async () => {});
    bot.onCallback('b:', async (ctx) => ctx.answer('manual'));
    await fake.dispatchCallback(bot, 'a:1');
    await fake.dispatchCallback(bot, 'b:1');
    assert.deepEqual(fake.callbacks.map((c) => c.params.text), ['done', 'manual']);
  });

  it('stays off by default', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    bot.onCallback('a:', async () => {});
    await fake.dispatchCallback(bot, 'a:1');
    assert.equal(fake.callbacks.length, 0);
  });
});

describe('ctx.pin + ctx.queryText', () => {
  it('pin() delegates to client.pinMessage with the incoming message', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    bot.command('pin', async (ctx) => ctx.pin());
    const msg = await fake.dispatch(bot, '/pin');
    const pinCall = fake.calls.find((c) => c.method === 'pinMessage');
    assert.equal(pinCall.args[0], msg);
  });

  it('exposes queryText string for inline updates', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    let seen;
    bot.onInline(async (ctx) => {
      seen = { text: ctx.queryText, query: ctx.query };
      await ctx.answerInline([]);
    });
    await fake.dispatchInline(bot, 'search cats');
    assert.equal(seen.text, 'search cats');
    assert.equal(seen.query.query, 'search cats');
  });
});
