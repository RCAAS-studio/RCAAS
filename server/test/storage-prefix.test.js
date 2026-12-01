/**
 * Project storage folders (2026-11-27): the slug a project's bucket prefix is made from, its
 * uniqueness, and the S3 driver's two key layouts side by side (project folder and legacy).
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { startFakeS3 } from './fakeS3.js';

const DATA = mkdtempSync(path.join(tmpdir(), 'tv-prefix-'));
process.env.DATA_DIR = DATA;
const { storageSlug, uniqueSlug } = await import('../src/store.js');
const { createS3Driver } = await import('../src/storage-s3.js');
after(() => rmSync(DATA, { recursive: true, force: true }));

test('a project name becomes a lowercase URL-safe slug, whole', () => {
  for (const [name, slug] of [
    ['Basera Boutique Hotel', 'basera-boutique-hotel'],
    ['Chilancho Stupa', 'chilancho-stupa'],
    ['Kathmandu Heritage Tour', 'kathmandu-heritage-tour'],
    ['Hotel Yak & Yeti', 'hotel-yak-yeti'],
    ['  Basera   Boutique --- Hotel!! ', 'basera-boutique-hotel'],
    ["Basera's Banquet Hall", 'baseras-banquet-hall'],
    ['Café Mitra, Thamel (2nd floor)', 'cafe-mitra-thamel-2nd-floor'],
    ['A'.repeat(30) + ' ' + 'B'.repeat(30), `${'a'.repeat(30)}-${'b'.repeat(30)}`] // not cut at 40 like the id
  ]) assert.equal(storageSlug(name), slug, name);
});

test('a taken slug gets the next free suffix; "assets" (the legacy folder) is never handed out', () => {
  assert.equal(uniqueSlug('basera-boutique-hotel', new Set()), 'basera-boutique-hotel');
  assert.equal(uniqueSlug('basera-boutique-hotel', new Set(['basera-boutique-hotel'])), 'basera-boutique-hotel-2');
  assert.equal(uniqueSlug('basera-boutique-hotel', new Set(['basera-boutique-hotel', 'basera-boutique-hotel-2'])), 'basera-boutique-hotel-3');
  assert.equal(uniqueSlug('assets', new Set()), 'assets-2');
});

test('the S3 driver keeps each project asset under its folder and every older asset where it was', async () => {
  const S3 = { bucket: 'rcaas-assets', accessKeyId: 'k', secretAccessKey: 's' };
  const s3 = await startFakeS3(S3);
  try {
    const folders = { ast_project1: 'basera-boutique-hotel', ast_bad: '../x' };
    const driver = createS3Driver({ S3_ENDPOINT: s3.url, S3_BUCKET: S3.bucket, S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' },
      { folderOf: async (id) => folders[id] ?? null });
    const text = async (stream) => { let s = ''; for await (const c of stream) s += c; return s; };
    await driver.put('ast_project1', 'Lobby.lcc2', Readable.from(['index']), 'application/octet-stream');
    await driver.put('ast_project1', 'data/0.bin', Readable.from(['tile']), 'application/octet-stream');
    await driver.put('ast_legacy1', 'Lobby.lcc2', Readable.from(['old']), 'application/octet-stream');
    s3.objects.set('backups.private/data-2026-11-27.tar.gz', { body: Buffer.from('x'), type: 'application/gzip' });

    assert.deepEqual([...s3.objects.keys()].sort(), [
      'assets/ast_legacy1/Lobby.lcc2', 'backups.private/data-2026-11-27.tar.gz',
      'basera-boutique-hotel/assets/ast_project1/Lobby.lcc2', 'basera-boutique-hotel/assets/ast_project1/data/0.bin'
    ]);
    assert.equal(await text(driver.get('ast_project1', 'data/0.bin')), 'tile');
    assert.equal(await text(driver.get('ast_legacy1', 'Lobby.lcc2')), 'old');
    assert.deepEqual((await driver.list('ast_project1')).sort(), ['Lobby.lcc2', 'data/0.bin']);
    assert.equal((await driver.stat('ast_project1', 'Lobby.lcc2')).bytes, 5);
    assert.deepEqual([...await driver.inventory()].sort(), [['ast_legacy1', { files: 1, bytes: 3 }], ['ast_project1', { files: 2, bytes: 9 }]]);
    await assert.rejects(driver.stat('ast_project1', 'nope.bin'), { code: 'ENOENT' });
    await assert.rejects(driver.put('ast_bad', 'x.bin', Readable.from(['x']), 'application/octet-stream'), /Invalid storage folder/);

    await driver.remove('ast_project1');
    assert.equal(await driver.exists('ast_project1'), false);
    assert.equal(await driver.exists('ast_legacy1'), true, 'another asset is untouched');
    assert.equal(s3.stats.badSignatures, 0);
  } finally {
    await s3.close();
  }
});

test('S3_PREFIX shapes legacy keys only: a project key is <prefix>/assets/<id>/<file> whatever it is set to', async () => {
  const S3 = { bucket: 'rcaas-assets', accessKeyId: 'k', secretAccessKey: 's' };
  const s3 = await startFakeS3(S3);
  try {
    for (const [S3_PREFIX, legacyKey] of [['assets/', 'assets/ast_old/Lobby.lcc2'], ['legacy/', 'legacy/ast_old/Lobby.lcc2'], ['', 'ast_old/Lobby.lcc2'], [undefined, 'assets/ast_old/Lobby.lcc2']]) {
      s3.objects.clear();
      const driver = createS3Driver({ S3_ENDPOINT: s3.url, S3_BUCKET: S3.bucket, S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', ...(S3_PREFIX === undefined ? {} : { S3_PREFIX }) },
        { folderOf: async (id) => (id === 'ast_new' ? 'basera-boutique-hotel' : null) });
      await driver.put('ast_new', 'Lobby.lcc2', Readable.from(['new']), 'application/octet-stream');
      await driver.put('ast_old', 'Lobby.lcc2', Readable.from(['old']), 'application/octet-stream');
      s3.objects.set('backups.private/data.tar.gz', { body: Buffer.from('x'), type: 'application/gzip' });
      assert.deepEqual([...s3.objects.keys()].filter((k) => !k.startsWith('backups')).sort(),
        [legacyKey, 'basera-boutique-hotel/assets/ast_new/Lobby.lcc2'].sort(), `S3_PREFIX=${S3_PREFIX}`);
      assert.deepEqual([...(await driver.inventory()).keys()].sort(), ['ast_new', 'ast_old'], `S3_PREFIX=${S3_PREFIX}: backups are never an asset`);
      const text = async (stream) => { let t = ''; for await (const c of stream) t += c; return t; };
      assert.equal(await text(driver.get('ast_old', 'Lobby.lcc2')), 'old');
      assert.equal(await text(driver.get('ast_new', 'Lobby.lcc2')), 'new');
    }
  } finally {
    await s3.close();
  }
});
