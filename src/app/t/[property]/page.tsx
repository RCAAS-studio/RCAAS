import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { connection } from 'next/server';
import { API_BASE_URL, SERVER_API_URL, apiUrl, withoutNightVersions, type GalleryItem } from '../../../lib/api';
import { galleryHref, projectToursHref } from '../../../lib/hosts';
import { EnquiryPanel } from '../../../features/enquiry/EnquiryPanel';
import type { ProjectTheme } from '../../../@types/config.types';
import { inkOn } from '../../../lib/brandColor';
import { fontFamily } from '../../../lib/brandFonts';
import { SITE_URL, brandIcons, shareMeta } from '../../../lib/shareMeta';
import '../../../features/tour/viewer.css';
import './hub.css';

/**
 * A project's own page (2026-09-25): /t/<project>. The page a hotel links
 * from its website — its name, logo and colour, every published space as a
 * card that walks into the tour, and the enquiry form. Server-rendered, so
 * it's fast and indexable, and it works with no 3D at all (the tour only
 * loads when a visitor picks a space). Rendered per request so a publish or
 * a branding change shows at once.
 */

type Hub = { id: string; address: string; title: string; theme: ProjectTheme; whatsapp: string | null; enquiries: boolean; spaces: GalleryItem[] };

async function load(id: string): Promise<Hub | null> {
  const opts = { cache: 'no-store' } as const;
  try {
    const t = await fetch(`${SERVER_API_URL}/api/properties/${encodeURIComponent(id)}/theme`, opts);
    if (!t.ok) return null;
    // `id` may be a tour address (current or former): the API answers with the project's id and current address
    const { id: pid, address, title, theme, whatsapp, features } = await t.json();
    const g = await fetch(`${SERVER_API_URL}/api/gallery?property=${encodeURIComponent(pid)}`, opts);
    return { id: pid, address: address || pid, title, theme: theme ?? {}, whatsapp: whatsapp ?? null, enquiries: features?.enquiries !== false, spaces: g.ok ? withoutNightVersions(await g.json()) : [] };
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
    apiUrl(hub.spaces.find((s) => s.thumb)?.thumb) ?? (hub.theme.logo ? `${API_BASE_URL}/api/assets/${hub.theme.logo}` : null)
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

  return (
    <div className="hub" style={{ '--gold': accent, '--gold-ink': inkOn(accent), '--serif': fontFamily(hub.theme.font) } as React.CSSProperties}>
      <header className="hub-top">
        <span className="hub-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {logo && <img src={logo} alt="" />}
          <span>{name}</span>
        </span>
        {first && <a className="hub-btn" href={walk(first.id)}>Take the virtual tour</a>}
      </header>

      <section className="hub-hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {first?.thumb && <img className="hub-hero-img" src={apiUrl(first.thumb)!} alt="" />}
        <div className="hub-hero-shade" aria-hidden />
        <div className="hub-hero-text">
          <p className="hub-kicker">Virtual tour</p>
          <h1>{name}</h1>
          <p className="hub-lede">
            {open.length
              ? `Walk ${open.length === 1 ? 'the space' : open.length === 2 ? 'both spaces' : `all ${open.length} spaces`} in 3D, from any phone. Ask a question from inside the room.`
              : 'The tour is being prepared. Ask us anything in the meantime.'}
          </p>
          {first && <a className="hub-btn hub-btn-big" href={walk(first.id)}>Start with {first.title}</a>}
        </div>
      </section>

      {hub.spaces.length > 0 && (
        <section className="hub-spaces" aria-label="Spaces">
          <h2>Step inside</h2>
          <ul>
            {ordered.map((s) => (
              <li key={s.id}>
                {s.pending ? (
                  <div className="hub-card is-pending" aria-label={`${s.title}: coming soon`}>
                    <span className="hub-card-img"><span aria-hidden>{s.title.trim()[0]}</span></span>
                    <span className="hub-card-txt">
                      <span className="hub-card-title">{s.title}</span>
                      <span className="hub-card-tag">Its 3D capture is still being prepared.</span>
                      <span className="hub-card-go">Coming soon</span>
                    </span>
                  </div>
                ) : (
                <a href={walk(s.id)} className="hub-card">
                  <span className="hub-card-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {s.thumb ? <img src={apiUrl(s.thumb)!} alt="" loading="lazy" /> : <span aria-hidden>{s.title.trim()[0]}</span>}
                  </span>
                  <span className="hub-card-txt">
                    <span className="hub-card-title">{s.title}</span>
                    {s.tagline && <span className="hub-card-tag">{s.tagline}</span>}
                    <span className="hub-card-go">Walk in</span>
                  </span>
                </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="hub-foot">
        <span>Virtual tour by <a href={`${SITE_URL}/`}>RCAAS.tech</a> · <a href={galleryHref()}>More tours</a></span>
      </footer>

      {/* the enquiry form, working with no 3D on the page at all */}
      <EnquiryPanel sceneId="hub" sceneName={`${name} (project page)`} propertyId={hub.id} label={`Ask ${name}`} whatsapp={hub.whatsapp} enquiries={hub.enquiries} />
    </div>
  );
}
