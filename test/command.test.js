import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, splitArgs, normalizeCommand, normalizePrefixes } from '../src/core/command.js';

describe('parseCommand', () => {
  it('parses prefix, command, mention and quoted args', () => {
    const p = parseCommand('.echo hello "two words"', '.');
    assert.equal(p.command, 'echo');
    assert.equal(p.prefix, '.');
    assert.equal(p.mention, null);
    assert.deepEqual(p.args, ['hello', 'two words']);
    assert.equal(p.argString, 'hello "two words"');
  });

  it('parses bot mentions and lowercases the command', () => {
    const p = parseCommand('/Start@MyBot now', ['/', '.']);
    assert.equal(p.command, 'start');
    assert.equal(p.mention, 'MyBot');
    assert.deepEqual(p.args, ['now']);
  });

  it('supports multi-char and multi-prefix sets', () => {
    assert.equal(parseCommand('>>ping', ['.', '>>']).command, 'ping');
    assert.equal(parseCommand('!ping', '.!').command, 'ping');
    assert.equal(parseCommand('.ping', '.!').prefix, '.');
  });

  it('returns null for non-commands, quickly and safely', () => {
    assert.equal(parseCommand('hello', '.'), null);
    assert.equal(parseCommand('.', '.'), null);
    assert.equal(parseCommand('. ping', '.'), null);
    assert.equal(parseCommand('', '.'), null);
    assert.equal(parseCommand(undefined, '.'), null);
    assert.equal(parseCommand(42, '.'), null);
  });

  it('handles empty args', () => {
    assert.deepEqual(parseCommand('.ping', '.').args, []);
  });
});

describe('splitArgs / normalize helpers', () => {
  it('splitArgs honours quotes and escapes', () => {
    assert.deepEqual(splitArgs(`a "b c" 'd e' "f\\"g"`), ['a', 'b c', 'd e', 'f"g']);
    assert.deepEqual(splitArgs('   spaced   out  '), ['spaced', 'out']);
    assert.deepEqual(splitArgs(''), []);
  });

  it('normalizeCommand strips prefixes/mentions', () => {
    assert.equal(normalizeCommand('/Ping@Bot'), 'ping');
    assert.equal(normalizeCommand('.AGAIN'), 'again');
  });

  it('normalizePrefixes treats a string as char set', () => {
    assert.deepEqual(normalizePrefixes('.!'), ['.', '!']);
    assert.deepEqual(normalizePrefixes(['.', '>>']), ['.', '>>']);
  });
});
