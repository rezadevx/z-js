/**
 * 10 — Userbot starter kit: core commands (.ping/.alive/.id/.sysinfo),
 * AFK mode with persistence, and a paged plugin list.
 *
 * First run asks for phone/OTP interactively (see example 05), then the
 * session in ./storage/user.session is reused.
 */
import {
  loadDotEnv, loadConfig, Client, UserbotRouter,
  registerCoreCommands, AfkManager, JsonStore, PagedMenu, bold,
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
const store = new JsonStore('./storage/userbot-state.json', { debounceMs: 100 });
await store.load();

const afk = new AfkManager({ store, selfId: config.ownerId || undefined });

const userbot = new UserbotRouter({
  ownerId: config.ownerId || undefined,
  sudoers: config.sudoers,
});
userbot.use(afk.middleware());
registerCoreCommands(userbot, { version: '0.5.0', startedAt });
afk.registerCommands(userbot);

const paged = new PagedMenu({
  perPage: 5,
  prefix: 'plugins',
  header: (info) => `${bold('Registered commands')} — page ${info.page}/${info.pages}`,
});
paged.attach(userbot);
userbot.command('commands', async (ctx) => {
  await paged.show(ctx, userbot.commands(), 1);
});

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/user.session',
  name: 'user',
});

client.attach(userbot);
const me = await client.start({
  phone: () => client.input('Phone: '),
  code: () => client.input('Login code: '),
  password: () => client.input('2FA password (empty if none): '),
});
console.log(`Userbot online as @${me.username ?? me.firstName}. Try .ping, .alive, .afk lunch, .commands`);

process.once('SIGINT', async () => {
  await store.flush();
  await client.stop();
  process.exit(0);
});
