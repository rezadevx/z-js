import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseCron, nextCronDate } from '../src/core/cron.js';
import { Scheduler } from '../src/core/scheduler.js';
import { HandlerError, sleep } from '../src/core/errors.js';
import { formatHelp, registerHelpCommand, syncBotCommands } from '../src/core/help.js';
import { BotRouter } from '../src/bot/router.js';
import { FakeClient } from '../src/telegram/fake.js';
import { shutdownAll, installGracefulShutdown } from '../src/core/lifecycle.js';
import { parseMessageLink } from '../src/core/validate.js';
import { Client } from '../src/telegram/client.js';
import { ConfigError } from '../src/core/errors.js';

describe('cron parsing', () => {
  it('computes next runs for common expressions', () => {
    const mon9 = parseCron('0 9 * * 1-5');
    // Mon 2026-01-05 08:00 → same day 09:00
    assert.equal(mon9.next(new Date(2026, 0, 5, 8, 0)).getTime(), new Date(2026, 0, 5, 9, 0).getTime());
    // Fri 2026-01-09 10:00 → Mon 2026-01-12 09:00
    assert.equal(mon9.next(new Date(2026, 0, 9, 10, 0)).getTime(), new Date(2026, 0, 12, 9, 0).getTime());

    const every15 = parseCron('*/15 * * * *');
    assert.equal(every15.next(new Date(2026, 0, 1, 10, 7, 30)).getTime(), new Date(2026, 0, 1, 10, 15).getTime());
    assert.deepEqual(
      every15.nextN(2, new Date(2026, 0, 1, 10, 44)).map((d) => d.getMinutes()),
      [45, 0],
    );

    // Leap day jumps years correctly
    const leap = nextCronDate('0 0 29 2 *', new Date(2025, 2, 1));
    assert.equal(leap.getFullYear(), 2028);
    assert.equal(leap.getMonth(), 1);
    assert.equal(leap.getDate(), 29);
  });

  it('matches() and DOM/DOW OR semantics', () => {
    const friday13 = parseCron('0 0 13 * 5'); // 13th OR Friday
    assert.equal(friday13.matches(new Date(2026, 0, 2, 0, 0)), true); // Friday
    assert.equal(friday13.matches(new Date(2026, 0, 13, 0, 0)), true); // 13th (Tue)
    assert.equal(friday13.matches(new Date(2026, 0, 1, 0, 0)), false); // Thu 1st
    assert.equal(friday13.next(new Date(2026, 0, 1, 12, 0)).getDate(), 2);
    const daily9 = parseCron('0 9 * * *');
    assert.equal(daily9.matches(new Date(2026, 5, 15, 9, 0)), true);
    assert.equal(daily9.matches(new Date(2026, 5, 15, 9, 1)), false);
  });

  it('rejects malformed expressions', () => {
    assert.throws(() => parseCron('* * * *'), HandlerError);
    assert.throws(() => parseCron('61 * * * *'), HandlerError);
    assert.throws(() => parseCron('*/0 * * * *'), HandlerError);
    assert.throws(() => parseCron('5-2 * * * *'), HandlerError);
    assert.throws(() => parseCron('x * * * *'), HandlerError);
  });

  it('Scheduler.cron registers, exposes nextDate, cancels', () => {
    const sched = new Scheduler();
    const id = sched.cron('* * * * *', async () => {}, { name: 'every-minute' });
    assert.equal(id, 'every-minute');
    const task = sched._tasks.get('every-minute');
    assert.ok(task.nextDate instanceof Date);
    assert.equal(task.nextDate.getSeconds(), 0);
    const until = task.nextDate.getTime() - Date.now();
    assert.ok(until > 0 && until <= 65_000);
    assert.equal(sched.cancel('every-minute'), true);
    assert.equal(sched.size, 0);
    assert.throws(() => sched.cron('nope', async () => {}), HandlerError);
  });
});

describe('help generation + command sync', () => {
  function routerWithCommands() {
    const bot = new BotRouter();
    bot.command('start', { description: 'Start the bot' }, async () => {});
    bot.command('echo', { description: 'Repeat text', aliases: ['e'] }, async () => {});
    bot.command('hidden', async () => {});
    return bot;
  }

  it('formatHelp renders primary commands with descriptions', () => {
    const bot = routerWithCommands();
    const text = formatHelp(bot, { title: 'My Bot' });
    assert.match(text, /<b>My Bot<\/b>/);
    assert.match(text, /<code>\/start<\/code> — Start the bot/);
    assert.match(text, /<code>\/hidden<\/code>/);
    assert.ok(!text.includes('/e —'), 'aliases hidden by default');
    assert.match(formatHelp(bot, { showAliases: true }), /\(\/e\)/);
    assert.deepEqual(bot.commandInfo('e'), { name: 'echo', description: 'Repeat text', aliases: ['e'] });
    assert.equal(bot.commandInfo('nope'), null);
  });

  it('registerHelpCommand replies with the list', async () => {
    const fake = new FakeClient();
    const bot = routerWithCommands();
    registerHelpCommand(bot);
    await fake.dispatch(bot, '/help');
    const sent = fake.sent.at(-1);
    assert.match(sent.text, /Start the bot/);
    assert.equal(sent.opts.parseMode, 'html');
  });

  it('syncBotCommands pushes primaries (fallback description) and honours skip', async () => {
    const bot = routerWithCommands();
    let received;
    const client = { async setCommands(list) { received = list; } };
    const list = await syncBotCommands(client, bot, { skip: ['hidden'] });
    assert.deepEqual(received, [
      { command: 'echo', description: 'Repeat text' },
      { command: 'start', description: 'Start the bot' },
    ]);
    assert.deepEqual(list, received);
  });
});

describe('graceful shutdown', () => {
  it('closes subjects in order, collects failures, exits 1', async () => {
    const order = [];
    let exitCode = null;
    const result = await shutdownAll([
      async () => { order.push(1); },
      { stop: async () => { order.push(2); } },
      { flush: async () => { throw new Error('flush failed'); } },
      { close: async () => { order.push(4); } },
    ], { exit: (code) => { exitCode = code; } });
    assert.deepEqual(order, [1, 2, 4]);
    assert.equal(result.closed, 3);
    assert.equal(result.failed.length, 1);
    assert.equal(result.failed[0].index, 2);
    assert.equal(exitCode, 1);
  });

  it('times out hung subjects and exits 0 on clean runs', async () => {
    let code = null;
    const slow = await shutdownAll([async () => sleep(200)], {
      timeoutMs: 15, exit: (c) => { code = c; },
    });
    assert.equal(slow.failed.length, 1);
    assert.equal(code, 1);

    code = null;
    const clean = await shutdownAll([{ async stop() {} }], { exit: (c) => { code = c; } });
    assert.equal(clean.closed, 1);
    assert.equal(code, 0);
  });

  it('install/uninstall manages signal listeners', () => {
    const before = process.listenerCount('SIGTERM');
    const uninstall = installGracefulShutdown([], { exit: null });
    assert.equal(process.listenerCount('SIGTERM'), before + 1);
    uninstall();
    assert.equal(process.listenerCount('SIGTERM'), before);
  });
});

describe('parseMessageLink', () => {
  it('parses public and private links, rejects the rest', () => {
    assert.deepEqual(parseMessageLink('https://t.me/durov/123'), { chat: 'durov', messageId: 123 });
    assert.deepEqual(parseMessageLink('t.me/c/123456/78'), { chat: -100123456, messageId: 78 });
    assert.deepEqual(parseMessageLink('https://t.me/somechan/42?comment=1'), { chat: 'somechan', messageId: 42 });
    assert.equal(parseMessageLink('https://t.me/+AbCdEfGh'), null);
    assert.equal(parseMessageLink('hello'), null);
    assert.equal(parseMessageLink('t.me/durov'), null);
    assert.equal(parseMessageLink(42), null);
  });
});

describe('Client quick sends (fake raw)', () => {
  function wired() {
    const calls = [];
    const client = new Client({ apiId: 1, apiHash: 'h' });
    client._mtcute = {
      BotKeyboardBuilder: class { row() { return this; } asInline() { return {}; } },
      thtml: (s) => s,
      md: (s) => s,
    };
    client._raw = {
      async sendMedia(chatId, media, params) { calls.push(['media', chatId, media, params]); return media; },
      async editMessage(params) { calls.push(['edit', params]); return params; },
      async createInviteLink(chatId, params) { calls.push(['invite', chatId, params]); return { link: 'https://t.me/+x' }; },
      async getChatMembers(chatId, params) {
        calls.push(['members', params]);
        if (params.offset === 0) return [{ id: 1 }, { id: 2 }];
        if (params.offset === 2) return [{ id: 3 }];
        return [];
      },
    };
    return { client, calls };
  }

  it('sendLocation/Venue/Contact/Dice/Sticker build media payloads', async () => {
    const { client, calls } = wired();
    await client.sendLocation('me', -6.2, 106.8);
    assert.deepEqual(calls.at(-1)[2], { type: 'geo', latitude: -6.2, longitude: 106.8 });

    await client.sendVenue('me', { latitude: 1, longitude: 2, title: 'Cafe', address: 'Jl. X' });
    assert.equal(calls.at(-1)[2].type, 'venue');

    await client.sendContact('me', { phoneNumber: '+62812', firstName: 'Reza' });
    assert.deepEqual(
      [calls.at(-1)[2].type, calls.at(-1)[2].phone, calls.at(-1)[2].firstName],
      ['contact', '+62812', 'Reza'],
    );

    await client.sendDice('me');
    assert.deepEqual(calls.at(-1)[2], { type: 'dice', emoji: '🎲' });

    await client.sendSticker('me', 'file123');
    assert.equal(calls.at(-1)[2], 'file123');
    await client.sendSticker('me', { file: 'f2' });
    assert.deepEqual(calls.at(-1)[2], { type: 'sticker', file: 'f2' });

    await assert.rejects(client.sendVenue('me', { latitude: 1, longitude: 2 }), ConfigError);
    await assert.rejects(client.sendContact('me', { phone: '1' }), ConfigError);
  });

  it('sendPoll builds poll/quiz media and validates answers', async () => {
    const { client, calls } = wired();
    await client.sendPoll('me', 'Pick one', ['A', 'B']);
    assert.equal(calls.at(-1)[2].type, 'poll');
    assert.deepEqual(calls.at(-1)[2].answers, ['A', 'B']);

    await client.sendPoll('me', 'Quiz?', ['x', 'y'], { quiz: true, correctIndex: 1 });
    assert.equal(calls.at(-1)[2].type, 'quiz');
    assert.equal(calls.at(-1)[2].correctIndex, 1);

    await assert.rejects(client.sendPoll('me', 'Q', ['only']), ConfigError);
  });

  it('editMedia, createInviteLink, collectChatMembers delegate', async () => {
    const { client, calls } = wired();
    const message = { id: 9 };
    await client.editMedia(message, 'new-file-id', { caption: 'cap' });
    assert.equal(calls.at(-1)[1].media, 'new-file-id');
    assert.equal(calls.at(-1)[1].message, message);

    const link = await client.createInviteLink(-1001, { usageLimit: 5 });
    assert.equal(link.link, 'https://t.me/+x');
    assert.deepEqual(calls.at(-1).slice(1), [-1001, { usageLimit: 5 }]);

    const members = await client.collectChatMembers(-1001, { limit: 10 });
    assert.deepEqual(members.map((m) => m.id), [1, 2, 3]);
    assert.deepEqual(calls.filter((c) => c[0] === 'members').map((c) => c[1].offset), [0, 2, 3]);
  });
});
