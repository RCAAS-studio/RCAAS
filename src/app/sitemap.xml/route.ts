import { SERVER_API_URL, type GalleryItem } from '../../lib/api';
import { HOSTS, TOURS_HOST, projectToursHref, siteHref } from '../../lib/hosts';
import { SITE_URL } from '../../lib/shareMeta';
import { pageMeta } from '../../features/marketing/meta';
import { PUBLISHED_POSTS, postPath } from '../../features/marketing/content/blog';
import { CASE_STUDY_CONTENT, caseStudyPath } from '../../features/marketing/content/work';

/** The marketing pages, every published client website (/s/), and every
 *  project's tour page (/t/). Single tours redirect to /tour, so they're left
 *  out. Rebuilt hourly, so a new publish shows up without a deploy. A plain
 *  route rather than app/sitemap.ts for the reason in robots.txt/route.ts. */
export const revalidate = 3600;

// The rcaas.tech pages (src/features/marketing): their own sitemap's list, plus the live tours and two policies.
// Their privacy and terms pages are drafts marked noindex, so they're left out, as in their sitemap.
const LISTED_PAGES = [
  '/', '/services', '/industries', '/work', '/platform', '/how-we-work', '/blog', '/about', '/faq', '/contact', '/gallery',
  '/industries/banking-financial-institutions', '/industries/education', '/industries/factories', '/industries/filmmaking', '/industries/gaming',
  '/industries/government-municipalities', '/industries/non-life-insurance',
  '/industries/heritage-culture', '/industries/hospitality-tourism', '/industries/nonprofit-international-development',
  '/industries/real-estate-architecture',
  '/services/digital-twins', '/services/digital-twins/3d-laser-scanning', '/services/digital-twins/drone-mapping',
  '/services/game-worlds-assets', '/services/immersive-experiences', '/services/immersive-experiences/3d-virtual-tours',
  '/services/visual-storytelling',
  '/cookies', '/security',
  ...CASE_STUDY_CONTENT.map((study) => caseStudyPath(study).slice(0, -1)),
  ...PUBLISHED_POSTS.map((post) => postPath(post).slice(0, -1))
];
// Only what the page itself says is indexable: a draft (a guide or industry awaiting approval) is marked noindex by
// pageMeta (which wants the slash form, as the route entries pass it), so it can never be advertised here while it tells search engines to skip it.
// With the tours on their own host, /gallery moves to tours.rcaas.tech, which is listed instead.
const PAGES = LISTED_PAGES.filter((p) => !(TOURS_HOST && p === '/gallery') && !/noindex/i.test(pageMeta(p === '/' ? p : `${p}/`).robots ?? ''));
// when the pages' words last changed: bump it with a copy edit (a search engine uses it to decide when to re-read)
// The static export (GitHub Pages) serves and canonicalises every page with a trailing slash; the Node host
// redirects to the slash-less form. The sitemap must list the form each host calls canonical.
const TRAIL = process.env.NEXT_OUTPUT_EXPORT === '1' ? '/' : '';
const PAGES_MODIFIED = '2026-12-09';

async function get<T>(path: string): Promise<T[]> {
  try {
    const r = await fetch(`${SERVER_API_URL}${path}`, { next: { revalidate } });
    return r.ok ? await r.json() : [];
  } catch {
    return []; // API down at build time: the marketing pages still go out
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export async function GET() {
  // The Pages export has no /s/ or /t/ routes (the workflow removes them), so it lists only the marketing pages,
  // even when an API happens to be reachable while it is built.
  const [sites, spaces] = process.env.NEXT_OUTPUT_EXPORT === '1' ? [[], []] : await Promise.all([
    get<{ id: string; publishedAt: string | null }>('/api/sites'),
    get<GalleryItem>('/api/gallery')
  ]);
  const hubs = new Map<string, string>();
  for (const s of spaces) {
    if (!s.propertyId) continue;
    const prev = hubs.get(s.propertyId);
    if (!prev || s.publishedAt > prev) hubs.set(s.propertyId, s.publishedAt);
  }
  const urls: { loc: string; lastmod?: string | null; priority: number }[] = [
    ...PAGES.map((p) => ({ loc: `${SITE_URL}${p === '/' ? '' : p}${TRAIL}`, lastmod: PAGES_MODIFIED, priority: p === '/' ? 1 : 0.7 })),
    ...(TOURS_HOST ? [{ loc: `${HOSTS.tours!.origin}/`, lastmod: null, priority: 0.8 }] : []),
    ...sites.map((s) => ({ loc: siteHref(s.id, '', true), lastmod: s.publishedAt, priority: 0.8 })),
    ...[...hubs].map(([id, d]) => ({ loc: projectToursHref(id, undefined, true), lastmod: d, priority: 0.6 }))
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${new Date(u.lastmod).toISOString()}</lastmod>` : ''}<priority>${u.priority}</priority></url>`).join('\n')}
</urlset>
`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
