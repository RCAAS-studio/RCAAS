// The postbuild gate that refuses a build with missing chunks (production, 18 December 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { missingFiles, runtimeChunks } from '../scripts/check-build.mjs';

test('a chunk named by a page, a client manifest or the runtime table but absent on disk is reported', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-build-'));
  const put = (rel, text = '') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); return path.join(root, rel); };
  put('static/chunks/1605-aa.js'); put('static/chunks/app/s/[property]/page-bb.js'); put('static/chunks/150.cc.js');
  const page = put('server/app/login.html', '<script src="/_next/static/chunks/1605-aa.js"></script><script src="/_next/static/chunks/3794-dd.js"></script>');
  const manifest = put('server/app/s/[property]/page_client-reference-manifest.js', '"static/chunks/app/s/%5Bproperty%5D/page-bb.js"');
  const runtime = put('static/chunks/webpack-ee.js', 'b.u=e=>9406===e?"static/chunks/9406-ff.js":"static/chunks/"+(({4936:"named"})[e]||e)+"."+({150:"cc",4936:"9a"})[e]+".js",b.miniCssF=0');
  assert.deepEqual(runtimeChunks(fs.readFileSync(runtime, 'utf8')), ['static/chunks/9406-ff.js', 'static/chunks/150.cc.js', 'static/chunks/named.9a.js']);
  assert.deepEqual(missingFiles(root, [page, manifest, runtime]), {
    checked: 6,
    missing: ['static/chunks/3794-dd.js', 'static/chunks/9406-ff.js', 'static/chunks/named.9a.js']
  });
});
