import type { Metadata } from 'next';
import { connection } from 'next/server';
import { KIND_WORDS, SERVER_API_URL, apiUrl, type GalleryProject } from '../../lib/api';
import { HOSTS, TOURS_HOST, projectToursHref, siteHref, tourHref } from '../../lib/hosts';
import { SITE_URL, shareMeta } from '../../lib/shareMeta';
import './tours.css';

/**
 * Every live tour, one card per project (2026-12-09): the home page of tours.rcaas.tech
 * (next.config.mts rewrites its "/" here; rcaas.tech/gallery and studio.rcaas.tech/gallery
 * move here). A card opens the project's page; a space in no project opens its tour.
 * Server-rendered per request, so a publish shows at once. Redrawn 2026-12-17 (tours.css):
 * dark like the tour itself, the newest project as a spotlight, the rest as picture cards.
 */

async function load(): Promise<{ projects: GalleryProject[] | null; sites: Set<string> }> {
  const get = async <T,>(path: string): Promise<T[] | null> => {
    try {
      const r = await fetch(`${SERVER_API_URL}${path}`, { cache: 'no-store' });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const [projects, sites] = await Promise.all([get<GalleryProject>('/api/gallery/projects'), get<{ id: string }>('/api/sites')]);
  return { projects, sites: new Set((sites ?? []).map((s) => s.id)) };
}

const home = TOURS_HOST ? `${HOSTS.tours!.origin}/` : `${SITE_URL}/t`;

export const metadata: Metadata = {
  ...shareMeta('Live 3D tours | RCAAS', 'Walk hotels, colleges and heritage sites in Nepal in 3D, from any phone. Every tour RCAAS has published, by project.', `${SITE_URL}/og.jpg`),
  alternates: { canonical: home }
};

/** The kinds of place a project can be (server/src/store.js PLACE_KINDS); "other" says nothing. */
const KIND: Record<string, string> = { hotel: 'Hotel', restaurant: 'Restaurant & café', venue: 'Event venue', college: 'College', heritage: 'Heritage' };
const month = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const openSpaces = (p: GalleryProject) => p.spaces.filter((s) => !s.pending);
/** A project opens its page; a space in no project opens its tour. Plain <a> everywhere: the tour holds a page-singleton renderer and wants a full load. */
const hrefOf = (p: GalleryProject) => (p.single ? tourHref(p.id) : projectToursHref(p.address ?? p.id));
const spaceHref = (p: GalleryProject, id: string) => (p.single ? tourHref(id) : projectToursHref(p.address ?? p.id, id));

const Arrow = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
    <path d="M3 8h9.5M8.5 3.5 13 8l-4.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default async function ToursHome({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  await connection();
  const { projects: loaded, sites } = await load();
  const projects = loaded ?? [];
  const { q } = await searchParams;
  const query = (typeof q === 'string' ? q : '').trim().slice(0, 100);
  const matching = query ? projects.filter(p => [p.title, p.line, KIND[p.kind ?? ''], ...p.spaces.map(s => s.title)].some(s => s?.toLowerCase().includes(query.toLowerCase()))) : projects;
  const live = projects.filter((p) => openSpaces(p).length);
  const spaces = live.reduce((n, p) => n + openSpaces(p).length, 0);
  // the newest project visitors can open leads; the rest follow in the API's order (newest first)
  const featured = matching.find(p => openSpaces(p).length);
  const rest = matching.filter((p) => p !== featured);
  const stack = live.filter((p) => p.cover).slice(0, 3);

  return (
    <div className="tg">
      <header className="tg-top">
        <a className="tg-brand" href={`${SITE_URL}/`} aria-label="RCAAS, home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/favicon.png" alt="" width={22} height={22} />
          <span>RCAAS</span>
          <span className="tg-brand-sub">Live tours</span>
        </a>
        <nav className="tg-nav" aria-label="RCAAS">
          <a className="tg-nav-link" href={`${SITE_URL}/work`}>Our work</a>
          <a className="tg-nav-link" href={`${SITE_URL}/`}>rcaas.tech</a>
          <a className="tg-btn tg-btn-sm" href={`${SITE_URL}/contact`}>Get your place in 3D</a>
        </nav>
      </header>

      <section className="tg-hero" aria-labelledby="tg-title">
        <span className="tg-hero-scan" aria-hidden />
        <span className="tg-vf tg-vf-hero" aria-hidden />
        <div className="tg-hero-in">
          <div>
            <p className="tg-live tg-in">
              <span className="tg-dot" aria-hidden />
              {spaces ? <>Live now · <b>{plural(spaces, 'space')}</b> open</> : 'Live tours'}
            </p>
            <h1 id="tg-title" className="tg-in" style={{ '--d': '80ms' } as React.CSSProperties}>
              Walk in <span>before you visit.</span>
            </h1>
            <p className="tg-lede tg-in" style={{ '--d': '160ms' } as React.CSSProperties}>
              Hotels, colleges and heritage sites across Nepal, captured in 3D by RCAAS. Open one and walk through it in your browser, on any phone.
            </p>
            <div className="tg-ctas tg-in" style={{ '--d': '240ms' } as React.CSSProperties}>
              <a className="tg-btn" href="#tours">Browse the tours <Arrow /></a>
              <a className="tg-btn tg-btn-ghost" href="#how">How it works</a>
            </div>
            {live.length > 0 && (
              <ul className="tg-stats tg-in" style={{ '--d': '320ms' } as React.CSSProperties}>
                <li><b>{live.length}</b><span>{live.length === 1 ? 'Place' : 'Places'}</span></li>
                <li><b>{spaces}</b><span>Spaces to walk</span></li>
                <li><b>0</b><span>Apps to install</span></li>
              </ul>
            )}
          </div>
          {stack.length > 0 && (
            // decoration: the same projects are links below
            <div className="tg-stack" data-n={stack.length} aria-hidden>
              {stack.map((p, i) => (
                <a key={p.id} href={hrefOf(p)} tabIndex={-1} style={{ '--d': `${300 + i * 120}ms` } as React.CSSProperties}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={apiUrl(p.cover)!} alt="" style={{ objectPosition: p.coverPos ?? undefined }} />
                  <span className="tg-vf" />
                  <span className="tg-stack-cap">
                    <small>{(p.kind && KIND[p.kind]) || 'Live tour'}</small>
                    <span>{p.title}</span>
                  </span>
                </a>
              ))}
            </div>
          )}
        </div>
      </section>

      <section id="tours" className="tg-section" aria-labelledby="tg-tours">
        <div className="tg-head tg-reveal">
          <div>
            <p className="tg-kicker">The tours</p>
            <h2 id="tg-tours">Places you can walk right now</h2>
          </div>
          <p className="tg-head-aside">Every tour is a real place, captured room by room. Pick one to see its spaces, or walk straight in.</p>
        </div>

        {loaded && projects.length > 1 && (
          <form className="tg-search" action="#tours" role="search" aria-label="Find a project">
            <label htmlFor="tg-query">Find a project or space</label>
            <input id="tg-query" name="q" type="search" defaultValue={query} maxLength={100} placeholder="Search by name or type" />
            <button className="tg-btn" type="submit">Search</button>
            {query && <a href={home + '#tours'}>Clear search</a>}
          </form>
        )}
        {query && <p className="tg-result">{plural(matching.length, 'project')} matching “{query}”</p>}
        {!loaded && <p className="tg-empty" role="status">Tours are temporarily unavailable. <a href={home}>Try again</a>.</p>}
        {loaded && projects.length === 0 && <p className="tg-empty">No tours are published right now. Come back soon.</p>}
        {loaded && query && matching.length === 0 && <p className="tg-empty">No matching projects. Try a different name or type of place.</p>}

        {featured && (
          <article className="tg-spot tg-reveal" aria-label={`Featured: ${featured.title}`}>
            <a className="tg-spot-media" href={hrefOf(featured)} tabIndex={-1} aria-hidden>
              {featured.cover
                // eslint-disable-next-line @next/next/no-img-element -- the API's pictures aren't set up for next/image
                ? <img src={apiUrl(featured.cover)!} alt="" style={{ objectPosition: featured.coverPos ?? undefined }} />
                : <span className="tg-card-ph"><span>{featured.title.trim()[0]}</span></span>}
              <span className="tg-vf tg-vf-on" />
              <span className="tg-chip tg-chip-mono tg-spot-badge"><span className="tg-dot" /> Live</span>
            </a>
            <div className="tg-spot-body">
              <p className="tg-kicker">
                Featured{featured.kind && KIND[featured.kind] ? ` · ${KIND[featured.kind]}` : ''}
                {featured.updatedAt ? ` · ${month.format(new Date(featured.updatedAt))}` : ''}
              </p>
              <h3>{featured.title}</h3>
              {featured.line && <p className="tg-spot-line">{featured.line}</p>}
              <ul className="tg-spot-spaces">
                {featured.spaces.slice(0, 4).map((s) => {
                  const body = (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {s.thumb && !s.pending ? <img src={apiUrl(s.thumb)!} alt="" loading="lazy" /> : <span className="tg-thumb-ph" aria-hidden />}
                      <span>
                        <strong>{s.title}</strong>
                        <small>{s.pending ? 'Coming soon' : (KIND_WORDS[s.format]?.[0] ?? 'Space')}</small>
                      </span>
                      {!s.pending && <Arrow />}
                    </>
                  );
                  return <li key={s.id}>{s.pending ? <span className="is-soon">{body}</span> : <a href={spaceHref(featured, s.id)}>{body}</a>}</li>;
                })}
              </ul>
              {featured.spaces.length > 4 && <p className="tg-more">and {plural(featured.spaces.length - 4, 'more space')}</p>}
              <div className="tg-spot-cta">
                <a className="tg-btn" href={hrefOf(featured)}>
                  {featured.single ? 'Walk in' : `Explore ${plural(openSpaces(featured).length, 'space')}`} <Arrow />
                </a>
                {!featured.single && sites.has(featured.id) && (
                  <a className="tg-btn tg-btn-ghost" href={siteHref(featured.id)}>Their website ↗</a>
                )}
              </div>
            </div>
          </article>
        )}

        {rest.length > 0 && (
          <ul className="tg-grid">
            {rest.map((p, i) => {
              const open = openSpaces(p).length;
              const kind = (p.kind && KIND[p.kind]) || (p.single ? 'Single space' : null);
              const body = (
                <>
                  <span className="tg-card-media">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.cover ? <img src={apiUrl(p.cover)!} alt="" loading="lazy" decoding="async" style={{ objectPosition: p.coverPos ?? undefined }} /> : <span className="tg-card-ph" aria-hidden><span>{p.title.trim()[0]}</span></span>}
                    <span className="tg-vf" aria-hidden />
                    <span className="tg-card-top">
                      {kind ? <span className="tg-chip">{kind}</span> : <span />}
                      <span className="tg-chip tg-chip-mono">{open ? plural(open, 'space') : 'Coming soon'}</span>
                    </span>
                    <span className="tg-card-head">
                      <span className="tg-card-title">{p.title}</span>
                      {p.line && <span className="tg-card-line">{p.line}</span>}
                    </span>
                  </span>
                  <span className="tg-card-foot">
                    <span className="tg-card-spaces">{p.spaces.map((s) => s.title).join(' · ')}</span>
                    <span className="tg-go">{!open ? 'Soon' : p.single ? 'Walk in' : 'Explore'}{open > 0 && <Arrow />}</span>
                  </span>
                </>
              );
              return (
                <li key={p.id} className="tg-cell tg-reveal" style={{ '--i': i } as React.CSSProperties}>
                  {open
                    ? <a className="tg-card" href={hrefOf(p)}>{body}</a>
                    : <div className="tg-card is-pending" aria-label={`${p.title}: coming soon`}>{body}</div>}
                  {!p.single && sites.has(p.id) && <a className="tg-site" href={siteHref(p.id)}>Their website ↗</a>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section id="how" className="tg-section tg-how" aria-labelledby="tg-how">
        <div className="tg-head tg-reveal">
          <div>
            <p className="tg-kicker">How it works</p>
            <h2 id="tg-how">A visit, before the visit</h2>
          </div>
        </div>
        <ol className="tg-steps">
          <li className="tg-reveal">
            <h3>Pick a place</h3>
            <p>Each tour is a real place we captured in 3D, room by room, so what you see is what is there.</p>
          </li>
          <li className="tg-reveal">
            <h3>Walk it in 3D</h3>
            <p>Drag to look around and move from view to view. It runs in the browser on a phone or a computer: nothing to install.</p>
          </li>
          <li className="tg-reveal">
            <h3>Ask from inside</h3>
            <p>A question about a room or a date goes straight to the place, from the space you are standing in.</p>
          </li>
        </ol>
      </section>

      <section className="tg-cta tg-reveal" aria-labelledby="tg-cta">
        <div>
          <p className="tg-kicker">For hotels, colleges and heritage sites</p>
          <h2 id="tg-cta">Put your place here, in 3D.</h2>
          <p>We capture the place, build the tour and publish it here and on your own website, with enquiries from inside every room.</p>
        </div>
        <div className="tg-ctas">
          <a className="tg-btn" href={`${SITE_URL}/contact`}>Get your place in 3D <Arrow /></a>
          <a className="tg-btn tg-btn-ghost" href={`${SITE_URL}/work`}>See our work</a>
        </div>
      </section>

      <footer className="tg-foot">
        <div className="tg-foot-in">
          <a className="tg-brand" href={`${SITE_URL}/`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/favicon.png" alt="" width={18} height={18} />
            <span>RCAAS Technology</span>
          </a>
          <nav aria-label="More">
            <a href={`${SITE_URL}/`}>rcaas.tech</a>
            <a href={`${SITE_URL}/contact`}>Contact</a>
            <a href={`${SITE_URL}/privacy`}>Privacy</a>
          </nav>
          <span>Tours captured and published by RCAAS · {new Date().getFullYear()}</span>
        </div>
      </footer>
    </div>
  );
}
