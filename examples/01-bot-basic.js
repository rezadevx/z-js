/**
 * 01 — Basic bot: /start and /echo commands.
 * Copy `.env.example` to `.env` and fill in API_ID, API_HASH, BOT_TOKEN.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, bold, escapeHtml,
} from '../src/index.js';

loadDotEnv();

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Missing configuration: ${err.message}`);
  console.error('Copy .env.example to .env and set API_ID, API_HASH and BOT_TOKEN.');
  process.exit(1);
}

const bot = new BotRouter({ replyErrors: true });

bot.command('start', async (ctx) => {
  await ctx.reply(
    `${bold('Hello')} from z-js 👋\nTry <code>/echo hello</code>`,
    { parseMode: 'html' },
  );
});

bot.command('echo', async (ctx) => {
  const text = ctx.argString || '(nothing to echo)';
  await ctx.reply(`<b>Echo:</b> ${escapeHtml(text)}`, { parseMode: 'html' });
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Bot @${me.username} is running. Press Ctrl+C to stop.`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
