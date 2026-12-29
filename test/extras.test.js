import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { Backoff, retry } from '../src/core/retry.js';
import { Scheduler } from '../src/core/scheduler.js';
import { sleep } from '../src/core/errors.js';
import { paginate, pageKeyboard, parsePageData, encodePageData, numberedList } from '../src/core/pagination.js';
import { createI18n } from '../src/core/i18n.js';

describe('Backoff + retry', () => {
  it('grows delays up to the cap and applies jitter', () => {
    const none = new Backoff({ baseDelayMs: 100, maxDelayMs: 250, jitter: 'none' });
    assert.deepEqual([none.next(), none.next(), none.next(), none.next()], [100, 200, 250, 250]);
    const full = new Backoff({ baseDelayMs: 100, jitter: 'full', random: () => 0.5 });
    assert.equal(full.next(), 50);
    full.reset();
    assert.equal(full.attempt, 0);
  });

  it('retries until success and stops when shouldRetry says no', async () => {
    let tries = 0;
    const value = await retry(async () => {
      tries++;
      if (tries < 3) throw new Error('flaky');
      return 'ok';
    }, { baseDelayMs: 1, jitter: 'none' });
    assert.equal(value, 'ok');
    assert.equal(tries, 3);

    let tries2 = 0;
    await assert.rejects(retry(async () => { tries2++; throw new Error('fatal'); }, {
      baseDelayMs: 1, jitter: 'none', shouldRetry: () => false,
    }), /fatal/);
    assert.equal(tries2, 1);
  });

  it('waits at least the flood period before retrying', async () => {
    const delays = [];
    let tries = 0;
    const value = await retry(async () => {
      tries++;
      if (tries === 1) {
        throw Object.assign(new Error(''), { code: 420, text: 'FLOOD_WAIT_%d', seconds: 0 });
      }
      return 'done';
    }, { baseDelayMs: 1, jitter: 'none', onRetry: (_e, _a, d) => delays.push(d) });
    assert.equal(value, 'done');
    assert.ok(delays[0] >= 1000);
  });
});

describe('Scheduler', () => {
  it('runs delayed and at-past jobs, rejects duplicate names', async () => {
    const sched = new Scheduler();
    const seen = [];
    sched.delay(5, async () => seen.push('delayed'), 'once');
    assert.throws(() => sched.delay(5, async () => {}, 'once'), /duplicate/);
    sched.at(Date.now() - 1000, async () => seen.push('past'));
    await sleep(30);
    assert.deepEqual(seen.sort(), ['delayed', 'past']);
    assert.equal(sched.size, 0);
  });

  it('every() ticks until cancelled and survives job errors', async () => {
    const errors = [];
    const sched = new Scheduler({ onError: (e) => errors.push(e.message) });
    let ticks = 0;
    sched.every(10, async () => {
      ticks++;
      if (ticks === 1) throw new Error('job boom');
    }, { name: 'ticker', runImmediately: true });
    await sleep(45);
    assert.equal(sched.cancel('ticker'), true);
    assert.ok(ticks >= 3);
    assert.deepEqual(errors, ['job boom']);
    assert.equal(sched.size, 0);
    sched.stopAll();
  });
});

describe('pagination', () => {
  it('paginate slices, clamps and reports flags', () => {
    const all = Array.from({ length: 25 }, (_, i) => i + 1);
    const page2 = paginate(all, 2, 10);
    assert.deepEqual(page2.items, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    assert.equal(page2.pages, 3);
    assert.equal(page2.hasPrev, true);
    assert.equal(page2.hasNext, true);
    assert.equal(paginate(all, 99, 10).page, 3);
    assert.equal(paginate([], 1, 10).pages, 1);
    assert.throws(() => paginate(all, 0), RangeError);
  });

  it('page keyboard data round-trips and trims edges', () => {
    assert.equal(encodePageData('list', 3), 'list:3');
    assert.equal(parsePageData('list:3', 'list'), 3);
    assert.equal(parsePageData('other:3', 'list'), null);
    assert.equal(parsePageData('list:x', 'list'), null);
    assert.deepEqual(pageKeyboard({ page: 1, pages: 3, prefix: 'list' }), [[
      { text: '1/3', data: 'list:1' }, { text: 'Next ▶', data: 'list:2' },
    ]]);
    assert.deepEqual(pageKeyboard({ page: 3, pages: 3, prefix: 'list' })[0].at(-1), { text: '3/3', data: 'list:3' });
  });

  it('numberedList titles items', () => {
    assert.equal(numberedList([{ n: 'a' }, { n: 'b' }], (x) => x.n), '1. a\n2. b');
  });
});

describe('i18n', () => {
  it('interpolates, pluralizes, falls back and merges', () => {
    const i18n = createI18n({
      locale: 'en',
      fallbackLocale: 'en',
      messages: {
        en: {
          greet: 'Hello {name}!',
          items: { one: '{count} item', other: '{count} items' },
          only_en: 'english',
        },
        id: { greet: 'Halo {name}!' },
      },
    });
    assert.equal(i18n.t('greet', { name: 'Reza' }), 'Hello Reza!');
    assert.equal(i18n.t('items', { count: 1 }), '1 item');
    assert.equal(i18n.t('items', { count: 5 }), '5 items');
    assert.equal(i18n.t('missing.key'), 'missing.key');
    i18n.setLocale('id');
    assert.equal(i18n.t('greet', { name: 'Reza' }), 'Halo Reza!');
    assert.equal(i18n.t('only_en'), 'english'); // fallback
    i18n.addMessages('id', { bye: 'Dadah {name}' });
    assert.equal(i18n.t('bye', { name: 'Reza' }), 'Dadah Reza');
    assert.equal(i18n.has('greet'), true);
  });
});
