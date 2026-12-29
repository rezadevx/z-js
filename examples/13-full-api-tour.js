/**
 * 13 — Full API tour part 2: folders, drafts, reactions, search,
 * sticker sets, bot info. Commands degrade gracefully (short error
 * reply) when the running account lacks the permission — most of these
 * are user-account features.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter,
  registerHelpCommand, shortError,
} from '../src/index.js';

loadDotEnv();

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Missing configuration: ${err.message}`);
  console.error('Copy .env.example to .env and set API_ID, API_HASH (and BOT_TOKEN for bot mode).');
  process.exit(1);
}

const bot = new BotRouter({ replyErrors: true });
registerHelpCommand(bot, { title: 'Full API tour' });

async function guard(ctx, fn) {
  try {
    return await fn();
  } catch (err) {
    await ctx.reply(`Not available here: ${shortError(err)}`);
    return undefined;
  }
}

bot.command('folders', { description: 'List your dialog folders (userbot)' }, async (ctx) => {
  const folders = await guard(ctx, () => ctx.client.getFolders());
  if (!folders) return;
  const list = folders.filters ?? folders ?? [];
  const lines = (Array.isArray(list) ? list : []).map((f, i) => `${i + 1}. ${f.title ?? f.emoji ?? '(untitled)'}`);
  await ctx.reply(lines.length ? lines.join('\n') : 'No folders.');
});

bot.command('draft', { description: 'Save a draft in this chat' }, async (ctx) => {
  const text = ctx.argString || 'draft from z-js';
  await guard(ctx, () => ctx.client.saveDraft(ctx.chatId, { text }));
  await ctx.reply('Draft saved (open the chat to see it).');
});

bot.command('reactors', { description: 'Who reacted to your message' }, async (ctx) => {
  const users = await guard(ctx, () => ctx.client.collectReactionUsers(ctx.chatId, ctx.message.id, { limit: 20 }));
  if (!users) return;
  const names = users.map((r) => r.user?.username ?? r.user?.firstName ?? r.peer?.id ?? '?');
  await ctx.reply(names.length ? names.join(', ') : 'No reactions yet.');
});

bot.command('search', { description: 'Search messages in this chat: /search <text>' }, async (ctx) => {
  const q = ctx.argString.trim();
  if (!q) return ctx.reply('Usage: /search <text>');
  const hits = await guard(ctx, () => ctx.client.searchMessages(q, { chatId: ctx.chatId, limit: 10 }));
  if (!hits) return;
  const lines = hits.map((m) => `• [${m.id}] ${String(m.text ?? '').slice(0, 80)}`);
  await ctx.reply(lines.length ? lines.join('\n') : 'No hits.');
});

bot.command('stickers', { description: 'List your installed sticker sets' }, async (ctx) => {
  const sets = await guard(ctx, () => ctx.client.getInstalledStickers());
  if (!sets) return;
  const lines = sets.slice(0, 15).map((s) => `• ${s.title ?? s.shortName ?? '(set)'}`);
  await ctx.reply(lines.length ? lines.join('\n') : 'No sticker sets.');
});

bot.command('botinfo', { description: 'Bot info (bots only)' }, async (ctx) => {
  const info = await guard(ctx, () => ctx.client.getBotInfo());
  if (!info) return;
  await ctx.reply(`name=${info.name ?? '-'} about=${String(info.about ?? '').slice(0, 120)}`);
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: process.env.BOT_TOKEN ? './storage/bot.session' : './storage/user.session',
  name: 'tour2',
});

client.attach(bot);
const me = await client.start(
  process.env.BOT_TOKEN
    ? { botToken: process.env.BOT_TOKEN }
    : {
        phone: () => client.input('Phone: '),
        code: () => client.input('Login code: '),
        password: () => client.input('2FA password (empty if none): '),
      },
);
console.log(`Full API tour online as @${me.username ?? me.firstName}. Try /help`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
