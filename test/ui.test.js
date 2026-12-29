import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml, bold, code, link, mention, smallCaps, progressBar,
  humanBytes, humanDuration, truncate, chunkText,
} from '../src/ui/format.js';
import { Keyboard, inlineKeyboard } from '../src/ui/keyboards.js';

describe('format', () => {
  it('escapes HTML and wraps safely', () => {
    assert.equal(escapeHtml('<a&"b">'), '&lt;a&amp;&quot;b&quot;&gt;');
    assert.equal(bold('<x>'), '<b>&lt;x&gt;</b>');
    assert.equal(code('a<b'), '<code>a&lt;b</code>');
    assert.equal(link('click "me"', 'https://x.test/?a=1&b=2'), '<a href="https://x.test/?a=1&amp;b=2">click &quot;me&quot;</a>');
    assert.equal(mention('Bob', 42), '<a href="tg://user?id=42">Bob</a>');
  });

  it('smallCaps maps letters and leaves the rest', () => {
    assert.equal(smallCaps('Abc XYZ 123!'), 'ᴀʙᴄ xʏᴢ 123!');
  });

  it('progressBar clamps and formats percent', () => {
    assert.equal(progressBar(0.6, 10), '██████░░░░ 60%');
    assert.equal(progressBar(2, 4), '████ 100%');
    assert.equal(progressBar(-1, 4, { showPercent: false }), '░░░░');
  });

  it('humanBytes / humanDuration are compact', () => {
    assert.equal(humanBytes(512), '512 B');
    assert.equal(humanBytes(1536), '1.5 KiB');
    assert.equal(humanBytes(-3), '0 B');
    assert.equal(humanDuration(0), '0ms');
    assert.equal(humanDuration(999), '999ms');
    assert.equal(humanDuration(1500), '1s');
    assert.equal(humanDuration(3661000), '1h 1m 1s');
    assert.equal(humanDuration(90061000), '1d 1h 1m 1s');
  });

  it('truncate and chunkText respect limits', () => {
    assert.equal(truncate('short', 10), 'short');
    assert.equal(truncate('longer text', 6), 'longe…');
    const chunks = chunkText('word '.repeat(30), 20);
    assert.ok(chunks.length > 1);
    assert.ok(chunks.every((c) => c.length <= 20));
    assert.deepEqual(chunkText('abc'), ['abc']);
  });
});

describe('Keyboard', () => {
  it('builds validated plain rows', () => {
    const kb = new Keyboard()
      .button('A', 'a:1')
      .url('Site', 'https://example.com')
      .newRow()
      .row({ text: 'B', data: 'b:2' }, { text: 'C', url: 'https://x.test' });
    assert.deepEqual(kb.build(), [
      [{ text: 'A', data: 'a:1' }, { text: 'Site', url: 'https://example.com' }],
      [{ text: 'B', data: 'b:2' }, { text: 'C', url: 'https://x.test' }],
    ]);
    assert.equal(kb.size, 4);
  });

  it('rejects callback data over 64 bytes and empty text', () => {
    assert.throws(() => new Keyboard().button('x', 'y'.repeat(65)), RangeError);
    assert.throws(() => new Keyboard().button('', 'data'), TypeError);
    assert.deepEqual(inlineKeyboard([[{ text: 'ok', data: 'd' }]]), [[{ text: 'ok', data: 'd' }]]);
  });
});
