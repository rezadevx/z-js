import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { BotRouter } from '../src/bot/router.js';
import { Menu } from '../src/ui/menu.js';
import { Keyboard } from '../src/ui/keyboards.js';
import { loadPlugins, normalizePlugin, definePlugin } from '../src/core/plugins.js';

function fakeClient() {
  const sent = [];
  const edits = [];
  return {
    sent,
    edits,
    async sendText(chatId, text, opts) { sent.push({ chatId, text, opts }); },
    async editText(target, text, opts) { edits.push({ target, text, opts }); },
    async answerCallbackQuery(query, params) { sent.push({ callback: query, params }); },
  };
}

function msg(text, { id = 1, chatId = 100, senderId = 7 } = {}, extra = {}) {
  return { id, text, outgoing: false, chat: { id: chatId }, sender: { id: senderId }, ...extra };
}

describe('Menu', () => {
  it('sends the first page and edits in place on callbacks, with back button', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const menu = new Menu({ state: { count: 0 } });
    menu
      .page('home', {
        text: () => `<b>Home</b> count=${menu.state.count}`,
        keyboard: () => new Keyboard().button('About', 'menu:about').button('+', 'menu:home'),
      })
      .page('about', { text: 'About page', back: 'home' });
    menu.attach(router);
    router.command('menu', async (ctx) => menu.show(ctx, 'home'));

    await router.handleMessage(client, msg('/menu'));
    assert.match(client.sent[0].text, /Home/);
    assert.deepEqual(client.sent[0].opts.keyboard[0][0], { text: 'About', data: 'menu:about' });

    const cb = { dataStr: 'menu:about', chat: { id: 100 }, messageId: 55, user: { id: 7 } };
    assert.equal(await router.handleCallback(client, cb), true);
    assert.equal(client.edits.length, 1);
    assert.equal(client.edits[0].text, 'About page');
    assert.deepEqual(client.edits[0].target, { chatId: 100, message: 55 });
    // Back row appended automatically.
    assert.deepEqual(client.edits[0].opts.keyboard.at(-1), [{ text: '⬅️ Back', data: 'menu:home' }]);
  });

  it('answers unknown pages and validates registration', async () => {
    const client = fakeClient();
    const router = new BotRouter();
    const menu = new Menu();
    menu.page('home', { text: 'hi' });
    assert.throws(() => menu.page('bad:id', { text: 'x' }), /invalid page id/);
    assert.throws(() => menu.page('x', {}), /text is required/);
    menu.attach(router);
    await router.handleCallback(client, { dataStr: 'menu:nope', user: { id: 7 } });
    const toast = client.sent.find((s) => s.callback);
    assert.equal(toast.params.text, 'Unknown page');
  });
});

describe('plugins', () => {
  let dir;
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zjs-plugins-'));
    await fs.writeFile(path.join(dir, 'alpha.js'), `
      export default (api) => { api.registered.push('alpha-fn'); };
    `);
    await fs.writeFile(path.join(dir, 'beta.js'), `
      export const name = 'beta';
      export function register(api) { api.registered.push('beta-obj'); }
    `);
    await fs.writeFile(path.join(dir, 'broken.js'), `export default 42;`);
  });
  after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('loads function and object plugins, collects failures', async () => {
    const api = { registered: [] };
    const result = await loadPlugins(dir, api);
    assert.deepEqual(api.registered, ['alpha-fn', 'beta-obj']);
    assert.equal(result.loaded.length, 2);
    assert.equal(result.failed.length, 1);
    assert.match(result.failed[0].file, /broken\.js$/);
  });

  it('throwOnError surfaces the first failure; normalize/define helpers work', async () => {
    await assert.rejects(loadPlugins(dir, { registered: [] }, { throwOnError: true }), /must export/);
    function myPlugin() {}
    assert.equal(normalizePlugin({ default: myPlugin }, 'fallback').name, 'myPlugin');
    assert.equal(normalizePlugin({ default: () => {} }, 'fallback').name, 'default');
    const plugin = definePlugin('p', () => {});
    assert.equal(normalizePlugin(plugin, 'x').name, 'p');
    assert.throws(() => definePlugin('p', null), /register must be a function/);
  });
});
