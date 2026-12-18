/**
 * Documents written before the 2026-12-18 release (eb3129a), read cold by today's API: projects
 * with no cover, storage prefix, kind, status or features; spaces with no `thumb`, their pictures
 * kept inline as data URLs on their camera tracks; published snapshots already on disk; assets
 * with no catalog record; fields this code doesn't know. Nothing is converted: the pictures must
 * show, the snapshots must stay byte for byte, and unknown fields must survive a save.
 * Synthetic data only (a hotel with eight published spaces, a heritage site with one).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';

const DATA = mkdtempSync(path.join(tmpdir(), 'tv-legacy-'));
const OWNER = '11111111-1111-4111-8111-111111111111';
const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, n, n, 0xff, 0xd9]);
const inline = (n) => `data:image/jpeg;base64,${jpeg(n).toString('base64')}`;
const put = (rel, value) => {
  mkdirSync(path.dirname(path.join(DATA, rel)), { recursive: true });
  writeFileSync(path.join(DATA, rel), JSON.stringify(value, null, 2));
};
const scan = (assetId) => { mkdirSync(path.join(DATA, 'assets', assetId), { recursive: true }); writeFileSync(path.join(DATA, 'assets', assetId, 'scan.lcc2'), '{"legacy":true}'); };

// Projects as eb3129a wrote them: none of the 2026-12-18 fields
put('properties/example-hotel.json', {
  id: 'example-hotel', version: 1, title: 'Example Hotel', ownerId: OWNER, members: [], staff: [],
  createdAt: '2026-10-01T00:00:00.000Z', theme: { brand: 'Example Hotel', accent: '#b08d57' }, legacyNote: 'kept as it is'
});
put('properties/example-stupa.json', {
  id: 'example-stupa', version: 1, title: 'Example Stupa', ownerId: OWNER, members: [], staff: [], createdAt: '2026-11-01T00:00:00.000Z', theme: {}
});

const space = (id, propertyId, n, extra = {}) => ({
  id, version: 3, title: `Space ${id}`, tagline: 'A synthetic space', propertyId, ownerId: OWNER,
  splat: { format: 'lcc2', variants: { high: { assetId: `ast_${id.replace(/-/g, '')}`, meta: 'scan.lcc2' } } },
  spawn: { position: [0, 1.6, 0], target: [0, 1.6, -1] },
  hotspots: [{ id: 'h1', type: 'text', label: 'Desk', position: [1, 1.5, 2], payload: { text: 'Hello' } }],
  tracks: n === null ? [] : [{ id: 'vp-1', label: 'Entrance', thumb: inline(n), keyframes: [{ position: [0, 1.6, 0], target: [0, 1.6, -1] }] }],
  legacyField: { keep: true },
  ...extra
});
// Eight published spaces, each published a day apart (oldest first), plus an unpublished draft.
// The first one's scan was never copied to this server; the fourth has no camera track.
const hotel = Array.from({ length: 8 }, (_, i) => `example-hotel-${i}`);
const snapshots = {};
hotel.forEach((id, i) => {
  const at = `2026-10-${String(10 + i).padStart(2, '0')}T08:00:00.000Z`;
  const doc = space(id, 'example-hotel', i === 3 ? null : 10 + i);
  put(`scenes/${id}.json`, { ...doc, status: 'published', publishedVersion: 2, publishedAt: at });
  // version 1 had an older picture; version 2 is live
  put(`scenes/${id}@1.json`, { ...doc, tracks: doc.tracks.map((t) => ({ ...t, thumb: inline(200 + i) })), status: 'published', publishedVersion: 1, publishedAt: '2026-10-01T08:00:00.000Z' });
  put(`scenes/${id}@2.json`, { ...doc, status: 'published', publishedVersion: 2, publishedAt: at });
  snapshots[id] = [1, 2].map((v) => readFileSync(path.join(DATA, 'scenes', `${id}@${v}.json`)));
  if (i !== 0) scan(doc.splat.variants.high.assetId);
});
put('scenes/example-hotel-draft.json', { ...space('example-hotel-draft', 'example-hotel', 50), status: 'draft' });
scan('ast_examplehoteldraft');
put('scenes/example-stupa-main.json', { ...space('example-stupa-main', 'example-stupa', 60), status: 'published', publishedVersion: 1, publishedAt: '2026-11-02T08:00:00.000Z' });
put('scenes/example-stupa-main@1.json', { ...space('example-stupa-main', 'example-stupa', 60), status: 'published', publishedVersion: 1, publishedAt: '2026-11-02T08:00:00.000Z' });
scan('ast_examplestupamain');

let server, BASE, cookie = '';
const freePort = () => new Promise((resolve) => {
  const probe = http.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const api = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, headers: res.headers };
};

before(async () => {
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: {
      ...process.env, DOTENV_CONFIG_PATH: path.join(DATA, '.no-env'), NODE_ENV: 'development', PORT: String(port),
      DATA_DIR: DATA, ASSET_DIR: path.join(DATA, 'assets'), ASSET_DRIVER: 'local', DOCUMENT_STORE: 'files', DATABASE_URL: '',
      SESSION_SECRET: 'test-secret', EDITOR_PASSWORD: 'test-pass', EMBED_TOKEN_SECRET: 'test-embed-secret',
      RESEND_API_KEY: '', ANTHROPIC_API_KEY: '', SMS_TOKEN: '', WHATSAPP_TOKEN: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start')), 10000);
    server.stdout.on('data', (d) => { if (/listening/.test(d)) { clearTimeout(t); resolve(); } });
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});
after(() => { server?.kill(); rmSync(DATA, { recursive: true, force: true }); });

test('the public gallery shows every legacy picture, by project, without republishing', async () => {
  const list = (await api('GET', '/api/gallery/projects')).json;
  const h = list.find((p) => p.id === 'example-hotel');
  assert.ok(h, 'the hotel is listed');
  assert.deepEqual(h.spaces.map((s) => s.id), hotel, 'all eight published spaces, oldest first; the draft is not public');
  assert.deepEqual(h.spaces.map((s) => s.pending), [true, false, false, false, false, false, false, false], 'only the space whose scan is missing is coming soon');
  // the cover: the first space visitors can open that has a picture (never the one still coming)
  assert.equal(h.cover, '/api/gallery/example-hotel-1/thumb.jpg?v=2');
  assert.equal(h.coverPos, null, 'no focal point without a chosen cover');
  assert.equal(h.spaces[3].thumb, null, 'a space with no camera track has no picture, and says so');
  assert.equal(h.spaces[0].thumb, '/api/gallery/example-hotel-0/thumb.jpg?v=2', 'a missing scan is not a missing picture');
  const s = list.find((p) => p.id === 'example-stupa');
  assert.equal(s.cover, '/api/gallery/example-stupa-main/thumb.jpg?v=1');
  assert.deepEqual(s.spaces.map((x) => x.id), ['example-stupa-main']);
  // an older studio or tours page reads the same fields it always did
  for (const key of ['id', 'title', 'line', 'kind', 'status', 'cover', 'formats', 'updatedAt', 'spaces', 'address']) assert.ok(key in h, `projects list keeps "${key}"`);
});

test('each legacy picture is served as the image it is, from the live version, on the gallery list too', async () => {
  for (const [i, id] of hotel.entries()) {
    const res = await fetch(`${BASE}/api/gallery/${id}/thumb.jpg?v=2`);
    if (i === 3) { assert.equal(res.status, 404); continue; }
    assert.equal(res.status, 200, id);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), jpeg(10 + i), `${id}: version 2's picture, not version 1's`);
  }
  const flat = (await api('GET', '/api/gallery')).json;
  const old = ['id', 'title', 'tagline', 'publishedAt', 'version', 'trackCount', 'thumb', 'propertyId', 'night', 'format', 'scan'];
  for (const g of flat.filter((x) => x.propertyId === 'example-hotel')) for (const key of old) assert.ok(key in g, `gallery item keeps "${key}"`);
  assert.equal(flat.find((g) => g.id === 'example-hotel-2').thumb, '/api/gallery/example-hotel-2/thumb.jpg?v=2');
  const hub = (await api('GET', '/api/gallery?property=example-hotel')).json;
  assert.equal(hub.length, 8);
  assert.equal(hub.find((g) => g.id === 'example-hotel-0').pending, true);
});

test('a legacy tour opens: its view pictures as links, unknown fields kept, its scan readable with no catalog record', async () => {
  const pub = (await api('GET', '/api/scenes/example-hotel-2/published')).json;
  assert.equal(pub.tracks[0].thumb, '/api/scenes/example-hotel-2/published/thumbs/vp-1.jpg?v=2');
  assert.deepEqual(Buffer.from(await (await fetch(BASE + pub.tracks[0].thumb)).arrayBuffer()), jpeg(12));
  assert.deepEqual(pub.legacyField, { keep: true });
  assert.ok(!('ownerId' in pub));
  const file = await fetch(`${BASE}/api/assets/ast_examplehotel2/scan.lcc2`);
  assert.equal(file.status, 200, 'a published legacy scan, uploaded before the catalog, still streams');
  assert.equal((await fetch(`${BASE}/api/assets/ast_examplehoteldraft/scan.lcc2`)).status, 404, 'a draft-only scan stays private');
  assert.equal((await fetch(`${BASE}/api/scenes/example-hotel-draft/published`)).status, 404);
});

test('opening, saving and publishing a legacy space keeps its fields and never touches old snapshots', async () => {
  const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'test-pass' }) });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const listed = (await api('GET', '/api/scenes')).json.find((s) => s.id === 'example-hotel-2');
  assert.equal(listed.thumb, null, 'no chosen picture in an old draft: the studio falls back to the published one');
  const draft = await api('GET', '/api/scenes/example-hotel-2');
  assert.equal(draft.status, 200);
  assert.deepEqual(draft.json.legacyField, { keep: true });
  assert.equal(draft.json.tracks[0].thumb, inline(12), 'the studio still gets the inline picture it saves back');
  const saved = await api('PUT', '/api/scenes/example-hotel-2', draft.json);
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const stored = JSON.parse(readFileSync(path.join(DATA, 'scenes', 'example-hotel-2.json'), 'utf8'));
  assert.deepEqual(stored.legacyField, { keep: true }, 'an unknown field survives a save');
  assert.equal(stored.thumb, undefined, 'saving adds no picture of its own');
  assert.equal(stored.tracks[0].thumb, inline(12));
  const published = await api('POST', '/api/scenes/example-hotel-2/publish');
  assert.equal(published.status, 200);
  assert.equal(published.json.version, 3);
  for (const [id, [v1, v2]] of Object.entries(snapshots)) {
    assert.deepEqual(readFileSync(path.join(DATA, 'scenes', `${id}@1.json`)), v1, `${id}@1 unchanged`);
    assert.deepEqual(readFileSync(path.join(DATA, 'scenes', `${id}@2.json`)), v2, `${id}@2 unchanged`);
  }
  assert.deepEqual(Buffer.from(await (await fetch(`${BASE}/api/gallery/example-hotel-2/thumb.jpg?v=3`)).arrayBuffer()), jpeg(12));
  // a project setting saved through today's API keeps what it doesn't know
  assert.equal((await api('PUT', '/api/properties/example-hotel/status', { status: 'delivered' })).status, 200);
  const project = JSON.parse(readFileSync(path.join(DATA, 'properties', 'example-hotel.json'), 'utf8'));
  assert.equal(project.legacyNote, 'kept as it is');
  assert.equal(project.id, 'example-hotel');
});
