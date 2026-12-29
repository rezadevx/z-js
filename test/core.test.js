import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  TtlCache, DedupeSet, SerialQueue, RateLimiter, eachSeries,
} from '../src/core/cache.js';
import { parseEnv, loadConfig, assertConfig, configUtils } from '../src/core/config.js';
import { ConfigError, describeError, shortError, floodWaitSeconds, sleep } from '../src/core/errors.js';
import { createLogger, resolveLevel } from '../src/core/logger.js';
import { Emitter } from '../src/core/events.js';

describe('TtlCache', () => {
  it('expires entries lazily by TTL', async () => {
    const cache = new TtlCache({ defaultTtlMs: 15 });
    cache.set('a', 1);
    assert.equal(cache.get('a'), 1);
    await sleep(25);
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.size, 0);
  });

  it('evicts the oldest entry beyond max', () => {
    const cache = new TtlCache({ max: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('c'), 3);
  });

  it('getOrSet shares one factory call for concurrent misses', async () => {
    const cache = new TtlCache();
    let calls = 0;
    const factory = async () => {
      calls++;
      await sleep(10);
      return 42;
    };
    const [a, b] = await Promise.all([cache.getOrSet('k', factory), cache.getOrSet('k', factory)]);
    assert.equal(a, 42);
    assert.equal(b, 42);
    assert.equal(calls, 1);
  });

  it('prune removes only expired entries', async () => {
    const cache = new TtlCache();
    cache.set('x', 1, 10);
    cache.set('y', 2, -1);
    await sleep(20);
    assert.equal(cache.prune(), 1);
    assert.equal(cache.get('y'), 2);
  });
});

describe('DedupeSet / RateLimiter / SerialQueue', () => {
  it('dedupe reports the second sighting only', () => {
    const d = new DedupeSet(10);
    assert.equal(d.seen('1:2'), false);
    assert.equal(d.seen('1:2'), true);
    assert.equal(d.seen('1:3'), false);
  });

  it('rate limiter blocks beyond the budget and resets', () => {
    const rl = new RateLimiter({ limit: 2, windowMs: 10_000 });
    assert.equal(rl.take('u'), true);
    assert.equal(rl.take('u'), true);
    assert.equal(rl.take('u'), false);
    assert.ok(rl.retryAfter('u') > 0);
    rl.reset('u');
    assert.equal(rl.take('u'), true);
  });

  it('serial queue preserves order and isolates failures', async () => {
    const q = new SerialQueue();
    const order = [];
    const slow = q.run(async () => { await sleep(15); order.push('slow'); });
    const failing = q.run(async () => { throw new Error('boom'); });
    const after = q.run(async () => { order.push('after'); });
    await slow;
    await assert.rejects(failing, /boom/);
    await after;
    assert.deepEqual(order, ['slow', 'after']);
  });

  it('eachSeries collects results and honours onError', async () => {
    const seen = [];
    const out = await eachSeries([1, 2, 3], async (n) => {
      if (n === 2) throw new Error('two');
      return n * 10;
    }, { onError: (e) => seen.push(e.message) });
    assert.deepEqual(out, [10, undefined, 30]);
    assert.deepEqual(seen, ['two']);
  });
});

describe('config', () => {
  it('parseEnv handles quotes, export and inline comments', () => {
    const parsed = parseEnv([
      '# comment',
      'A=1',
      'export B="two words"',
      "C='three'",
      'D=value # trailing',
      '',
      'NOEQUALS',
    ].join('\n'));
    assert.deepEqual(parsed, { A: '1', B: 'two words', C: 'three', D: 'value' });
  });

  it('loadConfig validates required values', () => {
    assert.throws(() => loadConfig({}, {}), ConfigError);
    const cfg = loadConfig({ apiId: 123, apiHash: 'h' });
    assert.equal(cfg.apiId, 123);
    assert.equal(cfg.sessionFile.endsWith('main.session'), true);
    assert.throws(() => assertConfig(cfg, ['botToken']), ConfigError);
  });

  it('configUtils parses id lists safely', () => {
    assert.deepEqual(configUtils.parseIdList('1, 2 003 x -4'), [1, 2, 3, -4]);
  });
});

describe('errors', () => {
  it('describes mtcute RPC errors and flood waits', () => {
    const err = Object.assign(new Error(''), { code: 420, text: 'FLOOD_WAIT_%d', seconds: 7 });
    const d = describeError(err);
    assert.equal(d.code, 420);
    assert.equal(d.floodWait, 7);
    assert.equal(floodWaitSeconds(err), 7);
    assert.equal(shortError(err), 'FLOOD_WAIT_%d');
  });
});

describe('logger', () => {
  it('filters by level, interpolates %s and prefixes child names', () => {
    const lines = [];
    const sink = (line, level) => lines.push([level, line]);
    const log = createLogger({ name: 'test', level: 'warn', sink, color: false });
    log.info('hidden');
    log.warn('careful %s', 'now');
    log.child('db').error('failed');
    assert.equal(lines.length, 2);
    assert.match(lines[0][1], /careful now/);
    assert.match(lines[1][1], /test:db: failed/);
    assert.equal(resolveLevel('silent'), 100);
  });
});

describe('Emitter', () => {
  it('supports on/once/off and unsubscribe', () => {
    const em = new Emitter();
    const seen = [];
    const off = em.on('x', (v) => seen.push(v));
    em.once('x', (v) => seen.push(v * 10));
    em.emit('x', 1);
    em.emit('x', 2);
    off();
    em.emit('x', 3);
    assert.deepEqual(seen, [1, 10, 2]);
  });
});
