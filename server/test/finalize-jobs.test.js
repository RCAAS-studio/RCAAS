/**
 * Background finalize (2026-11-27) and the New project dialog's first scan, against a fake R2
 * bucket whose uploads can be held open or failed: finalize answers before the copy ends, the
 * job goes processing → ready (or failed, with its error), repeats never duplicate objects, a
 * restart mid-copy fails safely and can be finished, and a checked upload is stored under the
 * project made after it. Older (legacy-folder) assets stay readable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startFakeS3 } from './fakeS3.js';

const BUCKET = { bucket: 'rcaas-assets', accessKeyId: 'jobs-key', secretAccessKey: 'jobs-secret' };
const SECRET = randomBytes(32).toString('hex');
const chunk = Buffer.from('A complete test scan chunk');
const scan = [['scan.lcc2', Buffer.from(JSON.stringify({ totalSplats: 1234, root: { splatFiles: ['a.bin', 'b.bin', 'c.bin'] } }))], ['a.bin', chunk], ['b.bin', chunk], ['c.bin', chunk]];
const freePort = () => new Promise((resolve) => { const p = http.createServer().listen(0, '127.0.0.1', () => { const { port } = p.address(); p.close(() => resolve(port)); }); });
const until = async (check, what) => {
  for (let i = 0; i < 500; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error(`timed out waiting for ${what}`);
};

/** A bucket whose PUTs can be held (`gate.close()`), failed (`outage`), and counted per key. */
async function bucket() {
  let release = null, outage = false;
  const puts = new Map();
  let putArrived = () => {};
  const s3 = await startFakeS3({
    ...BUCKET,
    holdRequest: async (method, key) => {
      if (method !== 'PUT') return;
      putArrived();
      if (release) await release.promise;
      if (!outage) puts.set(key, (puts.get(key) ?? 0) + 1);
    },
    failRequest: (method) => outage && method === 'PUT'
  });
  return {
    s3, puts,
    close() { let open; const promise = new Promise((r) => { open = r; }); release = { promise, open }; },
    open() { release?.open(); release = null; },
    nextPut: () => new Promise((r) => { putArrived = r; }),
    set outage(v) { outage = v; },
    keysOf: (id) => [...s3.objects.keys()].filter((k) => k.includes(`/${id}/`)).sort()
  };
}

/** One API process on `data`; stop() kills it like a crash would. */
async function api(t, data, cloud) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let output = '';
  const server = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
    env: { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: data, ASSET_DIR: path.join(data, 'assets'), ASSET_DRIVER: 's3', DATABASE_URL: '', DATABASE_CA_FILE: '',
      SESSION_SECRET: SECRET, EMBED_TOKEN_SECRET: SECRET, EDITOR_PASSWORD: SECRET, SHARED_TEAM_LOGIN: '0',
      CLIENT_ORIGIN: 'https://example.test', STUDIO_URL: '', TOURS_URL: '', SITES_DOMAIN: '', AUTH_RATE_MAX: '100',
      RESEND_API_KEY: '', SMS_TOKEN: '', WHATSAPP_TOKEN: '', ANTHROPIC_API_KEY: '',
      S3_ENDPOINT: cloud.s3.url, S3_BUCKET: BUCKET.bucket, S3_REGION: 'auto', S3_PREFIX: 'assets/',
      S3_ACCESS_KEY_ID: BUCKET.accessKeyId, S3_SECRET_ACCESS_KEY: BUCKET.secretAccessKey },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', (d) => { output += d; }); server.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((resolve) => server.once('exit', resolve));
  const stop = async () => { if (server.exitCode === null) server.kill('SIGKILL'); await exited; };
  t.after(stop);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`API startup timeout: ${output}`)), 10000);
    server.stdout.on('data', (d) => { if (/listening/.test(d)) { clearTimeout(timer); resolve(); } });
    server.once('exit', (code) => { clearTimeout(timer); reject(Error(`API exited ${code}: ${output}`)); });
  });
  const request = async (method, url, body, cookie = '') => {
    const raw = Buffer.isBuffer(body);
    const res = await fetch(base + url, { method, headers: { Cookie: cookie, 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const read = async (id, file, cookie) => { const r = await fetch(`${base}/api/assets/${id}/${file}`, { headers: { Cookie: cookie } }); return { status: r.status, text: await r.text() }; };
  return { request, read, stop };
}

async function setup(t) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'rcaas-jobs-'));
  const cloud = await bucket();
  t.after(async () => { cloud.open(); await cloud.s3.close(); await rm(data, { recursive: true, force: true }); });
  const server = await api(t, data, cloud);
  const signup = await server.request('POST', '/api/auth/signup', { name: 'Jobs', email: `jobs-${randomBytes(4).toString('hex')}@example.test`, password: 'Fixture account password', accessCode: SECRET });
  assert.equal(signup.status, 201);
  return { data, cloud, server, cookie: signup.cookie, userId: signup.json.user.id };
}

/** Start an upload and send every file; finalize is the caller's. */
async function stage({ server, cookie }, body = {}) {
  const created = await server.request('POST', '/api/assets', { files: scan.map(([relPath, bytes]) => ({ relPath, bytes: bytes.length })), ...body }, cookie);
  assert.equal(created.status, 200, JSON.stringify(created.json));
  const id = created.json.assetId;
  for (const [file, bytes] of scan) assert.equal((await server.request('PUT', `/api/assets/${id}/files/chunk?relPath=${file}&offset=0`, bytes, cookie)).status, 200);
  return id;
}
const status = ({ server, cookie }, id) => server.request('GET', `/api/assets/${id}/finalize`, undefined, cookie);
const settled = (f, id, not = 'processing') => until(async () => { const v = (await status(f, id)).json; return v.status !== not && v; }, `job ${id} to leave ${not}`);
const recordOf = async (data, id) => JSON.parse(await readFile(path.join(data, 'asset-records', `${id}.json`), 'utf8'));

test('finalize answers before the copy to storage ends; processing → ready; unreadable until ready; repeats add nothing', async (t) => {
  const f = await setup(t);
  const id = await stage(f);
  f.cloud.close();
  const firstPut = f.cloud.nextPut();
  const started = await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie);
  assert.equal(started.status, 202);
  assert.deepEqual(started.json, { assetId: id, status: 'processing' });
  await firstPut; // the copy has begun and is held open: the answer above came before it ended
  assert.equal((await status(f, id)).json.status, 'processing');
  assert.equal((await f.server.read(id, 'a.bin', f.cookie)).status, 404, 'not readable while it is still being stored');
  // asked again meanwhile: the same job, answered at once (not queued behind the copy)
  assert.deepEqual((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie)).json, { assetId: id, status: 'processing' });
  assert.equal((await f.server.request('POST', `/api/assets/${id}/files`, { relPath: 'a.bin' }, f.cookie)).status, 409, 'resume checks are refused, not left waiting');

  f.cloud.open();
  const done = await settled(f, id);
  assert.equal(done.status, 'ready');
  assert.equal(done.result.meta, 'scan.lcc2');
  assert.equal(done.result.splatCount, 1234);
  assert.equal(done.result.fileCount, 4);
  assert.equal((await f.server.read(id, 'a.bin', f.cookie)).text, chunk.toString());

  const putsBefore = [...f.cloud.puts.values()].reduce((a, b) => a + b, 0);
  const again = await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie);
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, done, 'finalize after it finished gives the same answer');
  assert.equal([...f.cloud.puts.values()].reduce((a, b) => a + b, 0), putsBefore, 'and stores nothing again');
  assert.deepEqual(f.cloud.keysOf(id), ['assets/' + id + '/a.bin', 'assets/' + id + '/b.bin', 'assets/' + id + '/c.bin', 'assets/' + id + '/scan.lcc2'].sort());
  for (const key of f.cloud.keysOf(id)) assert.equal(f.cloud.puts.get(key), 1, `${key} stored once`);
});

test('a failed copy reports its error; finishing again retries from staging with no duplicate objects', async (t) => {
  const f = await setup(t);
  const id = await stage(f);
  f.cloud.outage = true;
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie)).status, 202);
  const failed = await settled(f, id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.code, 502);
  assert.equal(failed.retry, true);
  assert.match(failed.error, /Storage upload failed \(ServiceUnavailable\)/);
  assert.equal((await f.server.read(id, 'a.bin', f.cookie)).status, 404);
  assert.equal((await recordOf(f.data, id)).status, 'staging', 'never marked ready');

  f.cloud.outage = false;
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie)).status, 202);
  assert.equal((await settled(f, id)).status, 'ready');
  assert.equal(f.cloud.keysOf(id).length, 4, 'the same four objects, no extras');
  assert.equal((await f.server.read(id, 'c.bin', f.cookie)).text, chunk.toString());
});

test('a restart mid-copy fails safely (not ready, says why) and finishing again completes it', async (t) => {
  const f = await setup(t);
  const id = await stage(f);
  f.cloud.close();
  const firstPut = f.cloud.nextPut();
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie)).status, 202);
  await firstPut;
  await f.server.stop(); // the process dies mid-copy
  f.cloud.open();

  const fresh = await api(t, f.data, f.cloud);
  const g = { ...f, server: fresh };
  const view = (await status(g, id)).json;
  assert.equal(view.status, 'failed');
  assert.equal(view.code, 503);
  assert.equal(view.retry, true);
  assert.match(view.error, /server restarted/);
  assert.equal((await recordOf(f.data, id)).status, 'staging');
  assert.equal((await fresh.read(id, 'a.bin', f.cookie)).status, 404, 'a half-copied asset is never readable');

  assert.equal((await fresh.request('POST', `/api/assets/${id}/finalize?async=1`, {}, f.cookie)).status, 202);
  assert.equal((await settled(g, id)).status, 'ready');
  assert.equal(f.cloud.keysOf(id).length, 4);
  assert.equal((await fresh.read(id, 'b.bin', f.cookie)).text, chunk.toString());
});

test('New project: the first scan is checked before the project exists, then stored under its prefix', async (t) => {
  const f = await setup(t);
  const id = await stage(f); // no project yet
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, { hold: true }, f.cookie)).status, 202);
  const checked = await settled(f, id);
  assert.equal(checked.status, 'validated');
  assert.equal(checked.result.splatCount, 1234, 'the dialog shows what it found before Create');
  assert.deepEqual(f.cloud.keysOf(id), [], 'nothing stored yet');
  assert.equal((await f.server.read(id, 'a.bin', f.cookie)).status, 404);
  // checking again is the same answer, no new job
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, { hold: true }, f.cookie)).json.status, 'validated');

  // project creation fails: the upload stays checked and unfiled
  assert.equal((await f.server.request('POST', '/api/properties', { title: 'Annapurna Lodge & Spa' }, f.cookie)).status, 201);
  assert.equal((await f.server.request('POST', '/api/properties', { title: '   ' }, f.cookie)).status, 400);
  assert.equal((await recordOf(f.data, id)).storagePrefix, undefined, 'no project folder from a failed Create');
  assert.deepEqual(f.cloud.keysOf(id), []);

  const made = await f.server.request('POST', '/api/properties', { title: 'Hotel Yak & Yeti' }, f.cookie);
  assert.equal(made.json.storagePrefix, 'hotel-yak-yeti');
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, { property: made.json.id }, f.cookie)).status, 202);
  const stored = await settled(f, id);
  assert.equal(stored.status, 'ready');
  assert.equal(stored.result.splatCount, 1234);
  assert.deepEqual(f.cloud.keysOf(id), ['a.bin', 'b.bin', 'c.bin', 'scan.lcc2'].map((n) => `hotel-yak-yeti/assets/${id}/${n}`), 'under the project prefix, nothing in assets/');
  assert.equal((await recordOf(f.data, id)).storagePrefix, 'hotel-yak-yeti');
  assert.equal((await f.server.read(id, 'scan.lcc2', f.cookie)).status, 200);

  // a retried association is the same answer, stores nothing more, and never changes the prefix
  const puts = f.cloud.puts.size;
  const retried = await f.server.request('POST', `/api/assets/${id}/finalize?async=1`, { property: made.json.id }, f.cookie);
  assert.equal(retried.status, 200);
  assert.equal(retried.json.status, 'ready');
  assert.equal(f.cloud.puts.size, puts);
  const projects = (await f.server.request('GET', '/api/properties', undefined, f.cookie)).json;
  assert.equal(projects.find((p) => p.id === made.json.id).storagePrefix, 'hotel-yak-yeti', 'the project prefix is never regenerated');

  // a second checked upload: once filed (and storing) under one project, another can't take it
  const other = await stage(f);
  assert.equal((await f.server.request('POST', `/api/assets/${other}/finalize?async=1`, { hold: true }, f.cookie)).status, 202);
  await settled(f, other);
  f.cloud.close();
  const firstPut = f.cloud.nextPut();
  assert.equal((await f.server.request('POST', `/api/assets/${other}/finalize?async=1`, { property: made.json.id }, f.cookie)).status, 202);
  await firstPut;
  const lodge = projects.find((p) => p.title === 'Annapurna Lodge & Spa').id;
  assert.equal((await f.server.request('POST', `/api/assets/${other}/finalize?async=1`, { property: lodge }, f.cookie)).status, 409);
  f.cloud.open();
  assert.equal((await settled(f, other)).status, 'ready');
  assert.ok(f.cloud.keysOf(other).every((k) => k.startsWith('hotel-yak-yeti/assets/')));
  assert.equal((await recordOf(f.data, other)).storagePrefix, 'hotel-yak-yeti');

  // an upload already stored (or begun) in the legacy folder is never moved to a project
  const loose = await stage(f);
  f.cloud.outage = true;
  await f.server.request('POST', `/api/assets/${loose}/finalize?async=1`, {}, f.cookie);
  assert.equal((await settled(f, loose)).status, 'failed');
  f.cloud.outage = false;
  assert.equal((await f.server.request('POST', `/api/assets/${loose}/finalize?async=1`, { property: made.json.id }, f.cookie)).status, 409);
  assert.equal((await recordOf(f.data, loose)).storagePrefix, undefined);
  // and nobody files into a project they can't see
  const held = await stage(f);
  await f.server.request('POST', `/api/assets/${held}/finalize?async=1`, { hold: true }, f.cookie);
  await settled(f, held);
  assert.equal((await f.server.request('POST', `/api/assets/${held}/finalize?async=1`, { property: 'no-such-project' }, f.cookie)).status, 404);
});

test('legacy assets (assets/<id>/ in the bucket, no project) stay readable', async (t) => {
  const f = await setup(t);
  const id = 'ast_legacy000001';
  f.cloud.s3.objects.set(`assets/${id}/old.lcc2`, { body: Buffer.from('legacy bytes'), type: 'application/octet-stream' });
  await mkdir(path.join(f.data, 'asset-records'), { recursive: true });
  await writeFile(path.join(f.data, 'asset-records', `${id}.json`), JSON.stringify({ version: 1, assetId: id, ownerId: f.userId, createdAt: '2026-10-01T00:00:00.000Z', status: 'ready', files: {} }));
  const read = await f.server.read(id, 'old.lcc2', f.cookie);
  assert.equal(read.status, 200);
  assert.equal(read.text, 'legacy bytes');
  assert.equal((await f.server.read(id, 'missing.lcc2', f.cookie)).status, 404);
  assert.equal((await status(f, id)).json.status, 'ready');
});

test('a studio page from before background finalize (no ?async=1) gets the finished result, then saves its space', async (t) => {
  const f = await setup(t);
  const id = await stage(f);
  const fin = await f.server.request('POST', `/api/assets/${id}/finalize`, {}, f.cookie);
  assert.equal(fin.status, 200, JSON.stringify(fin.json));
  assert.equal(fin.json.status, undefined, 'the result itself, not a job view');
  assert.equal(fin.json.bytes, chunk.length * 3 + scan[0][1].length, 'bytes, so no "NaN GB"');
  assert.equal(fin.json.meta, 'scan.lcc2');
  const doc = { id: 'old-page-lobby', title: 'Lobby', splat: { format: 'lcc2', variants: { high: { assetId: id, meta: fin.json.meta, bytes: fin.json.bytes } } }, viewpoints: [], hotspots: [] };
  const saved = await f.server.request('PUT', '/api/scenes/old-page-lobby', doc, f.cookie);
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal((await f.server.request('POST', `/api/assets/${id}/finalize`, {}, f.cookie)).json.meta, 'scan.lcc2', 'asked again: the same result');
});
