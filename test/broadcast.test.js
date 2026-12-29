import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { broadcast, BroadcastJob } from '../src/telegram/broadcast.js';
import { Client } from '../src/telegram/client.js';

describe('broadcast', () => {
  it('sends to all targets, records failures, honours per-target text', async () => {
    const sent = [];
    const client = {
      async send(chatId, text) {
        if (chatId === 'bad') throw new Error('no such chat');
        sent.push([chatId, text]);
      },
    };
    const progress = [];
    const stats = await broadcast(client, ['a', 'bad', 'c'], (t) => `hi ${t}`, {
      onProgress: (info) => progress.push(info.ok),
    });
    assert.deepEqual(sent, [['a', 'hi a'], ['c', 'hi c']]);
    assert.equal(stats.sent, 2);
    assert.equal(stats.failed, 1);
    assert.equal(stats.failures[0].target, 'bad');
    assert.deepEqual(progress, [true, false, true]);
  });

  it('retries once after a flood wait', async () => {
    let tries = 0;
    const client = {
      async send() {
        tries++;
        if (tries === 1) {
          throw Object.assign(new Error(''), { code: 420, text: 'FLOOD_WAIT_%d', seconds: 0 });
        }
      },
    };
    const stats = await broadcast(client, ['x'], 'hello');
    assert.equal(stats.sent, 1);
    assert.equal(tries, 2);
  });

  it('abort skips the remaining targets', async () => {
    const controller = new AbortController();
    const sent = [];
    const client = {
      async send(chatId) {
        sent.push(chatId);
        if (chatId === 'a') controller.abort();
      },
    };
    const stats = await broadcast(client, ['a', 'b', 'c'], 'hi', { signal: controller.signal });
    assert.deepEqual(sent, ['a']);
    assert.equal(stats.skipped, 2);
  });

  it('BroadcastJob is cancellable and idempotent', async () => {
    const sent = [];
    const client = { async send(chatId) { sent.push(chatId); } };
    const job = new BroadcastJob(client, [1, 2, 3], 'hi');
    assert.equal(job.start(), job.start());
    const stats = await job.start();
    assert.equal(stats.sent, 3);
    assert.equal(job.stats.sent, 3);

    const job2 = new BroadcastJob(client, [1, 2, 3], 'hi');
    job2.cancel();
    const stats2 = await job2.start();
    assert.equal(stats2.skipped, 3);
  });
});

describe('Client media + moderation methods', () => {
  function clientWithRaw(raw) {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    client._raw = raw;
    client._mtcute = {
      InputMedia: { photo: (file) => ({ type: 'photo', file }) },
      thtml: (s) => ({ text: s }),
    };
    return client;
  }

  it('sendMedia forwards caption/keyboard handling', async () => {
    const calls = [];
    const client = clientWithRaw({
      async sendMedia(chatId, media, params) { calls.push([chatId, media, params]); },
    });
    await client.sendMedia('me', 'file-id', { caption: '<b>hi</b>', parseMode: 'html' });
    assert.deepEqual(calls[0][2].caption, { text: '<b>hi</b>' });
    await client.sendPhoto('me', Buffer.from('x'));
    assert.deepEqual(calls[1][1], { type: 'photo', file: Buffer.from('x') });
  });

  it('deleteMessages / forwardMessages / pinMessage shape their calls', async () => {
    const calls = [];
    const client = clientWithRaw({
      async deleteMessagesById(chatId, ids, params) { calls.push(['del', chatId, ids, params]); },
      async forwardMessagesById(params) { calls.push(['fwd', params]); },
      async pinMessage(params) { calls.push(['pin', params]); },
    });
    await client.deleteMessages(100, 5);
    assert.deepEqual(calls[0], ['del', 100, [5], undefined]);
    await client.forwardMessages('me', 100, [1, 2], { silent: true });
    assert.deepEqual(calls[1], ['fwd', { toChatId: 'me', fromChatId: 100, messages: [1, 2], silent: true }]);
    const message = { id: 7 };
    await client.pinMessage(message);
    assert.deepEqual(calls[2], ['pin', { message }]);
    await client.pinMessage({ chatId: 100, message: 9 });
    assert.deepEqual(calls[3], ['pin', { chatId: 100, message: 9 }]);
  });
});
