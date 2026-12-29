/**
 * 11 — Cron scheduling, auto-generated /help, BotFather sync, and
 * graceful shutdown on Ctrl+C.
 *
 * Set CRON_EXPR (default: every 30 minutes) and DEFAULT_CHAT_ID to get
 * a heartbeat message; without DEFAULT_CHAT_ID the cron job only logs.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter,
  registerHelpCommand, syncBotCommands, Scheduler,
  installGracefulShutdown, bold,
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

const bot = new BotRouter();

bot.command('start', { description: 'Start the bot' }, async (ctx) => {
  await ctx.reply('Hi! Send /help to see what I can do.');
});

bot.command('echo', { description: 'Repeat your text', aliases: ['e'] }, async (ctx) => {
  await ctx.reply(ctx.argString || '(nothing to echo)');
});

registerHelpCommand(bot, { title: 'z-js demo bot' });

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Bot @${me.username} is running.`);

// Publish the / menu from router metadata (descriptions included).
try {
  const published = await syncBotCommands(client, bot);
  console.log(`Published ${published.length} commands to BotFather menu.`);
} catch (err) {
  console.error('Could not sync commands (bots only):', err?.message ?? err);
}

const scheduler = new Scheduler({
  onError: (err) => console.error('cron job failed:', err?.message ?? err),
});
const expr = process.env.CRON_EXPR || '*/30 * * * *';
scheduler.cron(expr, async () => {
  const stamp = new Date().toISOString();
  if (config.defaultChatId) {
    await client.send(config.defaultChatId, `${bold('cron heartbeat')} — ${stamp}`, { parseMode: 'html' });
  } else {
    console.log(`[cron ${expr}] heartbeat at ${stamp} (set DEFAULT_CHAT_ID to post it)`);
  }
}, { name: 'heartbeat' });
console.log(`Cron scheduled: "${expr}"`);

// Ctrl+C / SIGTERM: stop the scheduler, destroy the client, exit cleanly.
installGracefulShutdown([scheduler, client]);
console.log('Graceful shutdown armed (SIGINT/SIGTERM).');
