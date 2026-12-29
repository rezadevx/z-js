import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Client } from '../src/telegram/client.js';

function clientWith(raw) {
  const client = new Client({ apiId: 1, apiHash: 'h' });
  client._raw = raw;
  client._mtcute = { thtml: (s) => s, md: (s) => s };
  return client;
}

function recorder(handlers = {}) {
  const calls = [];
  const raw = { calls };
  for (const [name, fn] of Object.entries(handlers)) {
    raw[name] = async (...args) => { calls.push([name, ...args]); return fn(...args); };
  }
  return raw;
}

const long = (n) => ({ toNumber: () => n });

describe('peers & resolution', () => {
  it('delegates getFullChat/getUser/getFullUser/getPeer/getMyUsername', async () => {
    const raw = recorder({
      getFullChat: (id) => ({ full: id }),
      getUser: (id) => ({ user: id }),
      getFullUser: (id) => ({ fullUser: id }),
      getPeer: (p) => ({ peer: p }),
      getMyUsername: () => 'rezabots',
    });
    const client = clientWith(raw);
    assert.deepEqual(await client.getFullChat(1), { full: 1 });
    assert.deepEqual(await client.getUser('@x'), { user: '@x' });
    assert.deepEqual(await client.getFullUser(2), { fullUser: 2 });
    assert.deepEqual(await client.getPeer(3), { peer: 3 });
    assert.equal(await client.getMyUsername(), 'rezabots');
  });

  it('resolvePeerId extracts marked ids from TL peer shapes', async () => {
    const cases = new Map([
      ['u', { userId: long(777) }],
      ['c', { channelId: long(555) }],
      ['g', { chatId: 42 }],
      ['n', 1234],
    ]);
    const raw = recorder({ resolvePeer: (id) => cases.get(id) });
    const client = clientWith(raw);
    assert.equal(await client.resolvePeerId('u'), 777);
    assert.equal(await client.resolvePeerId('c'), -100555);
    assert.equal(await client.resolvePeerId('g'), 42);
    assert.equal(await client.resolvePeerId('n'), 1234);
  });
});

describe('dialogs & history', () => {
  it('collectDialogs stops at the limit (async iterator)', async () => {
    async function* gen() { yield { id: 1 }; yield { id: 2 }; yield { id: 3 }; yield { id: 4 }; }
    const client = clientWith({ iterDialogs: () => gen() });
    const dialogs = await client.collectDialogs({ limit: 2 });
    assert.deepEqual(dialogs.map((d) => d.id), [1, 2]);
  });

  it('findDialogs/mark/unread/archive/open/close delegate', async () => {
    const raw = recorder({
      findDialogs: () => [], markChatUnread: () => {}, archiveChats: () => {},
      unarchiveChats: () => {}, openChat: () => {}, closeChat: () => {},
    });
    const client = clientWith(raw);
    await client.findDialogs([1, '@x']);
    await client.markChatUnread(5);
    await client.archiveChats([1, 2]);
    await client.unarchiveChats(3);
    await client.openChat(4);
    await client.closeChat(4);
    assert.deepEqual(raw.calls.map((c) => c[0]), [
      'findDialogs', 'markChatUnread', 'archiveChats', 'unarchiveChats', 'openChat', 'closeChat',
    ]);
    assert.deepEqual(raw.calls[0][1], [1, '@x']);
  });

  it('getMessages/getMessageByLink/deleteHistory/readHistory delegate', async () => {
    const raw = recorder({
      getMessages: () => [], getMessageByLink: () => null,
      deleteHistory: () => {}, readHistory: () => {},
    });
    const client = clientWith(raw);
    await client.getMessages(-100, [1, 2]);
    await client.getMessageByLink('t.me/x/1');
    await client.deleteHistory(-100, { mode: 'clear' });
    await client.readHistory(-100, { maxId: 5 });
    assert.deepEqual(raw.calls[0], ['getMessages', -100, [1, 2], false]);
    assert.deepEqual(raw.calls[2], ['deleteHistory', -100, { mode: 'clear' }]);
  });

  it('iterHistory passes the raw iterator through', async () => {
    async function* gen() { yield 1; yield 2; }
    const client = clientWith({ iterHistory: () => gen() });
    const seen = [];
    for await (const m of client.iterHistory('me')) seen.push(m);
    assert.deepEqual(seen, [1, 2]);
  });
});

describe('chat management', () => {
  it('create/join/leave/title/photo/username/delete delegate with built params', async () => {
    const raw = recorder({
      createGroup: (p) => p, createSupergroup: (p) => p, createChannel: (p) => p,
      joinChat: () => ({}), leaveChat: () => {}, setChatTitle: () => {}, setChatDescription: () => {},
      setChatPhoto: (p) => p, deleteChatPhoto: () => {}, setChatUsername: () => {},
      deleteGroup: () => {}, deleteSupergroup: () => {}, deleteChannel: () => {},
    });
    const client = clientWith(raw);
    await client.createGroup('Team', [1, 2], { ttlPeriod: 60 });
    assert.deepEqual(raw.calls[0][1], { title: 'Team', users: [1, 2], ttlPeriod: 60 });
    await client.createSupergroup('Big', { forum: true });
    assert.deepEqual(raw.calls[1][1], { title: 'Big', description: undefined, forum: true, ttlPeriod: undefined });
    await client.createChannel('News', { description: 'd' });
    assert.deepEqual(raw.calls[2][1], { title: 'News', description: 'd' });
    await client.joinChat('@public');
    await client.leaveChat(-100, { clear: true });
    await client.setChatTitle(-100, 'New');
    await client.setChatDescription(-100, null);
    await client.setChatPhoto(-100, { photo: 'file1' });
    assert.deepEqual(raw.calls.at(-1)[1], { chatId: -100, type: 'photo', photo: 'file1' });
    await client.deleteChatPhoto(-100);
    await client.setChatUsername(-100, 'newname');
    await client.deleteGroup(1);
    await client.deleteSupergroup(2);
    await client.deleteChannel(3);
    assert.equal(raw.calls.length, 13);
  });

  it('moderation methods build params objects', async () => {
    const raw = recorder({
      banChatMember: () => {}, unbanChatMember: () => {}, kickChatMember: () => {},
      restrictChatMember: () => {}, editAdminRights: () => {}, getChatMember: () => null,
      setSlowMode: () => {},
    });
    const client = clientWith(raw);
    await client.banChatMember(-100, 42, { revokeMessages: true });
    assert.deepEqual(raw.calls[0][1], { chatId: -100, participantId: 42, revokeMessages: true });
    await client.unbanChatMember(-100, 42);
    assert.deepEqual(raw.calls[1][1], { chatId: -100, participantId: 42 });
    await client.kickChatMember(-100, 42);
    assert.deepEqual(raw.calls[2][1], { chatId: -100, userId: 42 });
    await client.restrictChatMember(-100, 42, { restrictions: { sendMessages: false } });
    assert.deepEqual(raw.calls[3][1], { chatId: -100, userId: 42, restrictions: { sendMessages: false } });
    await client.editAdminRights(-100, 42, { editAdmins: true });
    assert.deepEqual(raw.calls[4][1], { chatId: -100, userId: 42, rights: { editAdmins: true } });
    await client.getChatMember(-100, 42);
    assert.deepEqual(raw.calls[5][1], { chatId: -100, userId: 42 });
    await client.setSlowMode(-100, 30);
    assert.deepEqual(raw.calls[6], ['setSlowMode', -100, 30]);
  });
});

describe('contacts & bots', () => {
  it('contact methods delegate (addContact both forms)', async () => {
    const raw = recorder({
      getContacts: () => [], addContact: (p) => p, deleteContacts: () => [],
      importContacts: () => ({}), blockUser: () => {}, unblockUser: () => {},
    });
    const client = clientWith(raw);
    await client.getContacts();
    await client.addContact(42, 'Reza');
    assert.deepEqual(raw.calls[1][1], { userId: 42, firstName: 'Reza', lastName: undefined });
    await client.addContact({ userId: 7, firstName: 'A' });
    assert.deepEqual(raw.calls[2][1], { userId: 7, firstName: 'A' });
    await client.deleteContacts([42]);
    await client.importContacts([{ phoneNumber: '+1', firstName: 'X' }]);
    await client.blockUser(9);
    await client.unblockUser(9);
    assert.equal(raw.calls.length, 7);
  });

  it('bot info + myCommands mapping + deleteMyCommands', async () => {
    const raw = recorder({
      getBotInfo: () => ({ name: 'B' }),
      setBotInfo: () => {},
      getMyCommands: () => [{ command: 'start', description: 'go' }, { command: 'x' }],
      deleteMyCommands: () => {},
    });
    const client = clientWith(raw);
    assert.deepEqual(await client.getBotInfo(), { name: 'B' });
    await client.setBotInfo({ name: 'New' });
    assert.deepEqual(await client.myCommands(), [
      { command: 'start', description: 'go' },
      { command: 'x', description: '' },
    ]);
    await client.deleteMyCommands({ langCode: 'en' });
    assert.deepEqual(raw.calls.at(-1), ['deleteMyCommands', { langCode: 'en' }]);
  });
});

describe('forums & invite links', () => {
  it('collectForumTopics follows opaque offsets', async () => {
    const raw = recorder({
      getForumTopics: (chatId, params) => (params.offset
        ? Object.assign([{ id: 3 }], { total: 3 })
        : Object.assign([{ id: 1 }, { id: 2 }], { total: 3, next: { id: 2 } })),
    });
    const client = clientWith(raw);
    const topics = await client.collectForumTopics(-100, { limit: 10 });
    assert.deepEqual(topics.map((t) => t.id), [1, 2, 3]);
  });

  it('topic create/edit/toggles build params', async () => {
    const raw = recorder({
      createForumTopic: (p) => p, editForumTopic: (p) => p,
      toggleForumTopicPinned: (p) => p, toggleForumTopicClosed: (p) => p,
    });
    const client = clientWith(raw);
    await client.createForumTopic(-100, 'General', { icon: 0xFF0000 });
    assert.deepEqual(raw.calls[0][1], { chatId: -100, title: 'General', icon: 0xFF0000 });
    await client.editForumTopic(-100, 55, { title: 'New' });
    assert.deepEqual(raw.calls[1][1], { chatId: -100, topicId: 55, title: 'New' });
    await client.toggleForumTopicPinned(-100, 55);
    assert.deepEqual(raw.calls[2][1], { chatId: -100, topicId: 55, pinned: true });
    await client.toggleForumTopicClosed(-100, 55, false);
    assert.deepEqual(raw.calls[3][1], { chatId: -100, topicId: 55, closed: false });
  });

  it('invite link CRUD + collectors delegate', async () => {
    const raw = recorder({
      getInviteLinks: (chatId, params) => (params.offset
        ? Object.assign([{ link: 'b' }], { total: 2 })
        : Object.assign([{ link: 'a' }], { total: 2, next: 'off' })),
      editInviteLink: (p) => p,
      revokeInviteLink: () => ({}),
      exportInviteLink: () => ({ link: 'exp' }),
      getPrimaryInviteLink: () => ({ link: 'prim' }),
    });
    const client = clientWith(raw);
    const links = await client.collectInviteLinks(-100, { limit: 10 });
    assert.deepEqual(links.map((l) => l.link), ['a', 'b']);
    await client.editInviteLink(-100, 'a', { usageLimit: 9 });
    assert.deepEqual(raw.calls.at(-1)[1], { chatId: -100, link: 'a', usageLimit: 9 });
    await client.revokeInviteLink(-100, 'a');
    assert.equal((await client.exportInviteLink(-100)).link, 'exp');
    assert.equal((await client.getPrimaryInviteLink(-100)).link, 'prim');
  });
});

describe('reactions, vote, search, misc', () => {
  it('sendReaction/sendVote build InputMessageId params', async () => {
    const raw = recorder({ sendReaction: () => {}, sendVote: () => ({}) });
    const client = clientWith(raw);
    await client.sendReaction(-100, 77, '❤️', { big: true });
    assert.deepEqual(raw.calls[0][1], { chatId: -100, message: 77, emoji: '❤️', big: true });
    await client.sendVote(-100, 78, [0, 2]);
    assert.deepEqual(raw.calls[1][1], { chatId: -100, message: 78, options: [0, 2] });
  });

  it('searchMessages/searchGlobal build params objects', async () => {
    const raw = recorder({ searchMessages: () => [], searchGlobal: () => [] });
    const client = clientWith(raw);
    await client.searchMessages('hello', { chatId: -100, limit: 5 });
    assert.deepEqual(raw.calls[0][1], { query: 'hello', chatId: -100, limit: 5 });
    await client.searchGlobal('cats');
    assert.deepEqual(raw.calls[1][1], { query: 'cats' });
  });

  it('logOut/uploadFile/downloadBuffer/getWebPagePreview delegate', async () => {
    const raw = recorder({
      logOut: () => ({ ok: true }),
      uploadFile: (p) => p,
      downloadAsBuffer: () => new Uint8Array([1, 2]),
      getWebPagePreview: () => null,
    });
    const client = clientWith(raw);
    await client.logOut();
    await client.uploadFile('/tmp/a.png', { fileName: 'a.png' });
    assert.deepEqual(raw.calls[1][1], { file: '/tmp/a.png', fileName: 'a.png' });
    assert.deepEqual(await client.downloadBuffer({ file: 'x' }), new Uint8Array([1, 2]));
    assert.equal(await client.getWebPagePreview('https://example.com'), null);
  });

  it('media shortcuts wrap {file} objects and pass strings through', async () => {
    const raw = recorder({ sendMedia: (chatId, media) => media });
    const client = clientWith(raw);
    assert.deepEqual(await client.sendVideo('me', { file: 'v1' }), { type: 'video', file: 'v1' });
    assert.equal(await client.sendDocument('me', 'doc-id'), 'doc-id');
    assert.deepEqual(await client.sendAudio('me', { file: 'a' }), { type: 'audio', file: 'a' });
    assert.deepEqual(await client.sendVoice('me', { file: 'v' }), { type: 'voice', file: 'v' });
    assert.deepEqual(await client.sendAnimation('me', { file: 'g' }), { type: 'animation', file: 'g' });
  });
});
