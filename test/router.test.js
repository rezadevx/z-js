import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { BotRouter } from '../src/bot/router.js';
import { UserbotRouter } from '../src/userbot/router.js';
import { onlyPrivileged } from '../src/core/guards.js';
import { AccessDeniedError } from '../src/core/errors.js';

/** Fake mtcute-ish client: records every sendText call. */
function fakeClient() {
  const sent = [];
  return {
    sent,
    async sendText(chatId, text) {
      sent.push({ chatId, text });
      return { chatId, text };
    },
    async answerCallbackQuery(query, params) {
      sent.push({ callback: query, params });
    },
    async answerInlineQuery(query, results) {
      sent.push({ inline: query, results });
    },
  };
}

function msg(text, { id = 1, chatId = 100, senderId = 7, outgoing = false, chatType } = {}) {
  return {
    id,
    text,
    outgoing,
    chat: chatType ? { id: chatId, type: chatType } : { id: chatId },
    sender: { id: senderId },
  };
}

describe('BotRouter commands', () => {
  it('dispatches /commands with args and ctx.reply', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    let seenArgs;
    router.command('echo', async (ctx) => {
      seenArgs = ctx.args;
      await ctx.reply(ctx.args.join(' '));
    });
    const handled = await router.handleMessage(client, msg('/echo hello world'));
    assert.equal(handled, true);
    assert.deepEqual(seenArgs, ['hello', 'world']);
    assert.deepEqual(client.sent, [{ chatId: 100, text: 'hello world' }]);
  });

  it('uses message.replyText when the message provides it', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const replies = [];
    router.command('hi', async (ctx) => ctx.reply('hello'));
    const m = msg('/hi');
    m.replyText = async (t) => replies.push(t);
    await router.handleMessage(client, m);
    assert.deepEqual(replies, ['hello']);
    assert.deepEqual(client.sent, []);
  });

  it('returns false for unknown commands and plain text without fallback', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    router.command('start', async () => {});
    assert.equal(await router.handleMessage(client, msg('/unknown')), false);
    assert.equal(await router.handleMessage(client, msg('just chatting')), false);
    assert.equal(await router.handleMessage(client, msg('')), false);
  });

  it('fallback catches unmatched messages', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const seen = [];
    router.fallback(async (ctx) => { seen.push(ctx.text); });
    assert.equal(await router.handleMessage(client, msg('anything')), true);
    assert.deepEqual(seen, ['anything']);
  });

  it('hears matches exact text (case-insensitive) and regex with groups', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const seen = [];
    router.hears('ping', async (ctx) => { seen.push(['exact', ctx.text]); });
    router.hears(/^sum (\d+)\+(\d+)$/, async (ctx) => {
      seen.push(['sum', Number(ctx.match[1]) + Number(ctx.match[2])]);
    });
    await router.handleMessage(client, msg('PING'));
    await router.handleMessage(client, msg('sum 2+40'));
    assert.deepEqual(seen, [['exact', 'PING'], ['sum', 42]]);
  });

  it('rejects duplicate command registration', () => {
    const router = new BotRouter();
    router.command('x', async () => {});
    assert.throws(() => router.command('x', async () => {}), /duplicate/);
  });
});

describe('middleware + guards + error containment', () => {
  it('runs middleware onion-style: global, route, handler', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const order = [];
    router.use(async (ctx, next) => { order.push('global:before'); await next(); order.push('global:after'); });
    router.command('go', {
      middleware: [async (ctx, next) => { order.push('route:before'); await next(); order.push('route:after'); }],
    }, async () => { order.push('handler'); });
    await router.handleMessage(client, msg('/go'));
    assert.deepEqual(order, ['global:before', 'route:before', 'handler', 'route:after', 'global:after']);
  });

  it('a denied guard reaches onError and never runs the handler', async () => {
    const client = fakeClient();
    const errors = [];
    const router = new BotRouter({ onError: (err) => errors.push(err) });
    let ran = false;
    router.command('admin', { guards: [onlyPrivileged(new Set([999]))] }, async () => { ran = true; });
    const handled = await router.handleMessage(client, msg('/admin', { senderId: 7 }));
    assert.equal(handled, true);
    assert.equal(ran, false);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof AccessDeniedError);
  });

  it('handler errors are contained and reported, dispatch keeps working', async () => {
    const client = fakeClient();
    const errors = [];
    const router = new BotRouter({ onError: (err) => errors.push(err) });
    router.command('boom', async () => { throw new Error('kaboom'); });
    router.command('fine', async (ctx) => ctx.reply('fine'));
    assert.equal(await router.handleMessage(client, msg('/boom', { id: 1 })), true);
    assert.equal(await router.handleMessage(client, msg('/fine', { id: 2 })), true);
    assert.deepEqual(client.sent, [{ chatId: 100, text: 'fine' }]);
    assert.equal(errors[0].message, 'kaboom');
  });

  it('replyErrors answers access-denied instead of exploding', async () => {
    const client = fakeClient();
    const router = new BotRouter({ replyErrors: true });
    router.command('admin', { guards: [onlyPrivileged([999])] }, async () => {});
    await router.handleMessage(client, msg('/admin'));
    assert.equal(client.sent.at(-1).text, '⛔ Access denied');
  });
});

describe('dedupe + rate limit', () => {
  it('drops duplicate message ids', async () => {
    const client = fakeClient();
    const router = new BotRouter({ dedupe: true });
    let runs = 0;
    router.command('ping', async () => { runs++; });
    assert.equal(await router.handleMessage(client, msg('/ping', { id: 5 })), true);
    assert.equal(await router.handleMessage(client, msg('/ping', { id: 5 })), true);
    assert.equal(runs, 1);
  });

  it('rate limits per sender', async () => {
    const client = fakeClient();
    const router = new BotRouter({ rateLimit: { limit: 1, windowMs: 60_000 } });
    let runs = 0;
    router.command('ping', async () => { runs++; });
    await router.handleMessage(client, msg('/ping', { id: 1 }));
    await router.handleMessage(client, msg('/ping', { id: 2 }));
    await router.handleMessage(client, msg('/ping', { id: 3, senderId: 8 }));
    assert.equal(runs, 2);
  });
});

describe('BotRouter callbacks + inline', () => {
  it('routes callback data by prefix and by regex, answers via ctx', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const seen = [];
    router.onCallback('menu:', async (ctx) => { seen.push(ctx.data); await ctx.answer('opened'); });
    router.onCallback(/^page:(\d+)$/, async (ctx) => { seen.push(`page:${ctx.match[1]}`); });
    assert.equal(await router.handleCallback(client, { dataStr: 'menu:main', user: { id: 7 } }), true);
    assert.equal(await router.handleCallback(client, { dataStr: 'page:12', user: { id: 7 } }), true);
    assert.equal(await router.handleCallback(client, { dataStr: 'nope', user: { id: 7 } }), false);
    assert.deepEqual(seen, ['menu:main', 'page:12']);
    assert.equal(client.sent[0].params.text, 'opened');
  });

  it('ctx.edit from a callback targets the originating chat + messageId', async () => {
    const client = fakeClient();
    const edits = [];
    client.editText = async (target, text) => { edits.push([target, text]); };
    const router = new BotRouter();
    router.onCallback('menu:', async (ctx) => { await ctx.edit('updated'); });
    await router.handleCallback(client, {
      dataStr: 'menu:home', chat: { id: 100 }, messageId: 55, user: { id: 7 },
    });
    assert.deepEqual(edits, [[{ chatId: 100, message: 55 }, 'updated']]);
  });

  it('answers inline queries through the first registered handler', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    router.onInline(async (ctx) => { await ctx.answerInline([{ type: 'x' }]); });
    assert.equal(await router.handleInline(client, { query: 'hi', user: { id: 7 } }), true);
    assert.deepEqual(client.sent[0].results, [{ type: 'x' }]);
  });
});

describe('UserbotRouter privileges', () => {
  it('ignores outsiders, accepts owner/sudo and outgoing self-messages', async () => {
    const client = fakeClient();
    const router = new UserbotRouter({ ownerId: 111, sudoers: [222] });
    const seen = [];
    router.command('ping', async (ctx) => { seen.push(ctx.senderId); });

    assert.equal(await router.handleMessage(client, msg('.ping', { senderId: 999 })), false);
    assert.equal(await router.handleMessage(client, msg('.ping', { id: 2, senderId: 111 })), true);
    assert.equal(await router.handleMessage(client, msg('.ping', { id: 3, senderId: 222 })), true);
    assert.equal(await router.handleMessage(client, msg('.ping', { id: 4, senderId: 555, outgoing: true })), true);
    assert.deepEqual(seen, [111, 222, 555]);
    assert.equal(router.isOwner(111), true);
    assert.equal(router.isSudo(222), true);
    assert.equal(router.isPrivileged(999), false);
  });

  it('ownerOnly blocks outgoing messages from a non-privileged account id', async () => {
    const client = fakeClient();
    const errors = [];
    const router = new UserbotRouter({ ownerId: 111, onError: (e) => errors.push(e) });
    let ran = false;
    router.command('restart', { ownerOnly: true }, async () => { ran = true; });
    // Outgoing passes the accept filter, but sender 555 is not the owner.
    await router.handleMessage(client, msg('.restart', { senderId: 555, outgoing: true }));
    assert.equal(ran, false);
    assert.ok(errors[0] instanceof AccessDeniedError);
    // The owner themself can run it.
    await router.handleMessage(client, msg('.restart', { id: 2, senderId: 111 }));
    assert.equal(ran, true);
  });

  it('accepts everyone when no privileges are configured', async () => {
    const client = fakeClient();
    const router = new UserbotRouter();
    let ran = false;
    router.command('ping', async () => { ran = true; });
    assert.equal(await router.handleMessage(client, msg('.ping', { senderId: 4242 })), true);
    assert.equal(ran, true);
  });
});
