import test from 'node:test';
import assert from 'node:assert/strict';
import { outsideLocks, withWriteLock } from '../src/writeQueue.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('work started outsideLocks inside a held lock queues for it and then holds it', async () => {
  const log = [];
  let job;
  await withWriteLock('upload:x', async () => {
    // the finalize request starts its background job, then answers
    job = outsideLocks(() => withWriteLock('upload:x', async () => { log.push('job start'); await sleep(30); log.push('job end'); }));
    log.push('request end');
  });
  const other = withWriteLock('upload:x', async () => log.push('other'));
  await Promise.all([job, other]);
  assert.deepEqual(log, ['request end', 'job start', 'job end', 'other']);
});

test('a nested call on a held lock still runs at once (no self-deadlock)', async () => {
  const out = await withWriteLock('k', () => withWriteLock('k', async () => 'inner'));
  assert.equal(out, 'inner');
});
