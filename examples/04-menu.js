/**
 * 04 — Inline menu: /menu renders a keyboard; callbacks swap the page
 * by editing the same message in place (no spam, no extra messages).
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, Keyboard, bold, escapeHtml,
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

const PAGES = {
  home: {
    text: `${bold('Main menu')}\nPick a page below.`,
    keyboard: () => new Keyboard()
      .button('📄 About', 'menu:about')
      .button('⚙️ Settings', 'menu:settings')
      .newRow()
      .url('🌐 mtcute', 'https://mtcute.dev'),
  },
  about: {
    text: `${bold('About')}\nz-js page rendered by editing one message.`,
    keyboard: () => new Keyboard().button('⬅️ Back', 'menu:home'),
  },
  settings: {
    text: `${bold('Settings')}\nToggle echo mode (demo state in memory).`,
    keyboard: (state) => new Keyboard()
      .button(state.echo ? 'Echo: ON ✅' : 'Echo: OFF', 'toggle:echo')
      .newRow()
      .button('⬅️ Back', 'menu:home'),
  },
};

const state = { echo: true };

const bot = new BotRouter();

bot.command('menu', async (ctx) => {
  const page = PAGES.home;
  await ctx.reply(page.text, { parseMode: 'html', keyboard: page.keyboard(state) });
});

bot.command('echo', async (ctx) => {
  if (!state.echo) return; // echo mode off (see Settings)
  await ctx.reply(escapeHtml(ctx.argString || '(empty)'), { parseMode: 'html' });
});

bot.onCallback('menu:', async (ctx) => {
  const page = PAGES[ctx.data.slice('menu:'.length)];
  if (!page) return ctx.answer('Unknown page');
  await ctx.answer();
  await ctx.edit(page.text, { parseMode: 'html', keyboard: page.keyboard(state) });
});

bot.onCallback('toggle:echo', async (ctx) => {
  state.echo = !state.echo;
  await ctx.answer(`Echo ${state.echo ? 'on' : 'off'}`);
  const page = PAGES.settings;
  await ctx.edit(page.text, { parseMode: 'html', keyboard: page.keyboard(state) });
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Menu bot @${me.username} is running.`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
