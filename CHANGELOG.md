# Changelog

All notable changes to z-js are documented here. This project follows
[Semantic Versioning](https://semver.org).

## [0.10.0] - 2026-12-30

- Full public mtcute surface: 20+ previously missing methods are now
  wrapped as thin delegations (`connect`, `disconnect`, `call`,
  `resolvePeer`, `prepare`, `iterDialogs`, `downloadAsBuffer`,
  `downloadAsNodeStream`, `editMessage`, `deleteMessagesById`,
  `forwardMessagesById`, `getChatMembers`, `answerCallbackQuery`,
  `answerInlineQuery`, `getMyCommands`, `setMyCommands`,
  `computeSrpParams`, `computeNewPasswordHash`, `changePrimaryDc`,
  `getPrimaryDcId`, `getPoolSize`, `getApiCredentials`).
- Internal mtcute helpers (`notify*`, `startUpdatesLoop`, `handleClientUpdate`,
  `inflate`, `recreateDc`, …) remain intentionally unexposed.
- Restored the missing `src/storage` module (`JsonStore`, `UserStore`);
  its `.gitignore` rule was matching `src/storage/` and is now root-anchored.
- New runtime tests for the delegation layer (179 tests total).

## [0.9.0] - 2026-12-29

- TypeScript declaration files (`dist/*.d.ts`, generated from JSDoc via
  `tsc`; wired through `types` exports + `prepack`) — strict-mode
  consumer check passes.
- Runtime API-parity test against the real `@mtcute/node` client:
  every delegated method name is existence-verified (200+ delegations).
- Generated API reference (`docs/API.md`) via `npm run docs`.
- Added `./telegram` subpath export.
- `ctx` is now typed for TS handler authors (JSDoc overloads on
  `command`/`hears`/`onCallback`/`onInline`).

## [0.8.0] - 2026-12-29

- Full mtcute API parity: the remaining ~250 high-level methods
  wrapped (auth/password primitives, bots/games/widgets, communities,
  folders, ephemeral messages, message-relative sends, polls/todos,
  reactions, scheduled messages, translate, streaming drafts, star
  gifts, boosts/business, stickers, stories, profile/settings,
  takeout, collectibles). Only mtcute-internal helpers
  (`withParams`, `startTest`, `_normalize*`) are not re-exposed.

## [0.7.0] - 2026-12-29

- Near-complete client surface: peers/dialogs/history, chat creation
  and moderation, contacts, forums, invite links, media shortcuts.
- `traceMiddleware` / `recoverMiddleware` / `timingMiddleware`.
- `UserStore` — per-user persisted key/value data over `JsonStore`.

## [0.6.0] - 2026-12-29

- 5-field cron parser (`parseCron`) + `Scheduler.cron`.
- Command descriptions, `formatHelp`, `registerHelpCommand`,
  `syncBotCommands` (BotFather menu sync).
- `installGracefulShutdown` / `shutdownAll`.
- Quick sends: sticker/location/venue/contact/dice/poll, `editMedia`,
  invite links, chat members collector, `parseMessageLink`.

## [0.5.0] - 2026-12-29

- Userbot starter kit: `registerCoreCommands` (.ping/.alive/.id/.sysinfo),
  `AfkManager` with persistence.
- `PagedMenu` for paginated in-place lists.
- Login helpers (`loginInteractive`, `loginWithQr`, `loginBot`,
  `loginWithSession`), `typingMiddleware`, logger `fileSink`.
- Command aliases, router dispatch stats, `autoAnswerCallback`,
  `ctx.pin()`.

## [0.4.0] - 2026-12-29

- Timing utilities (`withTimeout`, `debounce`, `throttle`).
- Parsing helpers (`parseDuration`, `parseBytes`, `parseUserRef`).
- Inline result builders, `ReplyKeyboard`, `ctx.queryText`.
- `FakeClient` offline test double.
- Client: markdown parse mode, media groups, downloads, `setCommands`;
  fixed inline-keyboard conversion to use `BotKeyboardBuilder`.

## [0.3.0] - 2026-12-29

- `ConversationManager` multi-step wizards, plugin loader
  (`loadPlugins`), `Menu` helper, `retry`/`Backoff`, `Scheduler`,
  pagination helpers, tiny i18n.
- `broadcast` / `BroadcastJob` with flood-wait handling.
- Router fix: intercepting middleware now sees unmatched messages.

## [0.2.0] - 2026-12-29

- Complete library core: lazy-mtcute `Client`, multi-client manager,
  bot/userbot routers with middleware and guards, HTML UI helpers +
  inline keyboards, atomic `JsonStore`, runnable examples, test suite.

## [0.1.0] - 2026-12-29

- Initial scaffold: config loader, logger, errors, TTL cache utilities.
