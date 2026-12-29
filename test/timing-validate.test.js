import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { withTimeout, debounce, throttle, TimeoutError } from '../src/core/timing.js';
import { sleep, ZError } from '../src/core/errors.js';
import { parseDuration, parseBytes, parseUserRef, isUsername } from '../src/core/validate.js';

describe('withTimeout', () => {
  it('resolves fast tasks and rejects slow ones with TimeoutError', async () => {
    assert.equal(await withTimeout(async () => 42, 1000), 42);
    assert.equal(await withTimeout(Promise.resolve('x'), 1000), 'x');
    await assert.rejects(withTimeout(sleep(200), 15), (err) => {
      assert.ok(err instanceof TimeoutError);
      assert.ok(err instanceof ZError);
      assert.equal(err.code, 'TIMEOUT');
      assert.equal(err.timeoutMs, 15);
      return true;
    });
    await assert.rejects(withTimeout(async () => 1, 0), TypeError);
  });
});

describe('debounce', () => {
  it('collapses bursts into one trailing call with the last args', async () => {
    const calls = [];
    const fn = debounce(async (v) => { calls.push(v); return v * 2; }, 15);
    const p1 = fn(1);
    const p2 = fn(2);
    const p3 = fn(3);
    assert.equal(await p3, 6);
    await Promise.all([p1, p2]);
    assert.deepEqual(calls, [3]);
    assert.equal(fn.pending, false);
  });

  it('flush() runs a pending call now; cancel() drops it', async () => {
    const calls = [];
    const fn = debounce((v) => { calls.push(v); return v; }, 50);
    fn('a');
    assert.equal(fn.pending, true);
    assert.equal(await fn.flush(), 'a');
    assert.deepEqual(calls, ['a']);
    fn('b');
    fn.cancel();
    await sleep(70);
    assert.deepEqual(calls, ['a']);
  });

  it('leading edge runs immediately once per burst', async () => {
    const calls = [];
    const fn = debounce((v) => { calls.push(v); }, 20, { leading: true });
    await fn('first');
    fn('second');
    assert.deepEqual(calls, ['first']);
    await sleep(45);
    assert.deepEqual(calls, ['first', 'second']);
  });
});

describe('throttle', () => {
  it('limits rate with leading + trailing calls', async () => {
    const calls = [];
    const fn = throttle((v) => { calls.push(v); return v; }, 25);
    await fn(1);
    await fn(2);
    await fn(3);
    assert.deepEqual(calls, [1]);
    await sleep(40);
    assert.deepEqual(calls, [1, 3]);
    fn.cancel();
  });
});

describe('parseDuration', () => {
  it('parses composite durations and bare numbers', () => {
    assert.equal(parseDuration(1500), 1500);
    assert.equal(parseDuration('250'), 250);
    assert.equal(parseDuration('500ms'), 500);
    assert.equal(parseDuration('90s'), 90_000);
    assert.equal(parseDuration('1h30m'), 5_400_000);
    assert.equal(parseDuration('2d12h'), 2 * 86_400_000 + 12 * 3_600_000);
    assert.equal(parseDuration('1.5s'), 1500);
    assert.equal(parseDuration('1w'), 604_800_000);
  });

  it('returns null for invalid input', () => {
    assert.equal(parseDuration(''), null);
    assert.equal(parseDuration('abc'), null);
    assert.equal(parseDuration('-5s'), null);
    assert.equal(parseDuration('10x'), null);
    assert.equal(parseDuration(-1), null);
    assert.equal(parseDuration(null), null);
  });
});

describe('parseBytes', () => {
  it('parses decimal and binary sizes', () => {
    assert.equal(parseBytes(2048), 2048);
    assert.equal(parseBytes('512'), 512);
    assert.equal(parseBytes('1kb'), 1000);
    assert.equal(parseBytes('1.5kb'), 1500);
    assert.equal(parseBytes('2MiB'), 2 * 1024 * 1024);
    assert.equal(parseBytes('1 GB'), 1_000_000_000);
  });

  it('returns null for junk', () => {
    assert.equal(parseBytes('lots'), null);
    assert.equal(parseBytes('1zb'), null);
    assert.equal(parseBytes(-4), null);
  });
});

describe('parseUserRef / isUsername', () => {
  it('parses ids, usernames and links', () => {
    assert.deepEqual(parseUserRef(12345), { kind: 'id', id: 12345 });
    assert.deepEqual(parseUserRef('-100123456'), { kind: 'id', id: -100123456 });
    assert.deepEqual(parseUserRef('@RezaDev'), { kind: 'username', username: 'rezadev' });
    assert.deepEqual(parseUserRef('rezadev'), { kind: 'username', username: 'rezadev' });
    assert.deepEqual(parseUserRef('https://t.me/somechan'), { kind: 'username', username: 'somechan' });
    assert.deepEqual(parseUserRef('t.me/c/123456/78'), { kind: 'id', id: -100123456 });
    assert.deepEqual(parseUserRef('tg://user?id=777'), { kind: 'id', id: 777 });
  });

  it('rejects invalid refs and validates usernames', () => {
    assert.equal(parseUserRef(''), null);
    assert.equal(parseUserRef('0'), null);
    assert.equal(parseUserRef('a-b'), null);
    assert.equal(parseUserRef('ab'), null);
    assert.equal(isUsername('abcde_1'), true);
    assert.equal(isUsername('@abcde_1'), true);
    assert.equal(isUsername('1abcde'), false);
    assert.equal(isUsername('a b c d e'), false);
  });
});
