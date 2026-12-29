/**
 * 02 — Basic userbot: `.ping` / `.whoami`, owner-guarded `.restart` stub.
 * Copy `.env.example` to `.env` and fill in API_ID, API_HASH, OWNER_ID.
 * First run asks for phone/OTP/password interactively; the session is
 * stored in ./storage/user.session afterwards.
 */
import {
  loadDotEnv, loadConfig, Client, UserbotRouter, humanDuration,
} from '../src/index.js';

loadDotEnv();

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Missing configuration: ${err.message}`);
  console.error('Copy .env.example to .env and set API_ID, API_HASH and OWNER_ID.');
  process.exit(1);
}

const startedAt = Date.now();
const userbot = new UserbotRouter({
  ownerId: config.ownerId || undefined,
  sudoers: config.sudoers,
});

userbot.command('ping', async (ctx) => {
  await ctx.reply(`pong — uptime ${humanDuration(Date.now() - startedAt)}`);
});

userbot.command('whoami', async (ctx) => {
  const me = await ctx.client.getMe();
  await ctx.reply(`id=${me.id} username=@${me.username ?? '-'} name=${me.firstName ?? '-'}`);
});

userbot.command('restart', { ownerOnly: true }, async (ctx) => {
  // Placeholder: put your real restart logic here (e.g. graceful stop).
  await ctx.reply('restart requested (stub — wire your own shutdown)');
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/user.session',
  name: 'user',
});

client.attach(userbot);
const me = await client.start({
  phone: () => client.input('Phone (e.g. +62812…): '),
  code: () => client.input('Login code: '),
  password: () => client.input('2FA password (empty if none): '),
});
console.log(`Userbot logged in as @${me.username ?? me.firstName}. Prefix: ${config.prefix.join(' ')}`);

process.once('SIGINT', async () => {
  await client.stop();
  process.exit(0);
});
