// Host routing (src/lib/hosts.ts, applied by src/proxy.ts): Phase 01.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

// The application uses bundler-style extensionless TypeScript imports.
registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.includes('/src/')) {
    const ts = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(ts)) return next(ts.href, context);
  }
  return next(specifier, context);
} });

Object.assign(process.env, {
  NEXT_PUBLIC_SITE_URL: 'https://rcaas.tech',
  NEXT_PUBLIC_STUDIO_URL: 'https://studio.rcaas.tech',
  NEXT_PUBLIC_TOURS_URL: 'https://tours.rcaas.tech',
  NEXT_PUBLIC_SITES_DOMAIN: 'sites.rcaas.tech'
});
const { hostConfig, hostKind, routeFor, tourHref, siteHref, projectToursHref, studioHref, galleryHref, HOSTS } = await import('../src/lib/hosts.ts');

const cfg = hostConfig({ site: 'https://rcaas.tech', studio: 'https://studio.rcaas.tech', tours: 'https://tours.rcaas.tech', sites: 'sites.rcaas.tech' });
const go = (host, path, search = '') => routeFor(cfg, host, path, search);
const next = { type: 'next' }, notFound = { type: 'notFound' };
const to = (url) => ({ type: 'redirect', url });
const rewrite = (path) => ({ type: 'rewrite', path });

test('with no separate hosts configured, every request passes untouched (dev, Pages, one-host deploy)', () => {
  for (const c of [hostConfig({ site: 'https://rcaas.tech' }), hostConfig({ site: 'x', studio: 'not a url', tours: 'https://t.test', sites: 'sites.test' }),
    hostConfig({ site: 'https://rcaas.tech', studio: 'https://rcaas.tech' })]) {
    assert.equal(c.multi, false);
    for (const [h, p] of [['evil.test', '/studio'], ['rcaas.tech', '/login'], ['rcaas.tech', '/s/basera'], [null, '/'], ['studio.rcaas.tech', '/about']]) assert.deepEqual(routeFor(c, h, p), next);
  }
});

test('studio host alone (production, 2026-11-27): only the studio pages move', () => {
  for (const c of [hostConfig({ site: 'https://rcaas.tech', studio: 'https://studio.rcaas.tech' })]) {
    assert.equal(c.multi, false);
    assert.equal(c.toursSplit, false);
    const go = (h, p, s = '') => routeFor(c, h, p, s);
    // rcaas.tech/login and old studio links go to the studio, query (next, mode, reset) kept
    assert.deepEqual(go('rcaas.tech', '/login'), to('https://studio.rcaas.tech/login'));
    assert.deepEqual(go('RCAAS.tech:443', '/login', '?next=%2Fstudio%2Fbasera&mode=signup'), to('https://studio.rcaas.tech/login?next=%2Fstudio%2Fbasera&mode=signup'));
    assert.deepEqual(go('www.rcaas.tech', '/login', '?reset=tok'), to('https://studio.rcaas.tech/login?reset=tok'));
    assert.deepEqual(go('rcaas.tech', '/studio/basera/edit', '?space=lobby'), to('https://studio.rcaas.tech/studio/basera/edit?space=lobby'));
    // the public site is untouched; "/loginx" and "/studios" are not studio pages
    for (const p of ['/', '/about', '/services/virtual-tours', '/contact', '/gallery', '/loginx', '/studios', '/tour', '/t/basera', '/s/basera'])
      assert.deepEqual(go('rcaas.tech', p), next, p);
    // tours host keeps serving the tours app as before
    for (const p of ['/', '/tour', '/t/basera/lobby', '/basera']) assert.deepEqual(go('tours.rcaas.tech', p), next, p);
    // on the studio: its pages are served (no loop), its root opens sign-in
    for (const p of ['/login', '/studio', '/studio/basera', '/tour']) assert.deepEqual(go('studio.rcaas.tech', p), next, p);
    assert.deepEqual(go('studio.rcaas.tech', '/'), to('https://studio.rcaas.tech/login'));
    // every redirect lands on a page its host serves itself: one hop, never a loop
    for (const [h, p, s] of [['rcaas.tech', '/login', '?next=%2Fstudio'], ['studio.rcaas.tech', '/', ''], ['rcaas.tech', '/studio', '']]) {
      const r = go(h, p, s);
      assert.equal(r.type, 'redirect');
      const u = new URL(r.url);
      assert.deepEqual(go(u.host, u.pathname, u.search), next, r.url);
    }
  }
});

test('studio and tours hosts without the sites domain (2026-12-09): tours.rcaas.tech serves the tours', () => {
  const c = hostConfig({ site: 'https://rcaas.tech', studio: 'https://studio.rcaas.tech', tours: 'https://tours.rcaas.tech' });
  assert.deepEqual([c.toursSplit, c.multi], [true, false]);
  const go = (h, p, s = '') => routeFor(c, h, p, s);
  // the tours host: a project, one of its spaces, the viewer; its root lists every project
  assert.deepEqual(go('tours.rcaas.tech', '/baseras'), rewrite('/t/baseras'));
  assert.deepEqual(go('tours.rcaas.tech', '/baseras/lobby'), rewrite('/t/baseras/lobby'));
  for (const p of ['/tour', '/t/baseras']) assert.deepEqual(go('tours.rcaas.tech', p), next, p);
  assert.deepEqual(go('tours.rcaas.tech', '/'), rewrite('/t'));
  // old tour links on the other hosts move there, query kept
  assert.deepEqual(go('rcaas.tech', '/t/baseras/lobby'), to('https://tours.rcaas.tech/baseras/lobby'));
  assert.deepEqual(go('studio.rcaas.tech', '/t/baseras'), to('https://tours.rcaas.tech/baseras'));
  assert.deepEqual(go('rcaas.tech', '/tour', '?space=lobby'), to('https://tours.rcaas.tech/tour?space=lobby'));
  // the gallery is tours.rcaas.tech itself: every /gallery goes there, query kept
  assert.deepEqual(go('rcaas.tech', '/gallery'), to('https://tours.rcaas.tech/'));
  assert.deepEqual(go('rcaas.tech', '/gallery/', '?a=1'), to('https://tours.rcaas.tech/?a=1'));
  assert.deepEqual(go('studio.rcaas.tech', '/gallery'), to('https://tours.rcaas.tech/'));
  assert.deepEqual(go('www.rcaas.tech', '/gallery'), to('https://tours.rcaas.tech/'));
  assert.deepEqual(go('tours.rcaas.tech', '/gallery'), to('https://tours.rcaas.tech/'));
  assert.deepEqual(go('rcaas.tech', '/t'), to('https://tours.rcaas.tech/'));
  // with no sites domain, client websites stay at rcaas.tech/s/<project>
  assert.deepEqual(go('rcaas.tech', '/s/baseras'), next);
  assert.deepEqual(go('studio.rcaas.tech', '/s/baseras/lobby'), to('https://rcaas.tech/s/baseras/lobby'));
  // the studio still serves its pages and the viewer its previews frame
  for (const p of ['/login', '/studio', '/studio/baseras', '/tour']) assert.deepEqual(go('studio.rcaas.tech', p), next, p);
  assert.deepEqual(go('rcaas.tech', '/login'), to('https://studio.rcaas.tech/login'));
  // every redirect: one hop, never a loop
  for (const [h, p, s] of [['rcaas.tech', '/gallery', ''], ['tours.rcaas.tech', '/gallery', ''], ['rcaas.tech', '/t/baseras', ''], ['rcaas.tech', '/tour', '?space=x'],
    ['studio.rcaas.tech', '/gallery', ''], ['studio.rcaas.tech', '/s/baseras', ''], ['www.rcaas.tech', '/t/baseras', ''], ['studio.rcaas.tech', '/', '']]) {
    const r = go(h, p, s);
    assert.equal(r.type, 'redirect', `${h}${p}`);
    const u = new URL(r.url);
    assert.notEqual(go(u.host, u.pathname, u.search).type, 'redirect', r.url);
  }
});

test('hosts are recognised case-insensitively, with ports and trailing dots; anything else is unknown', () => {
  assert.deepEqual(hostKind(cfg, 'RCAAS.tech:443'), { kind: 'main' });
  assert.deepEqual(hostKind(cfg, 'studio.rcaas.tech.'), { kind: 'studio' });
  assert.deepEqual(hostKind(cfg, 'www.rcaas.tech'), { kind: 'www' });
  assert.deepEqual(hostKind(cfg, 'Basera.Sites.Rcaas.Tech'), { kind: 'site', slug: 'basera' });
  assert.deepEqual(hostKind(cfg, '127.0.0.1:3000'), { kind: 'main' });
  for (const bad of ['evil.test', 'rcaas.tech.evil.test', 'sites.rcaas.tech', 'a.b.sites.rcaas.tech', '-x.sites.rcaas.tech',
    'x-.sites.rcaas.tech', 'a_b.sites.rcaas.tech', `${'a'.repeat(64)}.sites.rcaas.tech`, 'xsites.rcaas.tech', '', null]) {
    assert.equal(hostKind(cfg, bad), null, String(bad));
    assert.deepEqual(go(bad, '/'), notFound, String(bad));
  }
  assert.deepEqual(hostKind(cfg, `${'a'.repeat(63)}.sites.rcaas.tech`), { kind: 'site', slug: 'a'.repeat(63) });
});

test('each host serves its own paths and sends old links to the right host, query kept', () => {
  const cases = [
    // public site
    ['rcaas.tech', '/', '', next], ['rcaas.tech', '/about', '', next], ['rcaas.tech', '/s/bad-', '', next],
    ['rcaas.tech', '/studio', '', to('https://studio.rcaas.tech/studio')],
    ['rcaas.tech', '/studio/basera/edit', '?space=lobby', to('https://studio.rcaas.tech/studio/basera/edit?space=lobby')],
    ['rcaas.tech', '/login', '?next=%2Fstudio', to('https://studio.rcaas.tech/login?next=%2Fstudio')],
    ['rcaas.tech', '/tour', '?space=lobby&embed=1&key=k', to('https://tours.rcaas.tech/tour?space=lobby&embed=1&key=k')],
    ['rcaas.tech', '/t/basera', '', to('https://tours.rcaas.tech/basera')],
    ['rcaas.tech', '/t/basera/lobby', '?src=qr', to('https://tours.rcaas.tech/basera/lobby?src=qr')],
    ['rcaas.tech', '/s/basera', '?src=qr', to('https://basera.sites.rcaas.tech/?src=qr')],
    ['rcaas.tech', '/s/basera/lobby', '', to('https://basera.sites.rcaas.tech/lobby')],
    ['rcaas.tech', '/s/basera/lobby', '?src=qr', to('https://basera.sites.rcaas.tech/lobby?src=qr')],
    ['www.rcaas.tech', '/contact', '?a=1', to('https://rcaas.tech/contact?a=1')],
    // studio
    ['studio.rcaas.tech', '/', '', to('https://studio.rcaas.tech/studio')],
    ['studio.rcaas.tech', '/studio', '', next], ['studio.rcaas.tech', '/studio/basera/site', '', next],
    ['studio.rcaas.tech', '/login', '?reset=t', next], ['studio.rcaas.tech', '/tour', '?space=x', next],
    ['studio.rcaas.tech', '/about', '', to('https://rcaas.tech/about')],
    ['studio.rcaas.tech', '/s/basera/lobby', '', to('https://basera.sites.rcaas.tech/lobby')],
    ['studio.rcaas.tech', '/s/bad-', '', to('https://rcaas.tech/s/bad-')],
    // tours
    ['tours.rcaas.tech', '/', '', rewrite('/t')], ['tours.rcaas.tech', '/gallery', '?a=1', to('https://tours.rcaas.tech/?a=1')],
    ['rcaas.tech', '/gallery', '', to('https://tours.rcaas.tech/')],
    ['basera.sites.rcaas.tech', '/gallery', '', rewrite('/s/basera/gallery')],
    ['tours.rcaas.tech', '/basera', '', rewrite('/t/basera')],
    ['tours.rcaas.tech', '/basera/lobby', '?src=qr', rewrite('/t/basera/lobby')],
    ['tours.rcaas.tech', '/tour', '?space=x', next], ['tours.rcaas.tech', '/t/basera', '', next],
    ['tours.rcaas.tech', '/a/b/c', '', notFound], ['tours.rcaas.tech', '/bad_id', '', notFound],
    ['tours.rcaas.tech', '/studio', '', to('https://studio.rcaas.tech/studio')],
    // a client website
    ['basera.sites.rcaas.tech', '/', '', rewrite('/s/basera')],
    ['basera.sites.rcaas.tech', '/lobby', '', rewrite('/s/basera/lobby')],
    ['basera.sites.rcaas.tech', '/bar', '?src=qr', rewrite('/s/basera/bar')],
    ['basera.sites.rcaas.tech', '/tour', '?space=x&embed=1', next],
    ['basera.sites.rcaas.tech', '/s/basera/lobby', '', next],
    ['basera.sites.rcaas.tech', '/s/other', '', notFound], ['basera.sites.rcaas.tech', '/s/other/lobby', '', notFound],
    ['basera.sites.rcaas.tech', '/a/b', '', notFound],
    ['basera.sites.rcaas.tech', '/login', '', to('https://studio.rcaas.tech/login')],
    ['basera.sites.rcaas.tech', '/t/basera', '', to('https://tours.rcaas.tech/basera')]
  ];
  for (const [host, path, search, want] of cases) assert.deepEqual(go(host, path, search), want, `${host}${path}${search}`);
});

test('every redirect lands where it is served: one move, never a loop', () => {
  const hosts = ['rcaas.tech', 'www.rcaas.tech', 'studio.rcaas.tech', 'tours.rcaas.tech', 'basera.sites.rcaas.tech'];
  const paths = ['/', '/about', '/gallery', '/studio', '/studio/basera', '/login', '/tour', '/t/basera', '/t/basera/lobby',
    '/s/basera', '/s/basera/lobby', '/s/basera/bar', '/basera', '/basera/lobby', '/lobby', '/bar'];
  for (const host of hosts) for (const path of paths) {
    const first = go(host, path, '?q=1');
    if (first.type !== 'redirect') continue;
    const u = new URL(first.url);
    assert.equal(u.searchParams.get('q'), '1', `${host}${path} lost its query`);
    const second = go(u.host, u.pathname, u.search);
    assert.notEqual(second.type, 'redirect', `${host}${path} → ${first.url} → ${second.url}`);
    assert.notEqual(second.type, 'notFound', `${host}${path} → ${first.url} is not served`);
  }
});

test('next.config.mts rewrites the tours and website hosts where routeFor() says to, in Next\'s router', async () => {
  // The proxy passes a 'rewrite' on (a rewrite made there 500s behind IIS ARR: see src/proxy.ts), so these
  // rules must rewrite the same paths, run through Next's own matching as its router runs them.
  const require = createRequire(import.meta.url);
  const { buildCustomRoute } = require('next/dist/server/lib/router-utils/filesystem.js');
  const { matchHas, prepareDestination } = require('next/dist/shared/lib/router/utils/prepare-destination.js');
  const { default: nextConfig } = await import('../next.config.mts');
  const rewriter = (rules) => (host, path) => {
    for (const r of rules.map((rule) => buildCustomRoute('before_files_rewrite', rule))) {
      let params = r.match(path);
      if (params && r.has) {
        const fromHas = matchHas({ headers: { host } }, {}, r.has, r.missing);
        params = fromHas && { ...params, ...fromHas };
      }
      if (params) return prepareDestination({ appendParamsToQuery: true, destination: r.destination, params, query: {} }).parsedDestination.pathname;
    }
    return null;
  };
  const hosts = ['tours.rcaas.tech', 'Tours.RCAAS.tech:443', 'rcaas.tech', 'www.rcaas.tech', 'studio.rcaas.tech', 'basera.sites.rcaas.tech', 'localhost:3000', 'evil.test'];
  const paths = ['/', '/basera', '/basera/lobby', '/t', '/t/basera', '/t/basera/lobby', '/tour', '/tour/x', '/s', '/s/basera', '/s/basera/lobby',
    '/gallery', '/studio', '/studio/basera', '/login', '/about', '/api', '/bar', '/a/b/c'];
  const sites = process.env.NEXT_PUBLIC_SITES_DOMAIN;
  try {
    for (const [c, domain] of [[cfg, sites], [hostConfig({ site: 'https://rcaas.tech', studio: 'https://studio.rcaas.tech', tours: 'https://tours.rcaas.tech' }), '']]) {
      process.env.NEXT_PUBLIC_SITES_DOMAIN = domain;
      const rewritten = rewriter((await nextConfig.rewrites()).beforeFiles);
      for (const host of hosts) {
        for (const path of paths) {
          const want = routeFor(c, host, path);
          // a redirect or 404 is answered by the proxy itself; the router never sees the path
          if (want.type === 'rewrite' || want.type === 'next') assert.equal(rewritten(host, path), want.type === 'rewrite' ? want.path : null, `${domain || 'no sites'}: ${host}${path}`);
        }
        // never shown to the proxy (its matcher): left alone on every host
        for (const path of ['/api/health', '/api/gallery/projects', '/_next/static/x.js', '/favicon.png']) assert.equal(rewritten(host, path), null, `${host}${path}`);
      }
    }
  } finally {
    process.env.NEXT_PUBLIC_SITES_DOMAIN = sites;
  }
});

test('links point at the host that serves them', () => {
  assert.equal(HOSTS.multi, true);
  assert.equal(tourHref('lobby'), 'https://tours.rcaas.tech/tour?space=lobby');
  assert.equal(tourHref('a b', true, '&embed=1'), 'https://tours.rcaas.tech/tour?space=a%20b&embed=1');
  assert.equal(projectToursHref('basera'), 'https://tours.rcaas.tech/basera');
  assert.equal(projectToursHref('basera', 'lobby'), 'https://tours.rcaas.tech/basera/lobby');
  assert.equal(siteHref('basera'), 'https://basera.sites.rcaas.tech/');
  assert.equal(siteHref('basera', '?src=qr'), 'https://basera.sites.rcaas.tech/?src=qr');
  assert.equal(siteHref('basera', '/lobby'), 'https://basera.sites.rcaas.tech/lobby');
  assert.equal(siteHref('bad-'), '/s/bad-'); // not a DNS label: stays on the public site
  assert.equal(studioHref('/login'), 'https://studio.rcaas.tech/login');
  assert.equal(galleryHref(), 'https://tours.rcaas.tech/');
  // A local trial keeps the port on client-website hosts.
  const local = hostConfig({ site: 'http://rcaas.localhost:3300', studio: 'http://studio.rcaas.localhost:3300', tours: 'http://tours.rcaas.localhost:3300', sites: 'sites.rcaas.localhost' });
  assert.deepEqual(routeFor(local, 'rcaas.localhost:3300', '/s/basera'), to('http://basera.sites.rcaas.localhost:3300/'));
});
