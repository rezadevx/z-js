import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../src/telegram/client.js';

function started(raw) {
  const c = new Client({ apiId: 1, apiHash: 'h', session: '/tmp/zjs-deleg.session' });
  c._raw = raw;
  return c;
}

describe('low-level delegation', () => {
  it('sync helpers pass through to the raw client', () => {
    const c = started({ getPoolSize: () => 4, getPrimaryDcId: () => 2, iterDialogs: (p) => [p.limit] });
    assert.equal(c.getPoolSize(), 4);
    assert.equal(c.getPrimaryDcId(), 2);
    assert.deepEqual([...c.iterDialogs({ limit: 3 })], [3]);
  });

  it('async helpers await the raw method with the same args', async () => {
    const calls = [];
    const c = started({ call: async (...a) => { calls.push(a); return 'ok'; } });
    assert.equal(await c.call({ _: 'help.getConfig' }, { flood: 1 }), 'ok');
    assert.deepEqual(calls[0], [{ _: 'help.getConfig' }, { flood: 1 }]);
  });

  it('a missing raw method raises a clear error', async () => {
    const c = started({});
    await assert.rejects(c.connect(), /does not support connect/);
  });

  it('calling before start() gives the friendly not-started error', async () => {
    const c = new Client({ apiId: 1, apiHash: 'h', session: '/tmp/zjs-deleg2.session' });
    await assert.rejects(c.call({ _: 'x' }), /not started/);
  });
});
