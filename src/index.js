/**
 * z-js — lightweight, modern multi-client Telegram bot + userbot library.
 *
 * The package root is deliberately light: importing it pulls in only the
 * dependency-free core (config, logger, cache, routers, ui, storage).
 * `@mtcute/node` is loaded lazily by {@link Client#start}.
 */

export * from './core/index.js';
export * from './ui/index.js';
export * from './storage/index.js';
export * from './telegram/index.js';
export * from './bot/index.js';
export * from './userbot/index.js';
