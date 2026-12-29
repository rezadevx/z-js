/**
 * 06 — Multi-step conversation (wizard): /setup asks name → age → city.
 * Invalid ages re-ask the same step (c.stay()); typing `cancel` aborts.
 */
import {
  loadDotEnv, loadConfig, Client, BotRouter, ConversationManager, bold,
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

const conv = new ConversationManager({
  onTimeout: async (ctx) => ctx.reply('⏰ Setup timed out. Send /setup to start again.'),
});

const bot = new BotRouter();
bot.use(conv.middleware()); // must be registered first

bot.command('setup', async (ctx) => {
  await conv.start(ctx, [
    async (c, flow) => {
      await c.reply('What is your name? (or "cancel")');
      return flow.next();
    },
    async (c, flow) => {
      flow.data.name = c.text.trim();
      await c.reply(`Nice to meet you, ${flow.data.name}. Your age?`);
      return flow.next();
    },
    async (c, flow) => {
      const age = Number.parseInt(c.text.trim(), 10);
      if (!Number.isInteger(age) || age <= 0 || age > 150) {
        await c.reply('Please send a valid age (number).');
        return flow.stay();
      }
      flow.data.age = age;
      await c.reply('And your city?');
      return flow.next();
    },
    async (c, flow) => {
      flow.data.city = c.text.trim();
      return flow.done();
    },
  ], {
    timeoutMs: 2 * 60_000,
    onDone: async (c, data) => {
      await c.reply(
        `${bold('Profile saved')}\nName: ${data.name}\nAge: ${data.age}\nCity: ${data.city}`,
        { parseMode: 'html' },
      );
    },
    onCancel: async (c) => c.reply('Setup cancelled.'),
  });
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
  name: 'bot',
});

client.attach(bot);
const me = await client.start({ botToken: config.botToken });
console.log(`Conversation bot @${me.username} is running. Try /setup`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
