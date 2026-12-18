import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

// upload.ts imports without extensions, as Next resolves them (same hook as studio-drafts.test.mjs)
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.includes('/src/')) {
    const ts = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(ts)) return next(ts.href, context);
  }
  return next(specifier, context);
} });
const { uploadAudio, uploadVariant, storeInProject, rememberedUpload, uploadFingerprint } = await import('../src/features/studio/upload.ts');

/** A fake API holding staged bytes per upload, driving the studio's real upload code. Finalize
 *  runs as a job (routes/assets.js): POST answers 202, GET reports it until ready or failed. */
function fakeApi(t) {
  const uploads = new Map(), log = [], bodies = [], jobs = new Map();
  let next = 0, finalizeStatus = 200;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { pathname, searchParams } = new URL(String(url), 'http://studio.test');
    const method = options.method ?? 'GET';
    log.push(`${method} ${pathname}`);
    if (method === 'POST' && pathname === '/api/assets') { const id = `ast_fake${++next}`; uploads.set(id, 0); return json({ assetId: id }); }
    const id = pathname.split('/')[3];
    if (!uploads.has(id)) return json({ error: 'This upload is no longer available. Start the upload again.' }, 404);
    if (pathname.endsWith('/files')) return json({ relPath: JSON.parse(options.body).relPath, bytesReceived: uploads.get(id) });
    if (pathname.endsWith('/files/chunk')) {
      if (Number(searchParams.get('offset')) !== uploads.get(id)) return json({ bytesReceived: uploads.get(id) }, 409);
      uploads.set(id, uploads.get(id) + options.body.size);
      return json({ bytesReceived: uploads.get(id) });
    }
    if (pathname.endsWith('/finalize') && method === 'POST') {
      const body = JSON.parse(options.body || '{}');
      bodies.push(body);
      jobs.set(id, { polls: 0, hold: body.hold === true });
      return json({ assetId: id, status: 'processing' }, 202);
    }
    if (pathname.endsWith('/finalize')) {
      const job = jobs.get(id);
      if (++job.polls < 2) return json({ assetId: id, status: 'processing' });
      if (finalizeStatus !== 200) return json({ assetId: id, status: 'failed', code: finalizeStatus, error: finalizeStatus >= 500 ? 'Storage upload failed (ServiceUnavailable).' : 'That isn’t really an .m4a file.' });
      if (job.hold) return json({ assetId: id, status: 'validated', result: { assetId: id, bytes: 2000, fileCount: 2, meta: 'Lobby.lcc2', splatCount: 1234, bbox: null } });
      uploads.delete(id);
      return json({ assetId: id, status: 'ready', result: { assetId: id, file: 'narration.m4a', meta: 'Lobby.lcc2', splatCount: 1234, floorPlan: null } });
    }
    return json({ error: 'unexpected' }, 500);
  });
  return { uploads, log, bodies, failFinalize: (status) => { finalizeStatus = status; } };
}

test('an upload picked again after a reload resumes, retries finalize, and restarts when the server removed it', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  t.after(() => { delete globalThis.localStorage; });
  const api = fakeApi(t);
  const file = new File([new Uint8Array(300_000).fill(5)], 'narration.m4a', { lastModified: 1_700_000_000_000 });
  const print = await uploadFingerprint([{ relPath: 'narration.m4a', file }]);

  api.failFinalize(502);
  await assert.rejects(uploadAudio(file, () => {}), /ServiceUnavailable/);
  assert.equal(rememberedUpload(print), 'ast_fake1', 'a failed finalize keeps the upload to resume');

  api.failFinalize(200);
  const sent = [];
  api.log.length = 0;
  assert.equal(await uploadAudio(file, p => p.phase !== 'processing' && sent.push(p.bytesSent)), 'asset://ast_fake1/narration.m4a');
  assert.ok(!api.log.includes('POST /api/assets'), 'no new upload is created');
  assert.ok(!api.log.some(l => l.endsWith('/files/chunk')), 'no byte is sent twice');
  assert.deepEqual(sent, [300_000]);
  assert.equal(rememberedUpload(print), null, 'a finished upload is forgotten');

  api.failFinalize(502);
  await assert.rejects(uploadAudio(file, () => {}));
  api.uploads.delete(rememberedUpload(print)); // removed on the server (Storage → idle uploads)
  api.failFinalize(200);
  assert.equal(await uploadAudio(file, () => {}), 'asset://ast_fake3/narration.m4a', 'a removed upload starts afresh');

  const changed = new File([new Uint8Array(300_000).fill(5)], 'narration.m4a', { lastModified: 1_700_000_999_000 });
  assert.notEqual(await uploadFingerprint([{ relPath: 'narration.m4a', file: changed }]), print, 'an edited file never resumes old bytes');
});

test('finalize is a job: progress says "processing", a failed job throws its own code, 4xx forgets the upload and 5xx keeps it', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  t.after(() => { delete globalThis.localStorage; });
  t.mock.method(globalThis, 'setTimeout', (fn) => { fn(); return 0; }); // no real waits between polls
  const api = fakeApi(t);
  const file = new File([new Uint8Array(1000).fill(7)], 'voice.m4a', { lastModified: 1_700_000_100_000 });
  const print = await uploadFingerprint([{ relPath: 'voice.m4a', file }]);

  api.failFinalize(503);
  await assert.rejects(uploadAudio(file, () => {}), (e) => e.status === 503 && /ServiceUnavailable/.test(e.message));
  assert.ok(rememberedUpload(print), 'a storage failure keeps the upload to finish later');
  api.failFinalize(400);
  await assert.rejects(uploadAudio(file, () => {}), (e) => e.status === 400);
  assert.equal(rememberedUpload(print), null, 'a refused upload is forgotten');

  api.failFinalize(200);
  const phases = [];
  await uploadAudio(file, (p) => phases.push(p.phase ?? 'uploading'));
  assert.ok(phases.includes('uploading') && phases.at(-1) === 'processing', phases.join());
});

test('pausing while finalization runs recovers the ready asset without creating or sending it again', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  t.after(() => { delete globalThis.localStorage; });
  t.mock.method(globalThis, 'setTimeout', (fn) => { fn(); return 0; });
  const api = fakeApi(t);
  const files = [
    { relPath: 'Lobby.lcc2', file: new File(['{}'], 'Lobby.lcc2') },
    { relPath: 'data/0.bin', file: new File(['bytes'], '0.bin') }
  ];
  const controller = new AbortController();
  await assert.rejects(uploadVariant(files, (p) => {
    if (p.phase === 'processing') controller.abort();
  }, { signal: controller.signal }), { name: 'AbortError' });

  const id = rememberedUpload(await uploadFingerprint(files));
  assert.equal(id, 'ast_fake1');
  const sent = [];
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const { pathname } = new URL(String(url));
    sent.push([options.method ?? 'GET', pathname]);
    if (pathname.endsWith('/files')) return json({ error: 'Staging has been removed.' }, 404);
    if (pathname.endsWith('/finalize')) return json({ status: 'ready', result: { assetId: id } });
    return json({ error: 'Unexpected request.' }, 500);
  });
  assert.equal((await uploadVariant(files, () => {})).assetId, id);
  assert.deepEqual(sent, [
    ['POST', '/api/assets/ast_fake1/files'],
    ['GET', '/api/assets/ast_fake1/finalize'],
    ['POST', '/api/assets/ast_fake1/finalize']
  ]);
  assert.equal(rememberedUpload(await uploadFingerprint(files)), null);
  assert.equal(api.log.filter((entry) => entry === 'POST /api/assets').length, 1);
});

test('New project dialog: a held upload is only checked, then storeInProject files it in the project', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  t.after(() => { delete globalThis.localStorage; });
  t.mock.method(globalThis, 'setTimeout', (fn) => { fn(); return 0; });
  const api = fakeApi(t);
  const files = [
    { relPath: 'Lobby/Lobby.lcc2', file: new File(['{}'], 'Lobby.lcc2', { lastModified: 1_700_000_200_000 }) },
    { relPath: 'Lobby/data/0.bin', file: new File([new Uint8Array(1998)], '0.bin', { lastModified: 1_700_000_200_000 }) }
  ];
  const posted = [];
  const fetchMock = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (options.method === 'POST' && String(url).endsWith('/api/assets')) posted.push(JSON.parse(options.body));
    return fetchMock(url, options);
  });
  const held = await uploadVariant(files, () => {}, { hold: true, project: 'should-be-ignored' });
  assert.equal(posted.at(-1).property, undefined, 'no project when the upload starts');
  assert.deepEqual(api.bodies.at(-1), { hold: true }, 'checked only, no project');
  assert.equal(held.splatCount, 1234, 'the dialog can show what was found before Create');
  assert.ok(rememberedUpload(await uploadFingerprint(files)), 'still resumable until it is stored');

  const stored = await storeInProject(held, 'hotel-yak-yeti');
  assert.deepEqual(api.bodies.at(-1), { property: 'hotel-yak-yeti' }, 'stored into the project made for it');
  assert.equal(stored.assetId, held.assetId);
  assert.equal(stored.meta, 'Lobby.lcc2');
});

test('a file the server cannot take is left out and listed, not a failed upload', async t => {
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  t.after(() => { delete globalThis.localStorage; });
  t.mock.method(globalThis, 'setTimeout', (fn) => { fn(); return 0; });
  const api = fakeApi(t);
  const at = { lastModified: 1_700_000_300_000 };
  const files = [
    { relPath: 'Garden/Garden.lcc2', file: new File(['{}'], 'Garden.lcc2', at) },
    { relPath: 'Garden/data/0.bin', file: new File([new Uint8Array(1998)], '0.bin', at) },
    { relPath: 'Garden/info/poses.json', file: new File([], 'poses.json', at) }, // Lixel Studio, no path recorded
    { relPath: 'Garden/notes?.txt', file: new File(['x'], 'notes?.txt', at) }
  ];
  const posted = [];
  const fetchMock = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (options.method === 'POST' && String(url).endsWith('/api/assets')) posted.push(JSON.parse(options.body));
    return fetchMock(url, options);
  });
  const held = await uploadVariant(files, () => {}, { hold: true });
  assert.deepEqual(posted.at(-1).files.map((f) => f.relPath), ['Garden/Garden.lcc2', 'Garden/data/0.bin']);
  const left = ['Garden/info/poses.json (empty)', 'Garden/notes?.txt (name not allowed)'];
  assert.deepEqual(held.skipped, left);
  assert.deepEqual((await storeInProject(held, 'mantra')).skipped, left, 'still listed once stored');

  api.failFinalize(400); // the server's export check: the scan needed one of them
  await assert.rejects(uploadVariant([files[0], { ...files[1], relPath: 'Garden/data/1.bin' }, files[2]], () => {}),
    /Left out: Garden\/info\/poses\.json \(empty\)\./);
});
