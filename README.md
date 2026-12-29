# z-js

Lightweight, modern, multi-client Telegram **userbot + bot** library for Node.js — written from scratch, powered by [mtcute](https://github.com/mtcute/mtcute).

## Why z-js?

- **Light import** — the package root (core utilities, routers, UI, storage) has zero runtime dependencies and does not load mtcute. The one heavy dependency is imported lazily inside `client.start()`, so startup stays instant.
- **Fast dispatch, no polling** — commands resolve through a single `Map` lookup (O(1)), callback patterns compile once at registration, and there are no timers, intervals, or background loops in the hot path. Cache expiry is lazy (checked on read).
- **Multi-client by design** — run a management bot plus many userbots in one process via `ClientManager`, each with its own session file; one failed account never blocks the others.
- **One router API for bots and userbots** — prefix commands, quoted arguments, hears patterns, inline keyboards/menus, inline queries, onion middleware, and owner/sudo guards.
- **Readable and tested** — small, focused modules with JSDoc types, ESM throughout, and a `node:test` suite that needs no network.

## Install

```bash
npm install z-js
```

Requires Node.js **20+**. TypeScript declarations are included (generated from JSDoc; see `npm run types`), and the full generated API reference lives in [`docs/API.md`](docs/API.md).

## Quick start — bot

```js
import { loadDotEnv, loadConfig, Client, BotRouter } from 'z-js'

loadDotEnv()
const config = loadConfig() // API_ID + API_HASH from my.telegram.org

const bot = new BotRouter()
bot.command('start', async (ctx) => {
  await ctx.reply('Hello from z-js', { parseMode: 'html' })
})

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/bot.session',
})

client.attach(bot)
await client.start({ botToken: process.env.BOT_TOKEN })
```

## Quick start — userbot

```js
import { loadDotEnv, loadConfig, Client, UserbotRouter } from 'z-js'

loadDotEnv()
const config = loadConfig()

const userbot = new UserbotRouter({ ownerId: config.ownerId, sudoers: config.sudoers })
userbot.command('ping', async (ctx) => ctx.reply('pong'))
userbot.command('restart', { ownerOnly: true }, async (ctx) => ctx.reply('restarting…'))

const client = new Client({
  apiId: config.apiId,
  apiHash: config.apiHash,
  session: './storage/user.session',
})

client.attach(userbot)
await client.start({
  phone: () => client.input('Phone: '),
  code: () => client.input('Login code: '),
  password: () => client.input('2FA password: '),
})
```

Unprivileged senders are ignored by `UserbotRouter` before parsing; your own outgoing messages always pass the filter, and `{ ownerOnly: true }` / `{ sudoOnly: true }` add an explicit guard on top.

## Core API highlights

| Module | Exports |
| --- | --- |
| `z-js` (root) | everything below |
| `core` | `loadDotEnv`, `loadConfig`, `parseCommand`, `splitArgs`, `createLogger`, `TtlCache`, `DedupeSet`, `RateLimiter`, `SerialQueue`, `Emitter`, guards (`onlyPrivileged`, `onlyPrivate`, `onlyGroup`, …), error types |
| `core` (advanced) | `retry`/`Backoff` (flood-wait aware), `Scheduler` (delay/every/at/**cron**), `parseCron`, `ConversationManager` (multi-step wizards), `loadPlugins`/`definePlugin`, `paginate`/`pageKeyboard`, `createI18n`, `withTimeout`/`debounce`/`throttle`, `parseDuration`/`parseBytes`/`parseUserRef`/`parseMessageLink`, `formatHelp`/`registerHelpCommand`/`syncBotCommands`, `installGracefulShutdown` |
| `bot` | `BotRouter` — commands, `onCallback`, `onInline`, hears, fallback, middleware; inline result builders (`inlineArticle`, `inlinePhoto`, …) |
| `userbot` | `UserbotRouter` — privileged filter, `ownerOnly`/`sudoOnly` sugar, command aliases; starter kit: `registerCoreCommands` (.ping/.alive/.id/.sysinfo), `AfkManager` (persisted AFK mode) |
| `telegram` | `Client` (lazy mtcute; **full high-level API parity** — every public mtcute method is wrapped with z-js ergonomics: text/media/albums/quick sends, message-relative sends (answer/comment/reply/quote), copy, polls/todos, reactions, scheduled, drafts, dialogs/history/search, peers/users/chats, chat creation & moderation, contacts, forums, communities, folders, invite links + join requests, bots/games/widgets, stickers, stories, star gifts, boosts/business, profile/password, takeout, session export/import, typing), `ClientManager` (multi-client, `startAll`/`stopAll`/`broadcast`), `broadcast`/`BroadcastJob`, login helpers (`loginInteractive`, `loginWithQr`, `loginBot`, `loginWithSession`), `typingMiddleware`, `FakeClient` (offline test double). Only mtcute-internal helpers (`withParams`, `startTest`, `_normalize*`) are intentionally not re-exposed. |
| `ui` | HTML format helpers (`bold`, `escapeHtml`, `smallCaps`, `progressBar`, `humanBytes`, `chunkText`, …), `Keyboard`, `ReplyKeyboard`, `Menu` (declarative in-place menus), `PagedMenu` (paginated lists) |
| `core` (middleware) | `traceMiddleware`, `recoverMiddleware`, `timingMiddleware` |
| `storage` | `JsonStore` — debounced, atomic JSON key/value file store; `UserStore` — per-user data on top of it |

Handlers receive a normalised `ctx` (`ctx.args`, `ctx.chatId`, `ctx.senderId`, `ctx.isOutgoing`) with `ctx.reply()`, `ctx.edit()`, `ctx.answer()`, and `ctx.answerInline()` — no raw mtcute shapes in handler code. Throwing handlers are contained and reported to the router's `onError` hook; they never break later updates.

```js
import { Keyboard } from 'z-js'

const menu = new Keyboard()
  .button('About', 'menu:about')
  .url('mtcute', 'https://mtcute.dev')
  .newRow()
  .button('Settings', 'menu:settings')

await ctx.reply('Pick one', { keyboard: menu })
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

See [`.env.example`](.env.example).

## Layout

```
src/
  core/       config · logger · errors · cache/queue · command parser
              events · context · guards · shared router
  telegram/   Client (lazy mtcute) · ClientManager (multi-client)
  bot/        BotRouter — commands, callbacks, inline queries
  userbot/    UserbotRouter — owner/sudo privilege model
  ui/         HTML formatting · inline keyboards
  storage/    JsonStore (debounced, atomic writes)
examples/     01 bot · 02 userbot · 03 multi-client · 04 menu · 05 OTP login
              06 conversation · 07 broadcast+scheduler · 08 plugins · 09 offline testing
              10 userbot kit · 11 cron + help + graceful shutdown · 12 full API tour
              13 full API tour 2 (folders, drafts, reactions, search, stickers)
test/         node:test suites (no network)
```

## Development

```bash
npm test    # unit tests (node --test, no network; includes runtime API-parity check vs mtcute)
npm run check   # syntax-check every .js file
npm run docs    # regenerate docs/API.md from JSDoc
npm run types   # regenerate TypeScript declarations in dist/
```

See [CHANGELOG.md](CHANGELOG.md) for release history.

## License

MIT © rezadevx
