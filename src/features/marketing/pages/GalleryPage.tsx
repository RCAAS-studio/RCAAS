import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowUpRight, Globe, ImageOff } from 'lucide-react';
import { RoutePath } from '../types';
import { pageShellClass } from '../components/ui';
import { API_BASE_URL, getGalleryProjects, type GalleryProject } from '../../../lib/api';
import { projectToursHref, siteHref, tourHref } from '../../../lib/hosts';
import type { ModelFormat } from '../../../@types/scene.types';
import { srcSetFor } from '../data/images';

/* /gallery/: one card per project (GET /api/gallery/projects), not one per
 * space: a hotel's lobby, restaurant and hall are one project. A card opens
 * the project's own page (/t/<project>), which lists its spaces; a project
 * with a published website links to it from the same card. A space that
 * belongs to no project gets a card of its own that opens its tour. Links are
 * plain <a>: the tour and websites are their own pages with their own looks. */

type ClientSite = { id: string; title: string; line: string };

interface GalleryPageProps {
  onNavigate: (path: RoutePath) => void;
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' });

async function clientSites(): Promise<ClientSite[]> {
  const res = await fetch(`${API_BASE_URL}/api/sites`);
  return res.ok ? res.json() : [];
}

const KIND_WORDS: Record<ModelFormat, [string, string]> = {
  lcc2: ['3D scan', '3D scans'],
  glb: ['3D model', '3D models'],
  video360: ['360° video', '360° videos'],
  image360: ['360° photo', '360° photos']
};
/** { lcc2: 3, image360: 1 } → "3 3D scans · 1 360° photo" */
const whatsInside = (formats: GalleryProject['formats']) =>
  (Object.entries(formats) as [ModelFormat, number][])
    .map(([f, n]) => `${n} ${(KIND_WORDS[f] ?? ['space', 'spaces'])[n === 1 ? 0 : 1]}`)
    .join(' · ');

/** The cover, or a plain panel that says no picture is ready: never another project's. */
const Cover: React.FC<{ src: string | null }> = ({ src }) =>
  src ? (
    <img
      loading="lazy"
      decoding="async"
      src={`${API_BASE_URL}${src}`} srcSet={srcSetFor(`${API_BASE_URL}${src}`)}
      alt=""
      className="h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
    />
  ) : (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-zinc-500">
      <ImageOff className="w-6 h-6" aria-hidden="true" />
      <span className="text-[11px] font-mono uppercase tracking-wider">Preview coming soon</span>
    </span>
  );

const ProjectCard: React.FC<{ project: GalleryProject; site: boolean }> = ({ project: p, site }) => {
  const names = p.spaces.filter((s) => !s.pending).map((s) => s.title).filter(Boolean);
  return (
    <article className="group relative flex flex-col rounded-xl overflow-hidden border border-zinc-200 bg-white transition-colors hover:border-zinc-400">
      <div className="relative aspect-16/10 w-full overflow-hidden bg-zinc-100">
        <Cover src={p.cover} />
        {p.status && (
          <span className="absolute top-3 left-3 inline-flex items-center px-2 py-0.5 rounded bg-white/90 text-[10px] font-mono uppercase tracking-wider font-semibold text-zinc-800">
            {p.status === 'delivered' ? 'Completed' : 'In progress'}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-5">
        <h3 className="text-xl font-semibold font-display text-ink">
          {/* the whole card opens the project: the link stretches over it */}
          <a href={p.single ? tourHref(p.id) : projectToursHref(p.address ?? p.id)} className="after:absolute after:inset-0 focus-visible:outline-none">
            {p.title}
          </a>
        </h3>
        {p.line && <p className="text-sm text-muted line-clamp-2">{p.line}</p>}
        <p className="text-[11px] font-mono text-zinc-500">
          {whatsInside(p.formats)}{p.updatedAt ? ` · updated ${dateFmt.format(new Date(p.updatedAt))}` : ''}
        </p>
        {p.spaces.some((s) => s.pending) && (
          <p className="text-[11px] font-mono text-zinc-500">{p.spaces.filter((s) => s.pending).length} coming soon: still being prepared</p>
        )}
        {!p.single && names.length > 0 && (
          <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="Spaces in this project">
            {names.slice(0, 5).map((n, i) => (
              <li key={i} className="px-2 py-0.5 rounded-full border border-zinc-200 text-xs text-zinc-600">{n}</li>
            ))}
            {names.length > 5 && <li className="px-2 py-0.5 text-xs text-zinc-500">+{names.length - 5} more</li>}
          </ul>
        )}
        <div className="mt-auto pt-3 flex items-center gap-4 text-sm font-semibold">
          <span className="inline-flex items-center gap-1 text-ink">
            {p.single ? 'Walk in' : 'Explore the project'} <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
          </span>
          {site && !p.single && (
            <a href={siteHref(p.id)} className="relative z-10 inline-flex items-center gap-1 text-zinc-600 hover:text-ink">
              <Globe className="w-4 h-4" aria-hidden="true" /> Website
            </a>
          )}
        </div>
      </div>
    </article>
  );
};

export const GalleryPage: React.FC<GalleryPageProps> = ({ onNavigate }) => {
  const [projects, setProjects] = useState<GalleryProject[] | null | 'error'>(null);
  const [sites, setSites] = useState<ClientSite[]>([]);

  useEffect(() => {
    getGalleryProjects()
      .then((list) => setProjects(list ?? []))
      .catch(() => setProjects('error'));
    clientSites().then(setSites).catch(() => setSites([]));
  }, []);

  const list = Array.isArray(projects) ? projects : [];
  const spaceCount = list.reduce((n, p) => n + p.spaces.filter((s) => !s.pending).length, 0);
  const projectCount = list.filter((p) => !p.single).length;

  return (
    <div className={pageShellClass}>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs font-mono text-zinc-500 mb-8 sm:mb-12">
          <button onClick={() => onNavigate('/')} className="hover:text-zinc-900 transition-colors">
            Home
          </button>
          <span className="text-zinc-500">›</span>
          <span className="text-zinc-900 font-semibold">Live tours</span>
        </nav>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
          className="max-w-3xl mb-12 sm:mb-14"
        >
          <span className="text-xs font-mono uppercase tracking-wider text-accent-strong font-semibold block mb-2">Live tours</span>
          <h1 className="text-3xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-ink font-display">
            Places you can walk into right now
          </h1>
          <p className="mt-4 text-base sm:text-xl text-muted leading-relaxed">
            Each project is a real place we captured, published from our studio. Open one to explore its spaces. Nothing to install.
          </p>
          {list.length > 0 && (
            <p className="mt-6 text-xs font-mono text-zinc-500">
              {projectCount > 0 && `${projectCount} ${projectCount === 1 ? 'project' : 'projects'} · `}{spaceCount} {spaceCount === 1 ? 'space' : 'spaces'} open now
            </p>
          )}
        </motion.div>

        <section aria-label="Projects" className="mb-20">
          {projects === null && <p className="text-sm text-muted" role="status">Loading the projects…</p>}
          {projects === 'error' && (
            <p className="text-sm text-muted" role="alert">The tour server isn&apos;t answering right now. Try again in a moment.</p>
          )}
          {Array.isArray(projects) && projects.length === 0 && (
            <p className="text-sm text-muted">No project is published yet. New tours appear here as soon as they go live.</p>
          )}
          {list.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
              {list.map((p) => <ProjectCard key={p.id} project={p} site={sites.some((s) => s.id === p.id)} />)}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
