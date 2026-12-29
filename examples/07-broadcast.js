/**
 * 07 — Broadcast + scheduler: /announce <text> fans out to every known
 * chat (paced, flood-wait aware); a scheduler posts an hourly heartbeat
 * to DEFAULT_CHAT_ID when configured.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, JsonStore, broadcast, Scheduler,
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

const store = new JsonStore('./storage/chats.json');
await store.load();

const bot = new BotRouter();

bot.command('start', async (ctx) => {
  if (ctx.senderId !== undefined) store.set(String(ctx.senderId), ctx.senderId);
  await ctx.reply('Registered. Send /announce <text> to broadcast.');
});

bot.command('announce', async (ctx) => {
  const text = ctx.argString;
  if (!text) return ctx.reply('Usage: /announce Hello everyone!');
  const targets = Object.values(store.all());
  if (!targets.length) return ctx.reply('No registered chats yet.');
  await ctx.reply(`Broadcasting to ${targets.length} chat(s)…`);
  const stats = await broadcast(ctx.client, targets, text, { delayMs: 300 });
  await ctx.reply(
    `Done. sent=${stats.sent} failed=${stats.failed} skipped=${stats.skipped}`,
  );
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Broadcast bot @${me.username} is running.`);

const scheduler = new Scheduler({
  onError: (err) => console.error('scheduled job failed:', err?.message ?? err),
});
if (config.defaultChatId) {
  scheduler.every(60 * 60_000, async () => {
    await client.send(config.defaultChatId, `z-js heartbeat — ${new Date().toISOString()}`);
  }, { name: 'heartbeat' });
  console.log('Hourly heartbeat scheduled.');
}

process.once('SIGINT', async () => {
  scheduler.stopAll();
  await store.flush();
  await client.stop();
  process.exit(0);
});
