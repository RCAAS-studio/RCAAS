import { fileURLToPath } from 'url';
import path from 'path';
import type { NextConfig } from 'next';

// Deploy under a sub-path (e.g. GitHub Pages) by setting NEXT_PUBLIC_BASE_PATH
// to the same value for both the Next router and src/features/scene/scenes.ts's asset
// root — Next does not rewrite hand-written `/public` asset paths itself.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';
const api = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000');
// The GitHub Pages copy (.github/workflows/nextjs.yml): plain files in out/,
// the public pages only, since Pages can't run the API or a Node server.
const staticExport = !!process.env.NEXT_OUTPUT_EXPORT;

/**
 * The tours and client-website hosts' pages, served by other paths: tours.rcaas.tech/ is /t, its
 * /<project>[/<space>] is /t/…, <project>.sites…/[<space>] is /s/<project>/…. src/lib/hosts.ts routeFor()
 * decides (src/proxy.ts applies its redirects and 404s and passes these on); they are rewritten here, in
 * Next's router, because a rewrite from the proxy fails behind IIS (see proxy.ts). Each rule rewrites
 * exactly what routeFor() does (test/hosts.test.mjs); /api/… never reaches the proxy, so it is left out.
 * Read when the build is made, like the proxy's own settings.
 */
function hostRewrites() {
  const url = (s?: string) => { try { return s ? new URL(s) : null; } catch { return null; } };
  const site = url(process.env.NEXT_PUBLIC_SITE_URL), studio = url(process.env.NEXT_PUBLIC_STUDIO_URL), tours = url(process.env.NEXT_PUBLIC_TOURS_URL);
  if (!studio || !tours || studio.hostname === site?.hostname) return [];
  const re = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const seg = '[A-Za-z0-9-]+';
  const onTours = [{ type: 'host' as const, value: re(tours.hostname) }];
  const rules = [
    { source: '/', has: onTours, destination: '/t' },
    // ($ is the end of the whole path here, so the second rule looks for the slash)
    { source: `/:a((?!(?:t|tour)$)${seg})`, has: onTours, destination: '/t/:a' },
    { source: `/:a((?!(?:t|api)/)${seg})/:b(${seg})`, has: onTours, destination: '/t/:a/:b' }
  ];
  const sites = (process.env.NEXT_PUBLIC_SITES_DOMAIN || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  if (sites) {
    const onSite = [{ type: 'host' as const, value: `(?<slug>[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\\.${re(sites)}` }];
    rules.push({ source: '/', has: onSite, destination: '/s/:slug' }, { source: `/:a((?!s$|tour$)${seg})`, has: onSite, destination: '/s/:slug/:a' });
  }
  return rules;
}

const nextConfig: NextConfig = {
  basePath,
  // Read by the schema.org URLs so they take the same slash form as each page's canonical link.
  env: { NEXT_PUBLIC_TRAILING_SLASH: staticExport ? "1" : "" },
  // Directory indexes keep the public site's /services/.../ links working
  // on GitHub Pages, which cannot apply Next's extensionless-route rewrites.
  ...(staticExport ? { output: 'export' as const, trailingSlash: true } : {}),
  // Direct Next development/staging also needs authenticated same-origin
  // assets. The production reverse proxy normally handles /api first.
  ...(staticExport ? {} : {
    async rewrites() {
      const target = (process.env.API_INTERNAL_URL || api.origin).replace(/\/$/, '');
      return { beforeFiles: hostRewrites(), afterFiles: [{ source: '/api/:path*', destination: `${target}/api/:path*` }], fallback: [] };
    }
  }),

  // Pin the workspace root to this repo — a lockfile in a parent folder on
  // this machine otherwise makes Next guess (and warn about) the wrong one.
  outputFileTracingRoot: path.dirname(fileURLToPath(import.meta.url)),

  // Client websites upload original photos (up to 25 MB, server/src/routes/
  // sites.js); next/image serves each screen a resized WebP of them from the
  // API's asset store, cached in <distDir>/cache/images.
  images: {
    remotePatterns: [{ protocol: api.protocol.slice(0, -1) as 'http' | 'https', hostname: api.hostname, port: api.port, pathname: '/api/assets/**' }],
    qualities: [80],
    // In development the API is on localhost, which Next 16 won't fetch from
    // by default (an SSRF guard). Production points at the public domain.
    dangerouslyAllowLocalIP: process.env.NODE_ENV !== 'production',
    // A static host has no image optimiser: photos go out as uploaded.
    unoptimized: staticExport
  },

  // Optional separate local build directory. Production builds each release
  // in its own checkout before switching the current junction (deploy/README.md).
  distDir: process.env.NEXT_DIST_DIR || '.next',

  // Every page: the browser takes declared types as given, sends no full
  // referrer to other sites, and once it has seen the site over HTTPS, never
  // tries plain http for a year (HSTS; browsers ignore it over http, so
  // localhost is unaffected; no includeSubDomains, in case a subdomain has no
  // certificate). The studio and sign-in also never show inside
  // another site's frame (clickjacking); /tour is left framable on purpose,
  // since clients embed it on their own websites.
  // A Content-Security-Policy on every page (2026-11-01): scripts, styles and fonts from this site only
  // (inline allowed: Next's own scripts need it without nonces), data from this site and the API,
  // workers from blob: (the 3D SDK makes its own), WebAssembly (meshopt models), the Google map's frame;
  // no plugins, no <base> tricks. The studio and sign-in add frame-ancestors 'none' (one header, the last
  // matching rule wins).
  async headers() {
    const api = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').origin;
    const dev = process.env.NODE_ENV !== 'production';
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:${dev ? " 'unsafe-eval'" : ''}`,
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob: https: ${api}`,
      "font-src 'self' data:",
      `connect-src 'self' blob: data: ${api}${dev ? ' ws: wss:' : ''}`,
      `media-src 'self' blob: data: ${api}`,
      "worker-src 'self' blob:",
      // the tours host too: the marketing demo cards and the Chilancho showcase frame live tours
      // (SplatEmbed, StorytellingShowcase; the XGRIDS viewer is no longer framed, 2026-12-18)
      `frame-src 'self' https://www.google.com${process.env.NEXT_PUBLIC_TOURS_URL ? ` ${new URL(process.env.NEXT_PUBLIC_TOURS_URL).origin}` : ''}`,
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self' mailto:"
    ].join('; ');
    const noFrame = [{ key: 'X-Frame-Options', value: 'DENY' }, { key: 'Content-Security-Policy', value: `${csp}; frame-ancestors 'none'` }];
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
          { key: 'Content-Security-Policy', value: csp }
        ]
      },
      { source: '/studio', headers: noFrame },
      { source: '/studio/:path*', headers: noFrame },
      { source: '/login', headers: noFrame }
    ];
  },

  // LCCRender (src/vendor/sdk/lcc-web-sdk.js) is a module-level singleton.
  // React's Strict Mode double-invokes effects in dev, which tears the live
  // renderer down mid-mount — same reason main.jsx never used <StrictMode>.
  reactStrictMode: false,

  // Next 16 will generate/overwrite a root CLAUDE.md of its own otherwise —
  // this repo's CLAUDE.md is the hand-maintained brief (§0), never a
  // tool-generated file. Keep this off.
  agentRules: false,

  // NextConfig#webpack is typed `any` by Next itself (webpack's own types
  // aren't a resolvable dependency here), so `config` stays untyped too.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  webpack(config: any, { isServer, nextRuntime, webpack }: { isServer: boolean; nextRuntime?: string; webpack: any }) {
    // @gltf-transform/core (the studio's 3D-model converter, src/lib/
    // modelConvert.ts) ships a Node file reader that lazily imports
    // node:fs / node:path. The studio never calls it, but webpack still
    // resolves it for the browser, where "node:" is an unknown scheme and
    // fails every page's compile. Its package.json already says fs/path are
    // absent in a browser; this makes webpack read "node:fs" as "fs" so that
    // applies. The Node server build is left alone.
    if (!isServer || nextRuntime === 'edge') {
      config.plugins.push(new webpack.NormalModuleReplacementPlugin(/^node:/, (res: { request: string }) => {
        res.request = res.request.replace(/^node:/, '');
      }));
      config.resolve.fallback = { ...config.resolve.fallback, fs: false, path: false };
    }

    // The vendored SDK is pre-minified onto a single ~1.4 MB line with a few
    // misplaced `/* @__PURE__ */` comments Rolldown/Rollup used to warn about
    // (vite.config.js silenced INVALID_ANNOTATION for the same reason).
    // Webpack doesn't choke on it, just don't waste time source-mapping it.
    config.module.rules.push({
      test: /lcc-web-sdk\.js$/,
      resolve: { fullySpecified: false }
    });
    return config;
  },

  // `dev`/`build` in package.json pin `--webpack` on purpose (the rule above
  // has no documented Turbopack equivalent for a bare resolve override — see
  // src/vendor/README.md and the Turbopack config reference, neither lists
  // one, so none is added here per CLAUDE.md's "don't invent an SDK/tool
  // capability that isn't documented"). This empty block exists only so a
  // bare `next build`/`next dev` (Turbopack, the Next 16 default) doesn't
  // hard-error with "using Turbopack with a webpack config and no turbopack
  // config" — it does not attempt to replicate the webpack rule above.
  turbopack: {}
};

export default nextConfig;
