import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { FakeClient } from '../src/telegram/fake.js';
import { BotRouter } from '../src/bot/router.js';
import { UserbotRouter } from '../src/userbot/router.js';
import { cooldown, onlyChatIds, when } from '../src/core/guards.js';
import { AccessDeniedError } from '../src/core/errors.js';
import {
  inlineArticle, inlinePhoto, inlineGeo, inlineContact, inlineResult, InlineResults,
} from '../src/bot/inline.js';
import { ReplyKeyboard, Keyboard } from '../src/ui/keyboards.js';
import { Client } from '../src/telegram/client.js';

describe('FakeClient', () => {
  it('drives a BotRouter end to end and records traffic', async () => {
    const fake = new FakeClient();
    const bot = new BotRouter();
    bot.command('echo', async (ctx) => ctx.reply(ctx.argString || '(empty)'));
    bot.onCallback('menu:', async (ctx) => ctx.answer(`opened ${ctx.data}`));
    bot.onInline(async (ctx) => ctx.answerInline([inlineArticle({ title: ctx.queryText || 'none' })]));

    await fake.dispatch(bot, '/echo hello world');
    assert.deepEqual(fake.texts(), ['hello world']);
    assert.equal(fake.sent[0].chatId, 7);

    await fake.dispatchCallback(bot, 'menu:home');
    assert.equal(fake.callbacks.length, 1);
    assert.equal(fake.callbacks[0].params.text, 'opened menu:home');

    await fake.dispatchInline(bot, 'search term');
    assert.equal(fake.inlineAnswers[0].results[0].title, 'search term');

    fake.reset();
    assert.equal(fake.sent.length, 0);
    assert.equal((await fake.getMe()).username, 'fake_bot');
  });

  it('drives a UserbotRouter with outgoing self-messages', async () => {
    const fake = new FakeClient();
    const ub = new UserbotRouter({ ownerId: 7 });
    const seen = [];
    ub.command('ping', async (ctx) => { seen.push(ctx.senderId); await ctx.reply('pong'); });
    await fake.dispatch(ub, '.ping'); // sender 7 == owner
    await fake.dispatch(ub, '.ping', { senderId: 8 }); // outsider ignored
    await fake.dispatch(ub, '.ping', { senderId: 8, outgoing: true }); // self passes filter
    assert.deepEqual(seen, [7, 8]);
    assert.deepEqual(fake.texts(), ['pong', 'pong']);
  });

  it('message objects support replyText/editText capture', async () => {
    const fake = new FakeClient();
    const msg = fake.message('hi', { chatId: 555, senderId: 9 });
    await msg.replyText('yo');
    await msg.editText('changed');
    assert.deepEqual(fake.sent[0], { chatId: 555, text: 'yo', opts: undefined });
    assert.equal(fake.edits[0].text, 'changed');
    assert.equal(fake.edits[0].target, msg);
  });
});

describe('inline result builders', () => {
  it('builds typed results with auto ids and passthrough fields', () => {
    const a = inlineArticle({ title: 'T', description: 'D', url: 'https://x.test' });
    assert.equal(a.type, 'article');
    assert.equal(a.title, 'T');
    assert.equal(a.url, 'https://x.test');
    assert.ok(a.id);
    const p = inlinePhoto({ media: 'https://img.test/c.jpg', title: 'Cat' });
    assert.equal(p.type, 'photo');
    assert.equal(p.media, 'https://img.test/c.jpg');
    assert.notEqual(p.id, a.id);
    assert.equal(inlineResult('custom', { id: 'mine', extra: 1 }).id, 'mine');
    assert.equal(InlineResults.geo({ latitude: 1, longitude: 2 }).type, 'geo');
  });

  it('validates required fields', () => {
    assert.throws(() => inlineArticle({}), /"title" is required/);
    assert.throws(() => inlinePhoto({}), /"media" is required/);
    assert.throws(() => inlineContact({}), /"phoneNumber" is required/);
    assert.throws(() => inlineGeo({ latitude: 1 }), /"longitude" is required/);
  });
});

describe('new guards', () => {
  it('cooldown denies repeat use inside the window, per sender', async () => {
    const fake = new FakeClient();
    const errors = [];
    const bot = new BotRouter({ onError: (e) => errors.push(e) });
    let runs = 0;
    bot.command('spin', { guards: [cooldown(60_000)] }, async () => { runs++; });
    await fake.dispatch(bot, '/spin');
    await fake.dispatch(bot, '/spin', { senderId: 8 });
    await fake.dispatch(bot, '/spin', { id: undefined });
    // Third dispatch above reused default sender 7 with a fresh message id via fake seq.
    assert.equal(runs, 2);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof AccessDeniedError);
    assert.match(errors[0].message, /Slow down/);
  });

  it('onlyChatIds and when() gate access', async () => {
    const fake = new FakeClient();
    const errors = [];
    const bot = new BotRouter({ onError: (e) => errors.push(e) });
    let runs = 0;
    bot.command('log', { guards: [onlyChatIds([555])] }, async () => { runs++; });
    bot.command('flag', { guards: [when(async () => false, 'off')] }, async () => { runs += 10; });
    await fake.dispatch(bot, '/log', { chatId: 555 });
    await fake.dispatch(bot, '/log', { chatId: 777 });
    await fake.dispatch(bot, '/flag');
    assert.equal(runs, 1);
    assert.equal(errors.length, 2);
  });
});

describe('ReplyKeyboard', () => {
  it('builds validated plain rows', () => {
    const kb = new ReplyKeyboard()
      .button('Yes')
      .location('Share location')
      .newRow()
      .row('No', { text: 'Share phone', requestContact: true });
    assert.deepEqual(kb.build(), [
      [{ text: 'Yes' }, { text: 'Share location', requestLocation: true }],
      [{ text: 'No' }, { text: 'Share phone', requestContact: true }],
    ]);
    assert.equal(kb.size, 4);
    assert.throws(() => new ReplyKeyboard().button(''), TypeError);
    assert.deepEqual(ReplyKeyboard.reply([['a']]), [[{ text: 'a' }]]);
  });
});

describe('Client additions (fake mtcute namespace)', () => {
  class FakeBuilder {
    constructor() { this.rows = []; }
    row(r) { this.rows.push(r); return this; }
    asInline() { return { type: 'inline', buttons: this.rows }; }
    asReply() { return { type: 'reply', buttons: this.rows }; }
  }

  function wiredClient(rawCalls) {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    client._mtcute = {
      BotKeyboardBuilder: FakeBuilder,
      thtml: (s) => ({ html: s }),
      md: (s) => ({ md: s }),
      InputMedia: { photo: (file) => ({ type: 'photo', file }) },
    };
    client._raw = {
      async sendText(chatId, text, params) { rawCalls.push(['sendText', chatId, text, params]); },
      async sendMediaGroup(chatId, medias, params) { rawCalls.push(['group', chatId, medias, params]); return medias; },
      async setMyCommands(params) { rawCalls.push(['setCommands', params]); },
      async downloadToFile(filename, location, params) { rawCalls.push(['download', filename, location, params]); },
      downloadAsNodeStream(location, params) { rawCalls.push(['stream', location, params]); return 'STREAM'; },
    };
    return client;
  }

  it('markdown parseMode and reply keyboard conversion flow into sendText', async () => {
    const calls = [];
    const client = wiredClient(calls);
    await client.send('me', '**hi**', { parseMode: 'markdown' });
    assert.deepEqual(calls[0][2], { md: '**hi**' });
    const kb = new ReplyKeyboard().button('Yes').contact('Phone');
    await client.send('me', 'pick', { replyKeyboard: kb });
    const markup = calls[1][3].replyMarkup;
    assert.equal(markup.type, 'reply');
    assert.deepEqual(markup.buttons[0][1], { type: 'request_contact', text: 'Phone' });
  });

  it('inline keyboard conversion uses BotKeyboardBuilder', async () => {
    const calls = [];
    const client = wiredClient(calls);
    await client.send('me', 'x', { keyboard: new Keyboard().button('A', 'a:1') });
    const markup = calls[0][3].replyMarkup;
    assert.equal(markup.type, 'inline');
    assert.equal(markup.buttons[0][0].text, 'A');
    assert.ok(markup.buttons[0][0].data instanceof Uint8Array);
  });

  it('sendMediaGroup, setCommands, downloads delegate correctly', async () => {
    const calls = [];
    const client = wiredClient(calls);
    await client.sendMediaGroup('me', ['p1', 'p2']);
    assert.deepEqual(calls[0].slice(0, 3), ['group', 'me', ['p1', 'p2']]);

    await client.setCommands([{ command: '/start', description: 'Start' }, { name: 'echo' }]);
    assert.deepEqual(calls[1][1].commands, [
      { command: 'start', description: 'Start' },
      { command: 'echo', description: '' },
    ]);

    await client.downloadToFile('/tmp/x.jpg', { file: 'fid' });
    assert.equal(calls[2][0], 'download');
    assert.equal(client.downloadStream({ file: 'fid' }), 'STREAM');
  });
});
