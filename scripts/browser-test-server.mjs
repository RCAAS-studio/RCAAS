/** Start an isolated Next checkout with test-only routes, never a production fixture route. */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const root = process.cwd();
const port = process.env.RCAAS_BROWSER_FIXTURE_PORT || '3471';
const base = `http://127.0.0.1:${port}`;
const qa = path.resolve(root, 'qa-bug-hunt');
mkdirSync(qa, { recursive: true });
const scratch = mkdtempSync(path.join(qa, '.browser-fixture-'));
if (!scratch.startsWith(qa + path.sep)) throw new Error('Browser fixture must stay inside workspace QA storage');
for (const name of ['src', 'public', 'package.json', 'next.config.mts', 'tsconfig.json', 'next-env.d.ts']) {
  if (existsSync(path.join(root, name))) cpSync(path.join(root, name), path.join(scratch, name), { recursive: true });
}
symlinkSync(path.join(root, 'node_modules'), path.join(scratch, 'node_modules'), 'junction');
const fixture = path.join(scratch, 'src/app/browser-fixtures/studio');
mkdirSync(fixture, { recursive: true });
cpSync(path.join(root, 'test/browser/fixtures/StudioFixture.tsx'), path.join(fixture, 'page.tsx'));
const viewerFixture = path.join(scratch, 'src/app/browser-fixtures/viewer');
mkdirSync(viewerFixture, { recursive: true });
cpSync(path.join(root, 'test/browser/fixtures/ViewerFixture.tsx'), path.join(viewerFixture, 'ViewerFixture.tsx'));
// Client only, as the real tour and studio load the scene: the XGRIDS SDK reads `window` when imported.
writeFileSync(path.join(viewerFixture, 'page.tsx'), "'use client';\nimport dynamic from 'next/dynamic';\nexport default dynamic(() => import('./ViewerFixture'), { ssr: false });\n");
const gateFixture = path.join(scratch, 'src/app/browser-fixtures/tour-gate');
mkdirSync(gateFixture, { recursive: true });
cpSync(path.join(root, 'test/browser/fixtures/TourGateFixture.tsx'), path.join(gateFixture, 'TourGateFixture.tsx'));
writeFileSync(path.join(gateFixture, 'page.tsx'), "'use client';\nimport dynamic from 'next/dynamic';\nexport default dynamic(() => import('./TourGateFixture'), { ssr: false });\n");
writeFileSync(path.join(qa, 'browser-fixture-location.txt'), scratch);

// Server-rendered public pages need a synthetic API as well as the browser's route mocks.
const synthetic = JSON.parse(readFileSync(path.join(root, 'test/browser/fixtures/client-site.json'), 'utf8'));
const publicSite = { ...synthetic, site: { ...synthetic.site, booking: null, stays: null } };
const projects = [
  { id: 'synthetic-hotel', title: 'Synthetic hotel', line: 'A hotel example', kind: 'hotel', cover: null, formats: { lcc2: 1 }, updatedAt: '2026-12-01T00:00:00Z', spaces: [{ id: 'lobby', title: 'Lobby', format: 'lcc2', pending: false }, { id: 'roof', title: 'Roof', format: 'lcc2', pending: true }] },
  { id: 'synthetic-campus', title: 'Synthetic campus', kind: 'college', cover: null, formats: { lcc2: 1 }, spaces: [{ id: 'lab', title: 'Science lab', format: 'lcc2', pending: false }] },
  { id: 'synthetic-pending', title: 'Synthetic pending', cover: null, formats: { lcc2: 1 }, spaces: [{ id: 'hall', title: 'Future hall', format: 'lcc2', pending: true }] },
];
const api = createServer((req, res) => {
  // one project's page (/t/synthetic-hotel): its theme, then its published spaces
  const hub = { id: 'synthetic-hotel', address: 'synthetic-hotel', title: 'Synthetic hotel', theme: { brand: 'Synthetic hotel' }, features: { enquiries: false }, cover: null };
  const data = req.url === '/api/gallery/projects' ? projects
    : req.url === '/api/properties/synthetic-hotel/theme' ? hub
    : req.url === '/api/gallery?property=synthetic-hotel' ? [{ id: 'lobby', title: 'Lobby', format: 'lcc2', pending: false, propertyId: 'synthetic-hotel', thumb: null }]
    : req.url === '/api/sites' ? [{ id: synthetic.project.id }]
      : req.url === `/api/sites/${synthetic.project.id}` ? publicSite : null;
  res.writeHead(data ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data ?? { error: 'Synthetic API route not found' }));
});
await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));

const child = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', port], {
  cwd: scratch,
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    NEXT_DIST_DIR: '.next', NEXT_OUTPUT_EXPORT: '', NEXT_PUBLIC_BASE_PATH: '',
    NEXT_PUBLIC_SITE_URL: base, NEXT_PUBLIC_API_URL: base,
    API_INTERNAL_URL: `http://127.0.0.1:${api.address().port}`,
    NEXT_PUBLIC_STUDIO_URL: '', NEXT_PUBLIC_TOURS_URL: '', NEXT_PUBLIC_SITES_DOMAIN: '',
  },
});
let stopping = false;
const stop = () => { if (!stopping) { stopping = true; child.kill(); } };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
child.once('exit', code => {
  api.close();
  // Unlink the dependency junction before recursive cleanup. Never traverse it.
  try { unlinkSync(path.join(scratch, 'node_modules')); rmSync(scratch, { recursive: true, force: true }); }
  catch { console.warn('Browser fixture cleanup deferred:', scratch); }
  process.exitCode = stopping ? 0 : code ?? 1;
});
