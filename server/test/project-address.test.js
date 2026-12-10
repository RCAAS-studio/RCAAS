/**
 * Tour addresses (2026-12-10): a project keeps its id and gets a public address beside it;
 * every address it had still finds it, and no two projects can share one. Plus the project
 * home's space rename, which changes the draft's name only.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const DATA = mkdtempSync(path.join(tmpdir(), 'tv-address-'));
process.env.DATA_DIR = DATA;
const { createProperty, setPropertyAddress, findProperty, addressOf, renameProperty, renameSceneTitle } = await import('../src/store.js');
after(() => rmSync(DATA, { recursive: true, force: true }));

test('a new address finds the project, and so do its id and every address before it', async () => {
  const p = await createProperty('Baseras');
  assert.equal(addressOf(p), 'baseras');
  await renameProperty(p.id, 'Basera Boutique Hotel');
  const moved = await setPropertyAddress(p.id, 'Basera Boutique Hotel');
  assert.equal(moved.id, 'baseras', 'the id never changes');
  assert.equal(addressOf(moved), 'basera-boutique-hotel');
  for (const name of ['baseras', 'basera-boutique-hotel']) assert.equal((await findProperty(name))?.id, 'baseras', name);

  await setPropertyAddress(p.id, 'basera-hotel');
  assert.equal((await findProperty('basera-boutique-hotel'))?.id, 'baseras', 'a former address still finds it');
  // back to the id: no address stored, the id is never kept as "former"
  const back = await setPropertyAddress(p.id, 'baseras');
  assert.equal(back.address, undefined);
  assert.deepEqual(back.formerAddresses, ['basera-boutique-hotel', 'basera-hotel']);
  assert.equal(await findProperty('nothing-here'), null);
  assert.equal(await findProperty('../x'), null);
});

test('an address another project holds, or held, is refused; so is a reserved or empty one', async () => {
  const other = await createProperty('Office Chyasal');
  for (const taken of ['baseras', 'basera-boutique-hotel', 'basera-hotel']) {
    await assert.rejects(setPropertyAddress(other.id, taken), { status: 409 }, taken);
  }
  for (const bad of ['tour', 'gallery', '-', '!']) await assert.rejects(setPropertyAddress(other.id, bad), { status: 400 }, bad);
  // a new project never takes an id that is another project's address
  const clash = await createProperty('Basera Hotel');
  assert.equal(clash.id, 'basera-hotel-2');
});

test('renaming a space changes only its draft name', async () => {
  mkdirSync(path.join(DATA, 'scenes'), { recursive: true });
  const file = path.join(DATA, 'scenes', 'baseras-lobby.json');
  writeFileSync(file, JSON.stringify({ id: 'baseras-lobby', title: 'Lobby', propertyId: 'baseras', status: 'published', publishedVersion: 3, hotspots: [{ id: 'h1' }] }));
  const r = await renameSceneTitle('baseras-lobby', 'Lobby lounge');
  assert.deepEqual(r, { id: 'baseras-lobby', title: 'Lobby lounge', was: 'Lobby', propertyId: 'baseras' });
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.title, 'Lobby lounge');
  assert.equal(saved.publishedVersion, 3, 'publish state untouched');
  assert.deepEqual(saved.hotspots, [{ id: 'h1' }]);
  assert.equal(await renameSceneTitle('no-such-space', 'x'), null);
});
