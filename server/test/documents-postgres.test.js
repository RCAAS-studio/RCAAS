/**
 * Documents in PostgreSQL (docStore.js, db/002_documents.sql) and the migration tool
 * (scripts/documents-data.js), against a disposable server: API_TEST_DATABASE_URL, whose role may
 * create databases. Each run makes its own databases and drops them. The tests run in order and
 * share state: an import, then the API's own reads and writes on it, then a second import, the
 * API process itself, and the way back to files.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { freshDatabase } from './pgTestDb.js';
import { writeFixture, breakFixture, OWNER, MEMBER, STAFF, FILE_ONLY } from './documentFixtures.js';

const SKIP = !process.env.API_TEST_DATABASE_URL;
const SERVER = path.resolve(import.meta.dirname, '..');
const HASH = `${'a'.repeat(32)}:${'b'.repeat(128)}`;
const NEWER_HASH = `${'c'.repeat(32)}:${'d'.repeat(128)}`;
let testDb, data, original, db, docs, store, tool;
const opts = { skip: SKIP && 'set API_TEST_DATABASE_URL to a disposable PostgreSQL server', timeout: 60000 };
const count = async (table) => Number((await db.pool.query(`select count(*) from ${table}`)).rows[0].count);

before(async () => {
  if (SKIP) return;
  testDb = await freshDatabase();
  data = mkdtempSync(path.join(tmpdir(), 'rcaas-docs-'));
  original = mkdtempSync(path.join(tmpdir(), 'rcaas-docs-orig-'));
  writeFixture(data);
  writeFixture(original);
  Object.assign(process.env, { DATABASE_URL: testDb.url, DATA_DIR: data, DOCUMENT_STORE: 'postgres', DATABASE_CA_FILE: '' });
  db = await import('../src/db.js');
  tool = await import('../scripts/documents-data.js');
});
after(async () => {
  if (SKIP) return;
  await db?.pool.end();
  await testDb?.drop();
  rmSync(data, { recursive: true, force: true });
  rmSync(original, { recursive: true, force: true });
});

test('migrations apply once each, also run again and three at once', opts, async () => {
  await db.migrate();
  await Promise.all([db.migrate(), db.migrate(), db.migrate()]);
  const files = readdirSync(path.join(SERVER, 'db')).filter((f) => f.endsWith('.sql'));
  assert.equal(await count('app.schema_migrations'), files.length);
  assert.equal(await count('app.properties'), 0, 'the documents migration only adds empty tables');
  // the four accounts production already has: one is also a file account, with a newer password here
  for (const [id, email, role] of [[OWNER, 'owner@example.test', 'admin'], [MEMBER, 'member@example.test', 'editor'], [STAFF, 'staff@example.test', 'staff'], ['55555555-5555-4555-8555-555555555555', 'fourth@example.test', 'editor']]) {
    await db.pool.query('insert into app.users (id, name, email, password_hash, role) values ($1, $2, $3, $4, $5)', [id, email.split('@')[0], email, NEWER_HASH, role]);
  }
});

test('a dry run reports every document, refuses a torn file, and writes nothing', opts, async () => {
  breakFixture(data);
  const r = await tool.runImport(db.pool, data);
  assert.equal(r.applied, false);
  const news = Object.fromEntries(Object.entries(r.summary).map(([c, s]) => [c, s.new]));
  assert.deepEqual(news, { properties: 3, scenes: 4, sceneVersions: 4, sites: 1, leads: 2, assetRecords: 2, outbox: 1, stats: 2, settings: 1, reservations: 1, activity: 2 });
  assert.deepEqual(r.invalid.map((x) => x.file), ['properties/torn.json']);
  assert.ok(r.refused.some((x) => /invalid/.test(x)));
  assert.ok(r.warnings.some((w) => w.file === 'activity/basera-boutique-hotel.jsonl' && /1 unreadable line/.test(w.reason)));
  for (const kept of ['assets/', 'uploads-staging/', 'upload-owners/', 'attachments/', '.health-1234']) assert.ok(r.ignored.some((x) => x.path === kept), kept);
  assert.ok(r.ignored.some((x) => x.path.endsWith('.tmp')));
  assert.equal(r.accounts.inBoth.length, 1);
  assert.equal(r.accounts.inBoth[0].samePassword, false, 'the password changed in PostgreSQL since');
  assert.deepEqual(r.accounts.onlyInFiles.map((u) => u.id), [FILE_ONLY]);
  assert.equal(r.accounts.onlyInPostgres.length, 3);
  assert.ok(!JSON.stringify(r).includes(HASH), 'no password hash in the report');
  assert.ok(r.references.dangling.some((d) => d.where === 'published version gone-space/1'));
  assert.ok(r.references.assets.missing.some((m) => m.assetId === 'ast_dome'));
  assert.equal(await count('app.properties') + await count('app.document_import_items'), 0);
});

test('an import is all or nothing: refused with a torn file, then everything else in one transaction', opts, async () => {
  assert.equal((await tool.runImport(db.pool, data, { apply: true })).applied, false);
  assert.equal(await count('app.scenes'), 0);
  const r = await tool.runImport(db.pool, data, { apply: true, skipInvalid: true });
  assert.equal(r.applied, true);
  assert.equal(r.written, 23);
  assert.equal(r.reconciled.documents, 23);
  assert.equal(await count('app.reservations'), 5);
  assert.equal(await count('app.activity'), 3, 'the torn line is left out, as the API skips it');
  assert.equal((await db.pool.query("select doc->>'store' as s from app.settings where key = 'document-store'")).rows[0].s, 'imported');
  const owner = (await db.pool.query('select password_hash from app.users where id = $1', [OWNER])).rows[0];
  assert.equal(owner.password_hash, NEWER_HASH, 'accounts are never overwritten');
  assert.equal(await count('app.users'), 4);
  // the files are never touched
  for (const rel of ['properties/basera-boutique-hotel.json', 'reservations/basera-boutique-hotel.json', 'leads/9d2f6a52-0000-4000-8000-000000000001.json']) {
    assert.equal(readFileSync(path.join(data, rel), 'utf8'), readFileSync(path.join(original, rel), 'utf8'));
  }
});

test('an export writes the same files back, byte for byte', opts, async () => {
  const out = mkdtempSync(path.join(tmpdir(), 'rcaas-export-'));
  try {
    const r = await tool.runExport(db.pool, out);
    assert.equal(r.documents, 23);
    const walk = (dir, base = '') => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), `${base}${e.name}/`) : [`${base}${e.name}`]));
    const exported = walk(out).filter((f) => f !== 'EXPORT.json').sort();
    const docsInOriginal = walk(original).filter((f) => !/^(assets|uploads-staging|upload-owners|attachments|users)\//.test(f) && !f.endsWith('.tmp') && !f.startsWith('.health')).sort();
    assert.deepEqual(exported, docsInOriginal);
    for (const f of exported) {
      const want = f === 'activity/basera-boutique-hotel.jsonl'
        ? readFileSync(path.join(original, f), 'utf8').replace(/\{"at":"2026-12-03[^\n]*$/, '') // its torn line
        : readFileSync(path.join(original, f), 'utf8');
      assert.equal(readFileSync(path.join(out, f), 'utf8'), want, f);
    }
    await assert.rejects(tool.runExport(db.pool, out), /not empty/);
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('the API reads in PostgreSQL what it read in the files, NUL and all', opts, async () => {
  docs = await import('../src/docStore.js');
  store = await import('../src/store.js');
  const { draftRevision } = await import('../src/draftRevision.js');
  const { listReservations } = await import('../src/reservations.js');
  const { listLeads } = await import('../src/leadsStore.js');
  const { recent } = await import('../src/activity.js');
  const file = (rel) => JSON.parse(readFileSync(path.join(original, rel), 'utf8'));
  assert.deepEqual(await docs.get('properties', 'basera-boutique-hotel'), file('properties/basera-boutique-hotel.json'));
  const lobby = await docs.get('scenes', 'basera-boutique-hotel-lobby');
  assert.equal(draftRevision(lobby), draftRevision(file('scenes/basera-boutique-hotel-lobby.json')), 'same key order, so an open studio tab is not told its draft changed');
  assert.deepEqual(await docs.get('scenes', 'Office-Loft'), file('scenes/Office-Loft.json'));
  assert.equal((await store.getPublishedScene('basera-boutique-hotel-lobby')).publishedVersion, 2);
  assert.deepEqual((await store.listVersions('basera-boutique-hotel-lobby')).map((v) => v.version), [2, 1]);
  assert.equal((await store.findProperty('basera-hotel')).id, 'basera-boutique-hotel', 'an old tour address still finds its project');
  assert.deepEqual((await store.listPublished()).map((s) => s.id).sort(), ['basera-boutique-hotel-lobby', 'chilancho-stupa-dome']);
  assert.deepEqual(await listReservations('basera-boutique-hotel'), file('reservations/basera-boutique-hotel.json'));
  assert.deepEqual((await listReservations('basera-boutique-hotel')).map((r) => r.kind ?? 'table'), ['table', 'stay', 'event', 'wait', 'request']);
  const lead = (await listLeads()).find((l) => l.propertyId === 'basera-boutique-hotel');
  assert.equal(lead.message, 'Hello\u0000there \ud800 lone');
  assert.equal(lead.name, 'सीता 😀');
  assert.deepEqual((await recent('basera-boutique-hotel')).map((e) => e.action), ['saved changes', 'published a space']);
  assert.equal((await docs.get('settings', 'ai-usage')).calls, 3);
  assert.equal((await docs.get('stats', ['basera-boutique-hotel', '2026-11'])).conversions, 1);
});

test('a publish, a delete and a failed change are each all or nothing; versions never change', opts, async () => {
  // a space made in the studio after the import (deleting an imported one would be a conflict below)
  const id = 'basera-boutique-hotel-terrace';
  const { id: _, ...banquet } = await store.getScene('basera-boutique-hotel-banquet');
  await store.saveScene(id, { ...banquet, title: 'Terrace' }, { creator: OWNER });
  // a version already there (a crash mid-publish in the file store could leave one): the publish fails whole
  await db.pool.query("insert into app.scene_versions (scene_id, version, doc) values ($1, 1, '{\"stray\":true}')", [id]);
  await assert.rejects(store.publishScene(id), (e) => e.code === 'EEXIST');
  assert.equal((await docs.get('scenes', id)).status, 'draft', 'the draft did not move on');
  await db.pool.query('delete from app.scene_versions where scene_id = $1', [id]);
  const pub = await store.publishScene(id);
  assert.equal(pub.version, 1);
  assert.equal((await store.getPublishedScene(id)).title, 'Terrace');
  await assert.rejects(db.pool.query("update app.scene_versions set doc = '{}' where scene_id = $1", [id]), (e) => e.code === '23001');
  await assert.rejects(docs.transaction(async () => {
    await docs.put('properties', 'chilancho-stupa', { id: 'chilancho-stupa', title: 'Changed' });
    throw new Error('fails after a write');
  }), /fails after a write/);
  assert.equal((await docs.get('properties', 'chilancho-stupa')).title, 'Chilancho Stupa', 'rolled back');
  assert.ok(await store.deleteScene(id));
  assert.equal(await count(`app.scene_versions where scene_id = '${id}'`), 0);
  assert.equal(await docs.get('scenes', id), null);
});

test('edits at the same moment keep each other: bookings, visit counts, saves', opts, async () => {
  const { withReservations, newReservation, listReservations } = await import('../src/reservations.js');
  const { count: countVisit, monthStats, monthOf } = await import('../src/stats.js');
  await Promise.all(Array.from({ length: 20 }, (_, i) => withReservations('basera-boutique-hotel', (list) => { list.push(newReservation({ table: 'T1', date: '2027-02-01', time: '19:00', name: `Guest ${i}` })); })));
  const list = await listReservations('basera-boutique-hotel');
  assert.equal(list.length, 25);
  assert.equal(new Set(list.map((r) => r.id)).size, 25);
  assert.deepEqual((await db.pool.query("select position from app.reservations where property_id = 'basera-boutique-hotel' order by position")).rows.map((r) => r.position), [...Array(25).keys()]);
  await withReservations('basera-boutique-hotel', (l) => { l.splice(0, 1); });
  assert.equal((await listReservations('basera-boutique-hotel'))[0].id, 'r-stay', 'a removed booking is gone, the order kept');
  const visits = (await monthStats('basera-boutique-hotel', monthOf())).visits;
  await Promise.all(Array.from({ length: 30 }, () => countVisit('basera-boutique-hotel', 'basera-boutique-hotel-lobby', { visit: true })));
  assert.equal((await monthStats('basera-boutique-hotel', monthOf())).visits, visits + 30);
  const base = await store.getScene('Office-Loft');
  const saved = await Promise.all(Array.from({ length: 10 }, (_, i) => store.saveScene('Office-Loft', { ...base, title: `Loft ${i}` })));
  assert.equal(saved.length, 10);
  assert.match((await store.getScene('Office-Loft')).title, /^Loft \d$/);
});

test('a second import finds each kind of change, overwrites nothing, and deletes only when asked', opts, async () => {
  let r = await tool.runImport(db.pool, data, { skipInvalid: true });
  for (const s of Object.values(r.summary)) assert.ok(!s.new && !s.update && !s.conflict, JSON.stringify(r.summary));
  assert.ok(r.kept.some((k) => k.collection === 'reservations'), 'bookings made in PostgreSQL since are kept');
  assert.ok(r.kept.some((k) => k.collection === 'scenes' && k.key === 'Office-Loft'), 'a studio save since is kept');
  const { monthOf } = await import('../src/stats.js');
  const month = `basera-boutique-hotel/${monthOf()}`;
  assert.ok([...r.kept, ...r.postgresOnly].some((k) => k.collection === 'stats' && k.key === month), 'visits counted since are kept');
  // the files change (the file-mode API before cutover), PostgreSQL changes (after), and both
  const leadFile = path.join(data, 'leads/9d2f6a52-0000-4000-8000-000000000002.json');
  writeFileSync(leadFile, JSON.stringify({ ...JSON.parse(readFileSync(leadFile, 'utf8')), delivery: { sent: true } }, null, 2));
  await docs.put('properties', 'office-chyasal', { ...(await docs.get('properties', 'office-chyasal')), title: 'Office Chyasal (renamed in the studio)' });
  const domeFile = path.join(data, 'scenes/chilancho-stupa-dome.json');
  writeFileSync(domeFile, JSON.stringify({ ...JSON.parse(readFileSync(domeFile, 'utf8')), tagline: 'changed in the file' }, null, 2));
  await docs.put('scenes', 'chilancho-stupa-dome', { ...(await docs.get('scenes', 'chilancho-stupa-dome')), tagline: 'changed in the studio' });
  unlinkSync(path.join(data, 'outbox/7c1e0000-0000-4000-8000-000000000001.json'));
  r = await tool.runImport(db.pool, data, { apply: true, skipInvalid: true });
  assert.equal(r.applied, false);
  assert.deepEqual(r.conflicts.map((c) => c.key), ['chilancho-stupa-dome']);
  assert.equal(r.summary.leads.update, 1);
  assert.equal(r.summary.properties.kept, 1);
  assert.equal(r.removed[0].collection, 'outbox');
  r = await tool.runImport(db.pool, data, { apply: true, skipInvalid: true, skipConflicts: true });
  assert.equal(r.applied, true);
  assert.deepEqual((await docs.get('leads', '9d2f6a52-0000-4000-8000-000000000002')).delivery, { sent: true });
  assert.equal((await docs.get('scenes', 'chilancho-stupa-dome')).tagline, 'changed in the studio', 'a conflict is never overwritten');
  assert.equal((await docs.get('properties', 'office-chyasal')).title, 'Office Chyasal (renamed in the studio)');
  assert.equal(await count('app.outbox'), 1, 'not deleted without --sync-deletions');
  r = await tool.runImport(db.pool, data, { apply: true, skipInvalid: true, skipConflicts: true, syncDeletions: true });
  assert.ok(r.refused.some((x) => /invalid/.test(x)), 'no deletions while a file is unreadable');
  unlinkSync(path.join(data, 'properties/torn.json'));
  r = await tool.runImport(db.pool, data, { apply: true, skipConflicts: true, syncDeletions: true });
  assert.equal(r.applied, true);
  assert.equal(r.deleted, 1);
  assert.equal(await count('app.outbox'), 0);
  const empty = mkdtempSync(path.join(tmpdir(), 'rcaas-empty-'));
  try {
    r = await tool.runImport(db.pool, empty, { apply: true, skipConflicts: true, syncDeletions: true });
    assert.ok(r.refused.some((x) => /right folder/.test(x)), 'an empty DATA_DIR never deletes everything');
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('accounts: reported by default, the missing one imported only when asked, none overwritten', opts, async () => {
  const r = await tool.runImport(db.pool, data, { apply: true, skipConflicts: true, importMissingUsers: true });
  assert.equal(r.applied, true);
  assert.equal(r.accounts.imported.added, 1);
  assert.equal(await count('app.users'), 5);
  assert.equal((await db.pool.query('select password_hash from app.users where id = $1', [OWNER])).rows[0].password_hash, NEWER_HASH);
  assert.equal((await db.pool.query('select password_hash from app.users where id = $1', [FILE_ONLY])).rows[0].password_hash, HASH);
});

/* ---------------------------------------------------------------- the API process */

const started = new Set(); // every API this file starts is stopped, even after a failed assertion
after(() => { for (const c of started) if (c.exitCode === null) c.kill(); });
const freePort = () => new Promise((resolve) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function startApi(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DOTENV_CONFIG_PATH: path.join(data, '.test-env'), PORT: String(port), NODE_ENV: 'development', SESSION_SECRET: 'test-secret', EDITOR_PASSWORD: 'test-pass', EMBED_TOKEN_SECRET: 'test-embed', ASSET_DRIVER: 'local', ASSET_DIR: path.join(data, 'assets'), SCHEDULE_TICK_MS: '600000', ...env }
  });
  started.add(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const result = await new Promise((resolve) => {
    const t = setTimeout(() => resolve({ timedOut: true }), 20000);
    child.stdout.on('data', () => { if (/listening/.test(out)) { clearTimeout(t); resolve({ listening: true }); } });
    child.on('exit', (code) => { clearTimeout(t); resolve({ code }); });
  });
  return { child, base: `http://127.0.0.1:${port}`, out: () => out, ...result };
}
const stop = (api) => new Promise((resolve) => { if (api.child.exitCode !== null) return resolve(); api.child.once('exit', resolve); api.child.kill(); });

test('the API in PostgreSQL mode: published tours, one process only, a dropped connection, and no stale start', opts, async () => {
  const api = await startApi({
    DOCUMENT_STORE: 'postgres', DATABASE_URL: testDb.url, DATA_DIR: data, NODE_ENV: 'production',
    SESSION_SECRET: 's'.repeat(32), EMBED_TOKEN_SECRET: 'e'.repeat(32), EDITOR_PASSWORD: 'local-test-password'
  });
  try {
    assert.ok(api.listening, api.out());
    assert.match(api.out(), /documents: PostgreSQL/);
    const tour = await fetch(`${api.base}/api/scenes/basera-boutique-hotel-lobby/published`);
    assert.equal(tour.status, 200);
    assert.equal((await tour.json()).publishedVersion, 2);
    const gallery = await (await fetch(`${api.base}/api/gallery/projects`)).json();
    assert.ok(gallery.some((p) => p.id === 'basera-boutique-hotel'), JSON.stringify(gallery));
    assert.equal((await db.pool.query("select doc->>'store' as s from app.settings where key = 'document-store'")).rows[0].s, 'postgres');

    const second = await startApi({ DOCUMENT_STORE: 'postgres', DATABASE_URL: testDb.url, DATA_DIR: data });
    assert.equal(second.code, 1, second.out());
    assert.match(second.out(), /Another API process/);
    await assert.rejects(tool.runImport(db.pool, data), /API is running/);
    await assert.rejects(tool.runExport(db.pool, path.join(tmpdir(), `rcaas-never-${Date.now()}`)), /API is running/);

    const exited = new Promise((resolve) => api.child.once('exit', resolve));
    // Kill just the writer session. Healthy pooled connections must not keep the API serving.
    const lost = await db.pool.query(`select pg_terminate_backend(pid) as ended
      from pg_locks where locktype = 'advisory' and classid = 785355 and objid = 3
      and database = (select oid from pg_database where datname = current_database())`);
    assert.deepEqual(lost.rows, [{ ended: true }]);
    assert.equal(await exited, 1, api.out());
    assert.match(api.out(), /Lost the PostgreSQL lock connection/);
    await assert.rejects(fetch(`${api.base}/api/health`));
    const replacement = await startApi({ DOCUMENT_STORE: 'postgres', DATABASE_URL: testDb.url, DATA_DIR: data });
    try {
      assert.ok(replacement.listening, replacement.out());
      assert.equal((await fetch(`${replacement.base}/api/health`)).status, 200);
    } finally { await stop(replacement); }
  } finally { await stop(api); }

  const files = await startApi({ DOCUMENT_STORE: 'files', DATABASE_URL: testDb.url, DATA_DIR: data });
  assert.equal(files.code, 1, 'a file-mode API refuses once PostgreSQL holds the documents');
  assert.match(files.out(), /Documents are kept in PostgreSQL/);

  const fresh = await freshDatabase();
  try {
    const empty = await startApi({ DOCUMENT_STORE: 'postgres', DATABASE_URL: fresh.url, DATA_DIR: data });
    assert.equal(empty.code, 1, 'never starts on empty tables while DATA_DIR still has documents');
    assert.match(empty.out(), /nothing was imported yet/);
  } finally { await fresh.drop(); }
  const down = await startApi({ DOCUMENT_STORE: 'postgres', DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none', DATA_DIR: data });
  await stop(down);
  assert.notEqual(down.code, undefined, 'a database it cannot reach stops the start');
  assert.notEqual(down.code, 0);
  assert.ok(!down.out().includes('nothing@'), 'no password in the output');
});

test('the way back: export, release, and the file-mode API serves the export', opts, async () => {
  // once a PostgreSQL-mode API has run, DATA_DIR's files are older: an import needs --force
  const leadFile = path.join(data, 'leads/9d2f6a52-0000-4000-8000-000000000002.json');
  const before = readFileSync(leadFile, 'utf8');
  writeFileSync(leadFile, before.replace('Tours?', 'Tours? (a hand edit)'));
  const stale = await tool.runImport(db.pool, data, { apply: true, skipConflicts: true });
  assert.equal(stale.applied, false);
  assert.ok(stale.refused.some((x) => /--force/.test(x)), JSON.stringify(stale.refused));
  writeFileSync(leadFile, before);

  const out = mkdtempSync(path.join(tmpdir(), 'rcaas-back-'));
  try {
    const r = await tool.runExport(db.pool, out, { release: true, carryFrom: data });
    assert.equal(r.released, true);
    assert.equal(readFileSync(path.join(out, 'attachments/basera-boutique-hotel/r-event.pdf'), 'utf8'), '%PDF-1.4');
    const wrongFiles = await startApi({ DOCUMENT_STORE: 'files', DATABASE_URL: testDb.url, DATA_DIR: data });
    assert.equal(wrongFiles.code, 1);
    assert.match(wrongFiles.out(), /verified export directory/);
    const pgMode = await startApi({ DOCUMENT_STORE: 'postgres', DATABASE_URL: testDb.url, DATA_DIR: data });
    assert.equal(pgMode.code, 1);
    assert.match(pgMode.out(), /exported back to files/);
    const api = await startApi({ DOCUMENT_STORE: 'files', DATABASE_URL: testDb.url, DATA_DIR: out });
    try {
      assert.ok(api.listening, api.out());
      const tour = await (await fetch(`${api.base}/api/scenes/basera-boutique-hotel-lobby/published`)).json();
      assert.equal(tour.title, 'Lobby');
      const loft = JSON.parse(readFileSync(path.join(out, 'scenes/Office-Loft.json'), 'utf8'));
      assert.match(loft.title, /^Loft \d$/, 'what was written in PostgreSQL came back');
      assert.equal(JSON.parse(readFileSync(path.join(out, 'reservations/basera-boutique-hotel.json'), 'utf8')).length, 24);
    } finally { await stop(api); }
    const loftFile = path.join(out, 'scenes/Office-Loft.json');
    const loft = JSON.parse(readFileSync(loftFile, 'utf8'));
    writeFileSync(loftFile, JSON.stringify({ ...loft, title: 'Edited after rollback' }));
    const reimport = await tool.runImport(db.pool, out, { apply: true });
    assert.equal(reimport.applied, true, JSON.stringify(reimport.refused));
    assert.equal((await docs.get('scenes', 'Office-Loft')).title, 'Edited after rollback');
  } finally { rmSync(out, { recursive: true, force: true }); }
});
