import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { API_BASE_URL, KIND_WORDS, SERVER_API_URL, apiUrl, withoutNightVersions, type GalleryItem } from '../../../lib/api';
import { galleryHref, projectToursHref } from '../../../lib/hosts';
import { EnquiryPanel } from '../../../features/enquiry/EnquiryPanel';
import type { ProjectTheme } from '../../../@types/config.types';
import { inkOn } from '../../../lib/brandColor';
import { fontFamily } from '../../../lib/brandFonts';
import { SITE_URL, brandIcons, shareMeta } from '../../../lib/shareMeta';
import { PublicNav } from '../../../features/marketing/components/PublicNav';
import '../../../features/tour/viewer.css';
import './hub.css';

/**
 * A project's own page (2026-09-25): /t/<project>. The page a hotel links
 * from its website — its name, logo and colour, every published space as a
 * card that walks into the tour, and the enquiry form. Server-rendered, so
 * it's fast and indexable, and it works with no 3D at all (the tour only
 * loads when a visitor picks a space). Rendered per request so a publish or
 * a branding change shows at once. Redrawn 2026-12-17 (hub.css): an inset photo hero, the
 * other spaces as a strip on it, numbered space cards, and how to walk the tour.
 */

type Cover = { image?: string; space?: string; x: number; y: number } | null;
type Hub = { id: string; address: string; title: string; theme: ProjectTheme; whatsapp: string | null; enquiries: boolean; cover: Cover; spaces: GalleryItem[] };

/** The project's cover (2026-12-18): its own picture, or the chosen live space's, else the first
 *  live space's picture; with its focal point (CSS object-position) when chosen. */
function coverOf(hub: Hub): { src: string | null; pos?: string } {
  const open = hub.spaces.filter((s) => !s.pending);
  const c = hub.cover, pos = c ? `${Math.round(c.x * 100)}% ${Math.round(c.y * 100)}%` : undefined;
  if (c?.image && open.length) return { src: apiUrl(c.image), pos };
  const chosen = c?.space ? open.find((s) => s.id === c.space && s.thumb) : undefined;
  if (chosen) return { src: apiUrl(chosen.thumb), pos };
  return { src: apiUrl(open.find((s) => s.thumb)?.thumb) };
}

async function load(id: string): Promise<Hub | null> {
  const opts = { cache: 'no-store' } as const;
  try {
    const t = await fetch(`${SERVER_API_URL}/api/properties/${encodeURIComponent(id)}/theme`, opts);
    if (!t.ok) return null;
    // `id` may be a tour address (current or former): the API answers with the project's id and current address
    const { id: pid, address, title, theme, whatsapp, features, cover } = await t.json();
    const g = await fetch(`${SERVER_API_URL}/api/gallery?property=${encodeURIComponent(pid)}`, opts);
    return { id: pid, address: address || pid, title, theme: theme ?? {}, whatsapp: whatsapp ?? null, enquiries: features?.enquiries !== false, cover: cover ?? null, spaces: g.ok ? withoutNightVersions(await g.json()) : [] };
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ property: string }> }): Promise<Metadata> {
  const { property } = await params;
  const hub = await load(property);
  if (!hub) return { title: 'Not found' };
  const name = hub.theme.brand || hub.title;
  return {
    ...shareMeta(
    `${name} — virtual tour`,
    `Walk ${name} in 3D: ${hub.spaces.map((s) => s.title).join(', ')}. Send an enquiry from inside the room.`,
    coverOf(hub).src ?? (hub.theme.logo ? `${API_BASE_URL}/api/assets/${hub.theme.logo}` : null)
    ),
    alternates: { canonical: projectToursHref(hub.address) },
    ...brandIcons(hub.theme.favicon, API_BASE_URL)
  };
}

export default async function HubPage({ params }: { params: Promise<{ property: string }> }) {
  await connection();
  const { property } = await params;
  const hub = await load(property);
  if (!hub) notFound();
  // an old address (or the id, once the address changed): 307, so a later change can't loop a cached redirect
  if (property !== hub.address) redirect(projectToursHref(hub.address));

  const name = hub.theme.brand || hub.title;
  const accent = hub.theme.accent || '#b08d57';
  const logo = hub.theme.logo ? `${API_BASE_URL}/api/assets/${hub.theme.logo}` : null;
  // A space whose scan isn't on the server yet is listed as coming soon, never as the way in.
  const open = hub.spaces.filter((s) => !s.pending);
  const first = open[0];
  const ordered = [...open, ...hub.spaces.filter((s) => s.pending)];
  // A plain <a>: the tour holds a page-singleton renderer and wants a full load.
  const walk = (id: string) => `/t/${encodeURIComponent(hub.address)}/${encodeURIComponent(id)}`;
  const kindOf = (s: GalleryItem) => (s.format && KIND_WORDS[s.format]?.[0]) || '3D space';
  const metaOf = (s: GalleryItem) => [kindOf(s), s.trackCount ? `${s.trackCount} ${s.trackCount === 1 ? 'view' : 'views'}` : null].filter(Boolean).join(' · ');
  // the hero's strip: the other open spaces, a way straight into each
  const strip = open.slice(1, 4);
  const cover = coverOf(hub);
  const many = hub.spaces.length > 1;

  return (
    <>
    {/* rcaas.tech's own nav (2026-12-18), outside .hub, whose rules are the page's */}
    <PublicNav />
    <div className="hub" style={{ '--gold': accent, '--gold-ink': inkOn(accent), '--serif': fontFamily(hub.theme.font) } as React.CSSProperties}>
      <header className="hub-top">
        <span className="hub-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logo && <img src={logo} alt="" />}
          <span>{name}</span>
        </span>
        <nav className="hub-nav" aria-label="Page">
          {many && <a href="#spaces">Spaces</a>}
          {first && <a className="hub-btn" href={walk(first.id)}>Take the virtual tour <Arrow /></a>}
        </nav>
      </header>

      <section className="hub-hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <div className="hub-hero-media" aria-hidden>{cover.src && <img src={cover.src} alt="" fetchPriority="high" style={{ objectPosition: cover.pos }} />}</div>
        <span className="hub-vf" aria-hidden />
        <div className="hub-hero-text">
          <p className="hub-kicker hub-in" style={{ '--d': '0ms' } as React.CSSProperties}>
            <span className="hub-dot" aria-hidden />
            {open.length ? `Virtual tour · ${open.length} ${open.length === 1 ? 'space' : 'spaces'} in 3D` : 'Virtual tour · coming soon'}
          </p>
          <h1 className="hub-in" style={{ '--d': '90ms' } as React.CSSProperties}>{name}</h1>
          <p className="hub-lede hub-in" style={{ '--d': '180ms' } as React.CSSProperties}>
            {open.length
              ? `Walk ${open.length === 1 ? 'the space' : open.length === 2 ? 'both spaces' : `all ${open.length} spaces`} in 3D, from any phone. Ask a question from inside the room.`
              : 'The tour is being prepared. Ask us anything in the meantime.'}
          </p>
          {first && (
            <div className="hub-cta hub-in" style={{ '--d': '270ms' } as React.CSSProperties}>
              <a className="hub-btn hub-btn-big" href={walk(first.id)}>Start with {first.title} <Arrow /></a>
              {many && <a className="hub-ghost" href="#spaces">See every space</a>}
            </div>
          )}
        </div>
        {strip.length > 0 && (
          <div className="hub-strip hub-in" style={{ '--d': '360ms' } as React.CSSProperties}>
            <p>Or step straight into</p>
            <ul>
              {strip.map((s) => (
                <li key={s.id}>
                  <a href={walk(s.id)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {s.thumb ? <img src={apiUrl(s.thumb)!} alt="" loading="lazy" decoding="async" /> : <span className="hub-strip-ph" aria-hidden />}
                    <span><small>{kindOf(s)}</small><strong>{s.title}</strong></span>
                    <Arrow />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {hub.spaces.length > 0 && (
        <section className="hub-spaces" id="spaces" aria-labelledby="hub-spaces-h">
          <div className="hub-head hub-reveal">
            <div>
              <p className="hub-eyebrow">The spaces</p>
              <h2 id="hub-spaces-h">Step inside</h2>
            </div>
            <p className="hub-sub">{open.length
              ? "Each space is captured as it really is. Pick one and look around: walk on to the next from inside the tour."
              : "Each space is listed here as it is captured. Come back soon to walk it in 3D."}</p>
          </div>
          <ul className="hub-grid">
            {ordered.map((s, i) => {
              const body = (
                <>
                  <span className="hub-card-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {s.thumb && !s.pending ? <img src={apiUrl(s.thumb)!} alt="" loading="lazy" decoding="async" /> : <span className="hub-ph" aria-hidden>{s.title.trim()[0]}</span>}
                    <span className="hub-num">{String(i + 1).padStart(2, '0')}</span>
                    <span className="hub-vf hub-vf-card" aria-hidden />
                  </span>
                  <span className="hub-card-txt">
                    <span className="hub-card-meta">{metaOf(s)}</span>
                    <span className="hub-card-title">{s.title}</span>
                    {s.pending
                      ? <span className="hub-card-tag">Its 3D capture is still being prepared.</span>
                      : s.tagline && <span className="hub-card-tag">{s.tagline}</span>}
                    <span className="hub-card-go">{s.pending ? 'Coming soon' : <>Walk in <Arrow /></>}</span>
                  </span>
                </>
              );
              return (
                <li key={s.id} className="hub-reveal">
                  {s.pending
                    ? <div className="hub-card is-pending" aria-label={`${s.title}: coming soon`}>{body}</div>
                    : <a href={walk(s.id)} className="hub-card">{body}</a>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {open.length > 0 && (
        <section className="hub-how hub-reveal" aria-label="How the tour works">
          <ol>
            <li>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M12 3v18M3 12h18M12 3 9 6m3-3 3 3M12 21l-3-3m3 3 3-3M3 12l3-3m-3 3 3 3M21 12l-3-3m3 3-3 3" /></svg>
              <strong>Drag to look around</strong>
              <span>Swipe on a phone, or drag with the mouse on a computer.</span>
            </li>
            <li>
              <svg viewBox="0 0 24 24" aria-hidden><rect x="3" y="5" width="7" height="6" rx="1.5" /><rect x="14" y="5" width="7" height="6" rx="1.5" /><rect x="3" y="14" width="7" height="6" rx="1.5" /><rect x="14" y="14" width="7" height="6" rx="1.5" /></svg>
              <strong>Move from view to view</strong>
              <span>Pick a view along the bottom of the tour, or walk freely.</span>
            </li>
            {hub.enquiries ? (
              <li>
                <svg viewBox="0 0 24 24" aria-hidden><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9.5h8M8 12.5h5" /></svg>
                <strong>Ask from inside</strong>
                <span>Send a question from the room you are standing in.</span>
              </li>
            ) : (
              <li>
                <svg viewBox="0 0 24 24" aria-hidden><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></svg>
                <strong>Nothing to install</strong>
                <span>It opens in the browser, on any phone or computer.</span>
              </li>
            )}
          </ol>
        </section>
      )}

      <footer className="hub-foot">
        <span className="hub-foot-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logo && <img src={logo} alt="" />}
          <span>{name}</span>
        </span>
        <nav aria-label="More">
          {first && <a href={walk(first.id)}>Start the tour</a>}
          <a href={galleryHref()}>More tours</a>
        </nav>
        <a className="hub-by" href={`${SITE_URL}/`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/favicon.png" alt="" width={16} height={16} />
          Virtual tour by RCAAS.tech
        </a>
      </footer>

      {/* the enquiry form, working with no 3D on the page at all */}
      <EnquiryPanel sceneId="hub" sceneName={`${name} (project page)`} propertyId={hub.id} label={`Ask ${name}`} whatsapp={hub.whatsapp} enquiries={hub.enquiries} />
    </div>
    </>
  );
}

function Arrow() {
  return <svg className="hub-arrow" viewBox="0 0 16 16" width="15" height="15" aria-hidden><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}
