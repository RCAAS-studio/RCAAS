import type { Metadata } from 'next';
import { connection } from 'next/server';
import { SERVER_API_URL, apiUrl, type GalleryProject } from '../../lib/api';
import { HOSTS, TOURS_HOST, projectToursHref, siteHref, tourHref } from '../../lib/hosts';
import { SITE_URL, shareMeta } from '../../lib/shareMeta';
import '../../features/tour/viewer.css';
import './[property]/hub.css';

/**
 * Every live tour, one card per project (2026-12-09): the home page of tours.rcaas.tech
 * (src/lib/hosts.ts rewrites its "/" here; rcaas.tech/gallery and studio.rcaas.tech/gallery
 * move here). A card opens the project's page; a space in no project opens its tour.
 * Server-rendered per request, in the project pages' look (hub.css), so a publish shows at once.
 */

async function load(): Promise<{ projects: GalleryProject[]; sites: Set<string> }> {
  const get = async <T,>(path: string): Promise<T[]> => {
    try {
      const r = await fetch(`${SERVER_API_URL}${path}`, { cache: 'no-store' });
      return r.ok ? await r.json() : [];
    } catch {
      return [];
    }
  };
  const [projects, sites] = await Promise.all([get<GalleryProject>('/api/gallery/projects'), get<{ id: string }>('/api/sites')]);
  return { projects, sites: new Set(sites.map((s) => s.id)) };
}

const home = TOURS_HOST ? `${HOSTS.tours!.origin}/` : `${SITE_URL}/t`;

export const metadata: Metadata = {
  ...shareMeta('Live 3D tours | RCAAS', 'Walk hotels, colleges and heritage sites in Nepal in 3D, from any phone. Every tour RCAAS has published, by project.', `${SITE_URL}/og.jpg`),
  alternates: { canonical: home }
};

export default async function ToursHome() {
  await connection();
  const { projects, sites } = await load();
  const spaces = projects.reduce((n, p) => n + p.spaces.filter((s) => !s.pending).length, 0);

  return (
    <div className="hub" style={{ '--gold': '#e11d48', '--gold-ink': '#fff', '--serif': 'var(--font-inter), Helvetica, sans-serif' } as React.CSSProperties}>
      <header className="hub-top">
        <a className="hub-brand" href={`${SITE_URL}/`} style={{ textDecoration: 'none' }}>RCAAS Live tours</a>
        <a className="hub-btn" href={`${SITE_URL}/contact`}>Get your place in 3D</a>
      </header>

      <section className="hub-spaces" aria-label="Projects">
        <p className="hub-kicker" style={{ color: 'var(--dim)' }}>{spaces} {spaces === 1 ? 'space' : 'spaces'} open now</p>
        <h1 style={{ margin: '0 0 28px', font: '600 clamp(36px, 5vw, 56px)/1.05 var(--serif)' }}>Walk in before you visit</h1>
        {projects.length === 0 ? (
          <p>No tours are published right now. Come back soon.</p>
        ) : (
          <ul>
            {projects.map((p) => {
              const open = p.spaces.filter((s) => !s.pending).length;
              const body = (
                <>
                  <span className="hub-card-img">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {p.cover ? <img src={apiUrl(p.cover)!} alt="" loading="lazy" /> : <span aria-hidden>{p.title.trim()[0]}</span>}
                  </span>
                  <span className="hub-card-txt">
                    <span className="hub-card-title">{p.title}</span>
                    {p.line && <span className="hub-card-tag">{p.line}</span>}
                    {!p.single && <span className="hub-card-tag">{p.spaces.map((s) => s.title).join(' · ')}</span>}
                    <span className="hub-card-go">{!open ? 'Coming soon' : p.single ? 'Walk in' : `Explore ${open} ${open === 1 ? 'space' : 'spaces'}`}</span>
                  </span>
                </>
              );
              return (
                <li key={p.id}>
                  {/* A plain <a>: the tour holds a page-singleton renderer and wants a full load. */}
                  {open
                    ? <a className="hub-card" href={p.single ? tourHref(p.id) : projectToursHref(p.address ?? p.id)}>{body}</a>
                    : <div className="hub-card is-pending">{body}</div>}
                  {!p.single && sites.has(p.id) && (
                    <a className="hub-card-go" href={siteHref(p.id)} style={{ display: 'inline-block', margin: '8px 4px 0' }}>Their website ↗</a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <footer className="hub-foot">
        <span>Tours by <a href={`${SITE_URL}/`}>RCAAS.tech</a></span>
      </footer>
    </div>
  );
}
