# z-js

Lightweight, modern, multi-client Telegram **userbot + bot** library for Node.js — written from scratch, powered by [mtcute](https://github.com/mtcute/mtcute) v3.

> 🚧 **Status: work in progress.** The core modules are being built in the open; the public API may change until `v0.1.0` is tagged.

## Why z-js?

- **Multi-client by design** — run many userbots and a management bot from one process, each with its own SQLite session.
- **Userbot + bot in one toolkit** — prefix command router, owner-only guards, callback/inline routing, hooks, and inline-mode button bridge.
- **Modern ESM, zero glue** — Node.js ≥ 20, native `fetch`, dependency-free core utilities (`.env` loader, logger, TTL cache, rate limiter, serial queue).
- **Small and readable** — the whole library fits in a few thousand lines, with JSDoc types for editor support.

## Install

```bash
npm install z-js
```

Requires Node.js **20+**.

## Quick start

```js
import { loadDotEnv, loadConfig, Client } from 'z-js'

loadDotEnv()
const config = loadConfig()

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/main.session',
})

await client.start({ botToken: process.env.BOT_TOKEN })
await client.send('me', '<b>Hello</b> from z-js 👋')
```

## Environment

| Variable | Description |
| --- | --- |
| `API_ID` | Telegram API ID from my.telegram.org |
| `API_HASH` | Telegram API hash |
| `BOT_TOKEN` | Bot token from @BotFather |
| `OWNER_ID` | Telegram user ID of the owner |
| `SUDOERS` | Optional, space/comma separated user IDs |
| `STORAGE_DIR` | Session/storage directory (default `./storage`) |
| `PREFIX` | Userbot command prefixes (default `.`) |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error`, `silent` |

## Layout

```
src/
  core/       config, logger, errors, cache/queue utilities
  telegram/   Client wrapper + auth helpers (in progress)
  bot/        Bot router, callbacks, inline queries (in progress)
  userbot/    Userbot router, hooks, guards (in progress)
  storage/    JSON / session stores (in progress)
  ui/         small-caps, escaping, quote helpers (in progress)
examples/     runnable examples
test/         unit tests (node:test, no network)
```

## License

MIT © rezadevx
