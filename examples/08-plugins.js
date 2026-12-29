/**
 * 08 — Plugins: drop `.js` files into a directory and `loadPlugins`
 * registers each one against your router. See examples/plugins/.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, loadPlugins,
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

const { loaded, failed } = await loadPlugins('./examples/plugins', { router: bot });
console.log(`Plugins loaded: ${loaded.join(', ') || '(none)'}`);
for (const f of failed) console.error(`Plugin failed (${f.file}):`, f.error?.message ?? f.error);

bot.command('start', async (ctx) => {
  await ctx.reply(`Commands: ${bot.commands().map((c) => '/' + c).join(' ')}`);
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Plugin bot @${me.username} is running.`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
