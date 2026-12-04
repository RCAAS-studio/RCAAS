import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hmacKey, keyMatches } from '../src/pastedKeys.js';

test('a key made with the previous secret still matches after a rotation; others never do', () => {
  const old = hmacKey('short-old-secret', 'room\n0');
  assert.equal(old.length, 24);
  assert.equal(keyMatches(old, 'room\n0', ['new-secret-64-chars', 'short-old-secret']), true, 'previous secret accepted');
  assert.equal(keyMatches(old, 'room\n0', ['new-secret-64-chars', undefined]), false, 'without _PREVIOUS it is retired');
  assert.equal(keyMatches(old, 'room\n1', ['new-secret-64-chars', 'short-old-secret']), false, 'a bumped embed version still retires it');
  assert.equal(keyMatches(hmacKey('new-secret-64-chars', 'room\n0'), 'room\n0', ['new-secret-64-chars', '']), true);
  assert.equal(keyMatches('', 'room\n0', ['x']), false);
  assert.equal(keyMatches(undefined, 'room\n0', ['x']), false);
});
