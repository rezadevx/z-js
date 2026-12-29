import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Client } from '../src/telegram/client.js';

class FakeBuilder {
  constructor() { this.rows = []; }
  row(r) { this.rows.push(r); return this; }
  asInline() { return { type: 'inline', buttons: this.rows }; }
  asReply() { return { type: 'reply', buttons: this.rows }; }
}

function proxyClient(canned = {}) {
  const calls = [];
  const client = new Client({ apiId: 1, apiHash: 'h' });
  client._mtcute = {
    BotKeyboardBuilder: FakeBuilder,
    thtml: (s) => ({ html: s }),
    md: (s) => ({ md: s }),
  };
  client._raw = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return undefined;
      if (prop in canned) return canned[prop];
      return (...args) => { calls.push([prop, ...args]); return Promise.resolve(null); };
    },
  });
  return { client, calls };
}

describe('full-API delegation (auth/bots/games)', () => {
  it('forwards calls with built params', async () => {
    const { client, calls } = proxyClient();
    await client.getPasswordHint();
    await client.recoverPassword('code1');
    await client.sendCode('+62812');
    await client.signInBot('tok');
    await client.checkBotUsername('coolbot');
    await client.answerPreCheckoutQuery('q1', { errorMessage: 'x' });
    await client.getGameHighScores(100, 5, 42);
    await client.setGameScore(100, 5, 42, 250);
    await client.toggleEmojiStatusPermission(7, true);

    const byName = Object.fromEntries(calls.map((c) => [c[0], c.slice(1)]));
    assert.deepEqual(byName.getPasswordHint, []);
    assert.deepEqual(byName.recoverPassword, [{ recoveryCode: 'code1' }]);
    assert.deepEqual(byName.sendCode, [{ phone: '+62812' }]);
    assert.deepEqual(byName.signInBot, ['tok']);
    assert.deepEqual(byName.checkBotUsername, ['coolbot', undefined]);
    assert.deepEqual(byName.answerPreCheckoutQuery, ['q1', { errorMessage: 'x' }]);
    assert.deepEqual(byName.getGameHighScores, [{ chatId: 100, message: 5, userId: 42 }]);
    assert.deepEqual(byName.setGameScore, [{ chatId: 100, message: 5, userId: 42, score: 250 }]);
    assert.deepEqual(byName.toggleEmojiStatusPermission, [{ userId: 7, allow: true }]);
  });
});

describe('full-API delegation (chats/communities/folders)', () => {
  it('forwards calls with built params', async () => {
    const { client, calls } = proxyClient();
    await client.addChatMembers(-100, [1, 2]);
    await client.deleteUserHistory(-100, 42);
    await client.getChats([1, 2]);
    await client.saveDraft(-100, null);
    await client.setChatTtl(-100, 3600);
    await client.createFolder({ title: 'Work' });
    await client.getFolders();
    await client.getPeerDialogs([1, 2]);
    await client.createCommunity({ title: 'C', chatId: -100 });
    await client.hideJoinRequest(-100, 42, 'approve');
    await client.hideAllCommunityLinkRequests(-100, 'decline');
    await client.linkCommunityPeer(-100, -200);
    await client.joinChatlist('https://t.me/+abc');

    const byName = Object.fromEntries(calls.map((c) => [c[0], c.slice(1)]));
    assert.deepEqual(byName.addChatMembers, [-100, [1, 2], undefined]);
    assert.deepEqual(byName.deleteUserHistory, [{ chatId: -100, participantId: 42 }]);
    assert.deepEqual(byName.getChats, [[1, 2]]);
    assert.deepEqual(byName.saveDraft, [-100, null]);
    assert.deepEqual(byName.setChatTtl, [-100, 3600]);
    assert.deepEqual(byName.createFolder, [{ title: 'Work' }]);
    assert.deepEqual(byName.getFolders, []);
    assert.deepEqual(byName.getPeerDialogs, [[1, 2]]);
    assert.deepEqual(byName.createCommunity, [{ title: 'C', chatId: -100 }]);
    assert.deepEqual(byName.hideJoinRequest, [{ chatId: -100, user: 42, action: 'approve' }]);
    assert.deepEqual(byName.hideAllCommunityLinkRequests, [{ communityId: -100, action: 'decline' }]);
    assert.deepEqual(byName.linkCommunityPeer, [{ communityId: -100, peerId: -200 }]);
    assert.deepEqual(byName.joinChatlist, ['https://t.me/+abc', undefined]);
  });
});

describe('message-relative sends', () => {
  it('answer/comment/reply text honour parseMode + keyboard', async () => {
    const { client, calls } = proxyClient();
    const msg = { id: 5, chat: { id: 100 } };
    await client.answerText(msg, '<b>yes</b>', { parseMode: 'html' });
    assert.deepEqual(calls[0], ['answerText', msg, { html: '<b>yes</b>' }, {}]);
    await client.replyText(msg, 'plain');
    assert.deepEqual(calls[1], ['replyText', msg, 'plain', {}]);
    await client.quoteWithText(msg, 'quoted!');
    assert.deepEqual(calls[2], ['quoteWithText', msg, { text: 'quoted!' }]);
  });

  it('sendCopy/sendCopyGroup overloads build params', async () => {
    const { client, calls } = proxyClient();
    await client.sendCopy('me', -100, 7);
    assert.deepEqual(calls[0][1], { toChatId: 'me', fromChatId: -100, message: 7 });
    await client.sendCopyGroup('me', -100, [1, 2]);
    assert.deepEqual(calls[1][1], { toChatId: 'me', fromChatId: -100, messages: [1, 2] });
    await client.sendCopy({ toChatId: 'x', message: { id: 1 } });
    assert.deepEqual(calls[2][1], { toChatId: 'x', message: { id: 1 } });
  });

  it('poll/todo/reaction management builds InputMessageId params', async () => {
    const { client, calls } = proxyClient();
    await client.addPollAnswer(-100, 5, 'mine');
    assert.deepEqual(calls[0][1], { chatId: -100, message: 5, answer: 'mine' });
    await client.closePoll(-100, 5);
    assert.deepEqual(calls[1][1], { chatId: -100, message: 5 });
    await client.toggleTodoCompleted(-100, 6, [1], [2]);
    assert.deepEqual(calls[2][1], { chatId: -100, message: 6, completed: [1], incomplete: [2] });
    await client.sendPaidReaction(-100, 7, { anonymous: true });
    assert.deepEqual(calls[3][1], { chatId: -100, message: 7, anonymous: true });
    await client.unpinMessage(-100, 8);
    assert.deepEqual(calls[4][1], { chatId: -100, message: 8 });
    await client.declineSuggestedPost(-100, 9, 'no thanks');
    assert.deepEqual(calls[5][1], { chatId: -100, message: 9, comment: 'no thanks' });
  });

  it('collectReactionUsers follows pages', async () => {
    const pages = [
      Object.assign([{ id: 1 }, { id: 2 }], { next: 'off' }),
      Object.assign([{ id: 3 }], {}),
    ];
    const client = new Client({ apiId: 1, apiHash: 'h' });
    let i = 0;
    client._raw = { async getReactionUsers() { return pages[i++]; } };
    const users = await client.collectReactionUsers(-100, 5, { limit: 10 });
    assert.deepEqual(users.map((u) => u.id), [1, 2, 3]);
  });
});

describe('star gifts, boosts, stickers, stories, profile', () => {
  it('delegates with positional/params ergonomics', async () => {
    const { client, calls } = proxyClient();
    await client.getStarGiftValue('slug1');
    await client.getStarGiftDepositInfo('slug2', 42);
    await client.withdrawStarGiftToLinkedWallet('gift1', 'pw');
    await client.applyBoost(-100);
    await client.canApplyBoost();
    await client.createBusinessChatLink('hello there', { title: 'Chat' });
    await client.addStickerToSet('set1', { file: 'f' });
    await client.getCustomEmojis(['111']);
    await client.setChatStickerSet(-100, 'set1');
    await client.canSendStory(42);
    await client.sendStoryReaction(42, 7, '❤️');
    await client.readStories(42, 9);
    await client.togglePinnedStarGifts({ gifts: ['g1'], peer: 42 });
    await client.setMyDefaultRights({ target: 'group', rights: { sendMessages: true } });

    const byName = Object.fromEntries(calls.map((c) => [c[0], c.slice(1)]));
    assert.deepEqual(byName.getStarGiftValue, [{ slug: 'slug1' }]);
    assert.deepEqual(byName.getStarGiftDepositInfo, [{ slug: 'slug2', recipient: 42 }]);
    assert.deepEqual(byName.withdrawStarGiftToLinkedWallet, [{ gift: 'gift1', password: 'pw' }]);
    assert.deepEqual(byName.applyBoost, [-100]);
    assert.deepEqual(byName.canApplyBoost, []);
    assert.deepEqual(byName.createBusinessChatLink, [{ text: 'hello there', title: 'Chat' }]);
    assert.deepEqual(byName.addStickerToSet[0], 'set1');
    assert.deepEqual(byName.getCustomEmojis, [['111']]);
    assert.deepEqual(byName.setChatStickerSet, [-100, 'set1']);
    assert.deepEqual(byName.canSendStory, [42]);
    assert.deepEqual(byName.sendStoryReaction, [{ peerId: 42, storyId: 7, reaction: '❤️' }]);
    assert.deepEqual(byName.readStories, [42, 9]);
    assert.deepEqual(byName.togglePinnedStarGifts, [{ gifts: ['g1'], peer: 42 }]);
    assert.deepEqual(byName.setMyDefaultRights, [{ target: 'group', rights: { sendMessages: true } }]);
  });

  it('profile/presence/resolution passthroughs', async () => {
    const { client, calls } = proxyClient();
    await client.deleteProfilePhotos(['p1', 'p2']);
    await client.editCloseFriends([1, 2]);
    await client.getCommonChats(42);
    await client.getUsers([1, 2]);
    await client.resolveUser('@x', true);
    await client.resolvePhoneNumber('+62812');
    await client.setEmojiStatus(42, '12345');
    await client.setMyUsername('newname');
    await client.setOnline();
    await client.sendOnline(false);
    await client.updateProfile({ firstName: 'Z' });
    await client.initTakeoutSession({ contacts: true });
    await client.getCollectibleInfo('username', 'abc');

    const byName = Object.fromEntries(calls.map((c) => [c[0], c.slice(1)]));
    assert.deepEqual(byName.deleteProfilePhotos, [['p1', 'p2']]);
    assert.deepEqual(byName.editCloseFriends, [[1, 2]]);
    assert.deepEqual(byName.getCommonChats, [42]);
    assert.deepEqual(byName.getUsers, [[1, 2]]);
    assert.deepEqual(byName.resolveUser, ['@x', true]);
    assert.deepEqual(byName.resolvePhoneNumber, ['+62812', undefined]);
    assert.deepEqual(byName.setEmojiStatus, [{ peerId: 42, emoji: '12345' }]);
    assert.deepEqual(byName.setMyUsername, ['newname']);
    assert.deepEqual(byName.setOnline, [true]);
    assert.deepEqual(byName.sendOnline, [false]);
    assert.deepEqual(byName.updateProfile, [{ firstName: 'Z' }]);
    assert.deepEqual(byName.initTakeoutSession, [{ contacts: true }]);
    assert.deepEqual(byName.getCollectibleInfo, ['username', 'abc']);
  });

  it('sync delegates: isSelfPeer + iterators pass through', async () => {
    const client = new Client({ apiId: 1, apiHash: 'h' });
    client._raw = {
      isSelfPeer: () => true,
      async *iterChatMembers() { yield { id: 1 }; yield { id: 2 }; },
    };
    assert.equal(client.isSelfPeer({}), true);
    const seen = [];
    for await (const m of client.iterChatMembers(-100)) seen.push(m.id);
    assert.deepEqual(seen, [1, 2]);
  });

  it('sendRichMessage builds params from positional form', async () => {
    const { client, calls } = proxyClient();
    await client.sendRichMessage(-100, { blocks: [] });
    assert.deepEqual(calls[0], ['sendRichMessage', -100, { content: { blocks: [] } }]);
    await client.sendRichMessage(-100, { content: { blocks: [1] }, silent: true });
    assert.deepEqual(calls[1], ['sendRichMessage', -100, { content: { blocks: [1] }, silent: true }]);
  });

  it('forum extras + files extras delegate', async () => {
    const { client, calls } = proxyClient();
    await client.getForumTopicsById(-100, [1, 2]);
    await client.reorderPinnedForumTopics(-100, [3, 2, 1]);
    await client.deleteForumTopicHistory(-100, 55);
    await client.downloadChunk({ location: { id: 1 }, offset: 0 });
    await client.uploadMedia('mid');
    await client.translateText('hola', 'en');
    await client.searchHashtag('#news');
    await client.iterInviteLinks;

    const byName = Object.fromEntries(calls.map((c) => [c[0], c.slice(1)]));
    assert.deepEqual(byName.getForumTopicsById, [-100, [1, 2]]);
    assert.deepEqual(byName.reorderPinnedForumTopics, [{ chatId: -100, order: [3, 2, 1] }]);
    assert.deepEqual(byName.deleteForumTopicHistory, [-100, 55, undefined]);
    assert.deepEqual(byName.downloadChunk, [{ location: { id: 1 }, offset: 0 }]);
    assert.deepEqual(byName.uploadMedia, ['mid', undefined]);
    assert.deepEqual(byName.translateText, ['hola', 'en', undefined]);
    assert.deepEqual(byName.searchHashtag, ['#news', undefined]);
  });
});
