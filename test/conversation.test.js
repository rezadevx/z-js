import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BotRouter } from '../src/bot/router.js';
import { ConversationManager } from '../src/core/conversation.js';
import { sleep } from '../src/core/errors.js';

function fakeClient() {
  const sent = [];
  return {
    sent,
    async sendText(chatId, text) { sent.push({ chatId, text }); },
  };
}

function msg(text, { id = 1, chatId = 100, senderId = 7 } = {}) {
  return { id, text, outgoing: false, chat: { id: chatId }, sender: { id: senderId } };
}

describe('ConversationManager', () => {
  it('runs a multi-step wizard end to end through router middleware', async () => {
    const client = fakeClient();
    const conv = new ConversationManager();
    const router = new BotRouter();
    router.use(conv.middleware());

    router.command('setup', async (ctx) => {
      await conv.start(ctx, [
        async (ctx2, c) => { await ctx2.reply('Your name?'); return c.next(); },
        async (ctx2, c) => { c.data.name = ctx2.text; await ctx2.reply('Your city?'); return c.next(); },
        async (ctx2, c) => { c.data.city = ctx2.text; return c.done(); },
      ], {
        onDone: async (ctx2, data) => ctx2.reply(`Hi ${data.name} from ${data.city}`),
      });
    });

    await router.handleMessage(client, msg('/setup', { id: 1 }));
    await router.handleMessage(client, msg('Reza', { id: 2 }));
    await router.handleMessage(client, msg('Jakarta', { id: 3 }));

    assert.deepEqual(client.sent.map((s) => s.text), [
      'Your name?', 'Your city?', 'Hi Reza from Jakarta',
    ]);
    assert.equal(conv.size, 0);
  });

  it('cancel word aborts and runs onCancel', async () => {
    const client = fakeClient();
    const conv = new ConversationManager();
    const router = new BotRouter();
    router.use(conv.middleware());
    const cancelled = [];
    router.command('setup', async (ctx) => {
      await conv.start(ctx, [
        async (ctx2, c) => { await ctx2.reply('Name?'); return c.next(); },
        async (_ctx2, c) => c.done(),
      ], { onCancel: async () => { cancelled.push('cancelled'); } });
    });
    await router.handleMessage(client, msg('/setup', { id: 1 }));
    await router.handleMessage(client, msg('cancel', { id: 2 }));
    assert.deepEqual(cancelled, ['cancelled']);
    assert.equal(conv.size, 0);
    // After cancellation the next message goes to normal routing (unmatched).
    assert.equal(await router.handleMessage(client, msg('Reza', { id: 3 })), false);
  });

  it('stay() keeps the same step until the condition passes', async () => {
    const conv = new ConversationManager();
    const ctxOf = (text) => ({ chatId: 1, senderId: 2, text, reply: async () => {} });
    await conv.start(ctxOf(''), [
      async (ctx, c) => (ctx.text === 'yes' ? c.done() : c.stay()),
    ]);
    assert.equal(await conv.handle(ctxOf('no')), true);
    assert.equal(conv.size, 1);
    assert.equal(await conv.handle(ctxOf('yes')), true);
    assert.equal(conv.size, 0);
  });

  it('expires lazily and via sweep, firing onTimeout', async () => {
    const timeouts = [];
    const conv = new ConversationManager({
      onTimeout: (_ctx, data) => timeouts.push(data.tag),
    });
    const ctxOf = (text) => ({ chatId: 1, senderId: 2, text });
    await conv.start(ctxOf(''), [
      async (_ctx, c) => c.next(),
      async (_ctx, c) => c.stay(),
    ], { timeoutMs: 15, data: { tag: 'wizard' } });
    await sleep(25);
    // Expired: handle() drops it and lets routing continue.
    assert.equal(await conv.handle(ctxOf('late')), false);
    assert.deepEqual(timeouts, ['wizard']);

    await conv.start(ctxOf(''), [async (_c, c) => c.stay()], { timeoutMs: 5 });
    await sleep(15);
    assert.equal(conv.sweep(), 1);
    assert.equal(conv.size, 0);
  });

  it('validates start arguments', async () => {
    const conv = new ConversationManager();
    await assert.rejects(conv.start({ chatId: 1 }, [async () => {}]), /chatId and senderId/);
    await assert.rejects(
      conv.start({ chatId: 1, senderId: 2 }, []),
      /non-empty/,
    );
  });
});
