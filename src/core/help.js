/**
 * Help text generation + BotFather command sync, driven by the command
 * descriptions registered on a router (`command(name, { description })`).
 */

import { bold, escapeHtml, chunkText } from '../ui/format.js';
import { HandlerError } from './errors.js';

/**
 * Render the command list as Telegram HTML.
 *
 * @param {object} router router with `commands()` and `commandInfo()`
 * @param {object} [options]
 * @param {string} [options.title='Commands']
 * @param {string} [options.prefix='/']
 * @param {boolean} [options.showAliases=false]
 * @returns {string} HTML text (escape already applied to dynamic parts)
 */
export function formatHelp(router, options = {}) {
  if (typeof router?.commands !== 'function') {
    throw new HandlerError('formatHelp: router needs commands()');
  }
  const title = options.title ?? 'Commands';
  const prefix = options.prefix ?? '/';
  const lines = [bold(escapeHtml(title))];
  for (const name of router.commands()) {
    const info = typeof router.commandInfo === 'function' ? router.commandInfo(name) : null;
    let line = `• <code>${escapeHtml(prefix + name)}</code>`;
    if (info?.description) line += ` — ${escapeHtml(info.description)}`;
    if (options.showAliases && info?.aliases?.length) {
      line += ` (${info.aliases.map((a) => escapeHtml(prefix + a)).join(', ')})`;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

/**
 * Register a `/help`-style command that replies with the rendered list
 * (chunked at Telegram's 4096-char limit).
 *
 * @param {object} router
 * @param {object} [options] formatHelp options, plus:
 * @param {string} [options.name='help']
 * @param {string} [options.description='Show available commands']
 * @returns {object} the router
 */
export function registerHelpCommand(router, options = {}) {
  if (typeof router?.command !== 'function') {
    throw new HandlerError('registerHelpCommand: router needs command()');
  }
  const { name = 'help', description = 'Show available commands', ...formatOpts } = options;
  router.command(name, { description }, async (ctx) => {
    const text = formatHelp(router, formatOpts);
    for (const chunk of chunkText(text, 4096)) {
      await ctx.reply(chunk, { parseMode: 'html' });
    }
  });
  return router;
}

/**
 * Push the router's commands (with descriptions) to Telegram's `/` menu
 * via `client.setCommands`. Aliases are not advertised.
 *
 * @param {object} client z-js Client (needs `setCommands`)
 * @param {object} router
 * @param {object} [options]
 * @param {string[]} [options.skip=[]] command names to exclude (e.g. 'help' duplicates)
 * @returns {Promise<Array<{ command: string, description: string }>>} what was sent
 */
export async function syncBotCommands(client, router, options = {}) {
  if (typeof client?.setCommands !== 'function') {
    throw new HandlerError('syncBotCommands: client needs setCommands()');
  }
  const skip = new Set(options.skip ?? []);
  const list = [];
  for (const name of router.commands()) {
    if (skip.has(name)) continue;
    const info = typeof router.commandInfo === 'function' ? router.commandInfo(name) : null;
    list.push({ command: name, description: info?.description || name });
  }
  await client.setCommands(list);
  return list;
}
