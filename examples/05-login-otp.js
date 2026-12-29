/**
 * 05 — Interactive OTP login for a user account.
 *
 * First run: phone → code (from Telegram/SMS) → optional 2FA password.
 * Later runs reuse ./storage/user.session and need no input at all.
 * Never log or commit the session file — it is a full credential.
 */
import {
  loadDotEnv, loadConfig, Client,
} from '../src/index.js';

loadDotEnv();

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`Missing configuration: ${err.message}`);
  console.error('Copy .env.example to .env and set API_ID and API_HASH.');
  process.exit(1);
}

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/user.session',
  name: 'user',
});

const me = await client.start({
  phone: async () => (await client.input('Phone number (international, e.g. +62812…): ')).trim(),
  code: async () => (await client.input('Login code from Telegram: ')).trim(),
  password: async () => (await client.input('2FA password (leave empty if you have none): ')).trim() || undefined,
  invalidCodeCallback: async (type) => {
    console.warn(`Invalid ${type} — a new code will be requested.`);
  },
});

console.log(`Logged in as ${me.firstName} (@${me.username ?? '-'}, id=${me.id})`);
console.log('Session saved. Re-running this example later will skip the prompts.');

await client.stop();
