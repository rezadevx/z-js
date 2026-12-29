/**
 * 03 — Multi-client: one management bot + one userbot in a single process.
 * Each client gets its own SQLite session file under ./storage/.
 */
import {
  loadDotEnv, loadConfig, ClientManager, BotRouter, UserbotRouter,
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

const botRouter = new BotRouter();
botRouter.command('start', async (ctx) => {
  await ctx.reply('Management bot online. Userbot commands live in the user account.');
});

const userRouter = new UserbotRouter({
  ownerId: config.ownerId || undefined,
  sudoers: config.sudoers,
});
userRouter.command('ping', async (ctx) => ctx.reply('pong from userbot'));

const manager = new ClientManager();
const bot = manager.add('bot', {
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
});
const user = manager.add('user', {
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/user.session',
});
bot.attach(botRouter);
user.attach(userRouter);

const { started, failed } = await manager.startAll((name, client) => {
  if (name === 'bot') return { botToken: config.botToken };
  return {
    phone: () => client.input('Userbot phone: '),
    code: () => client.input('Userbot login code: '),
    password: () => client.input('Userbot 2FA password (empty if none): '),
  };
});
console.log(`Started: ${started.join(', ') || '(none)'}`);
for (const f of failed) console.error(`Failed to start "${f.name}":`, f.error);

process.once('SIGINT', async () => {
  await manager.stopAll();
  process.exit(0);
});
