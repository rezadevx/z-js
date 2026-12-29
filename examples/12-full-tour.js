/**
 * 12 — Full API tour: peers, dialogs, reactions, typing, per-user data.
 * Many calls are user-only — failures reply with the short error reason
 * instead of crashing, so the same code runs as bot or userbot.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, UserStore, JsonStore,
  typingMiddleware, traceMiddleware, recoverMiddleware, shortError,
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

const backing = new JsonStore('./storage/tour-state.json', { debounceMs: 200 });
await backing.load();
const users = new UserStore({ store: backing });

const bot = new BotRouter({ replyErrors: true });
bot.use(traceMiddleware());
bot.use(recoverMiddleware({ reply: false }));

bot.command('start', { description: 'Show the tour menu' }, async (ctx) => {
  await ctx.reply(
    'Full-tour bot online.\n' +
    '/who @username — resolve a user\n' +
    '/dialogs — list recent dialogs (userbot)\n' +
    '/react ❤️ — react to your own message\n' +
    '/count — per-user counter (persisted)',
  );
});

bot.command('who', { description: 'Resolve a user by @username or id' }, async (ctx) => {
  const ref = ctx.argString.trim();
  if (!ref) return ctx.reply('Usage: /who @username');
  try {
    const user = await ctx.client.getUser(ref);
    const id = await ctx.client.resolvePeerId(ref);
    await ctx.reply(`@${user.username ?? '-'} — id=${user.id ?? id} name=${user.firstName ?? '-'}`);
  } catch (err) {
    await ctx.reply(`Could not resolve: ${shortError(err)}`);
  }
});

bot.command('dialogs', { description: 'List recent dialogs (userbot only)' }, async (ctx) => {
  try {
    const dialogs = await ctx.client.collectDialogs({ limit: 10 });
    const lines = dialogs.map((d, i) => {
      const peer = d.peer ?? d.chat ?? {};
      const title = peer.title ?? peer.firstName ?? peer.username ?? '?';
      return `${i + 1}. ${title} (${peer.id ?? '?'})`;
    });
    await ctx.reply(lines.length ? lines.join('\n') : 'No dialogs found.');
  } catch (err) {
    await ctx.reply(`Dialogs unavailable here: ${shortError(err)}`);
  }
});

bot.command('react', { description: 'React ❤️ to your message' }, async (ctx) => {
  const emoji = ctx.argString.trim() || '❤️';
  await ctx.client.sendReaction(ctx.chatId, ctx.message.id, emoji);
  await ctx.reply('Reaction sent ✅');
});

bot.command('count', {
  description: 'Per-user counter, persisted across restarts',
  middleware: [typingMiddleware()],
}, async (ctx) => {
  const n = users.incr(ctx.senderId ?? 'anon', 'count');
  await ctx.reply(`You ran /count ${n} time(s).`);
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: process.env.BOT_TOKEN ? './storage/bot.session' : './storage/user.session',
  name: 'tour',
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
console.log(`Full-tour client online as @${me.username ?? me.firstName}.`);

process.once('SIGINT', async () => {
  await users.flush();
  await client.stop();
  process.exit(0);
});
