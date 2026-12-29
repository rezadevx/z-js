/**
 * 09 — Testing your bot without Telegram: drive a real BotRouter with
 * FakeClient, assert on what it sent. Runs fully offline; exit code 0
 * means every assertion passed.
 *
 * Run: npm run example:testing
 */
import assert from 'node:assert/strict';
import { BotRouter, FakeClient, Keyboard, inlineArticle } from '../src/index.js';

const bot = new BotRouter();

bot.command('start', async (ctx) => {
  await ctx.reply('Welcome! Try /echo <text>', {
    parseMode: 'html',
    keyboard: new Keyboard().button('Ping', 'menu:ping'),
  });
});

bot.command('echo', async (ctx) => {
  await ctx.reply(ctx.argString || '(nothing to echo)');
});

bot.onCallback('menu:', async (ctx) => {
  await ctx.answer(ctx.data === 'menu:ping' ? 'pong' : 'unknown');
});

bot.onInline(async (ctx) => {
  await ctx.answerInline([
    inlineArticle({ title: ctx.queryText || 'empty query', description: 'from example 09' }),
  ]);
});

const fake = new FakeClient();

// /start → welcome + keyboard
await fake.dispatch(bot, '/start');
assert.match(fake.texts().at(-1), /Welcome/);
assert.equal(fake.sent.at(-1).opts.keyboard.build()[0][0].data, 'menu:ping');
console.log('ok - /start replies with welcome + keyboard');

// /echo → mirrors arguments
await fake.dispatch(bot, '/echo hello z-js');
assert.equal(fake.texts().at(-1), 'hello z-js');
console.log('ok - /echo mirrors its argument');

// callback → toast answer recorded
await fake.dispatchCallback(bot, 'menu:ping');
assert.equal(fake.callbacks.at(-1).params.text, 'pong');
console.log('ok - callback answered with toast');

// inline query → article result carries the query text
await fake.dispatchInline(bot, 'cats');
assert.equal(fake.inlineAnswers.at(-1).results[0].title, 'cats');
console.log('ok - inline query answered with article');

const me = await fake.getMe();
console.log(`ok - getMe() -> @${me.username}`);

console.log('\nAll FakeClient checks passed. No network was used.');
