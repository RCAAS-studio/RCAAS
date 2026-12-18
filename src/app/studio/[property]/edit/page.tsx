'use client';

import dynamic from 'next/dynamic';
import { use, useEffect, useState } from 'react';
import { getProperty, getScenes, LAST_PROJECT_KEY } from '../../../../lib/api';
import { hydrateScenes, scopeToProperty } from '../../../../features/scene/scenes';
import { useStudioSession } from '../../../../features/auth/useStudioSession';
import { applyTheme } from '../../../../lib/uiConfig';
import { projectToursHref } from '../../../../lib/hosts';
import { StudioAccount } from '../../../../features/studio/StudioAccount';
import type { Property } from '../../../../@types/scene.types';
import '../../../../features/studio/editor.css';

// Client-only: LCCRender is a module singleton that breaks under a server render pass.
const App = dynamic(() => import('../../../../features/scene/App'), { ssr: false });

/** The narrowest window the editor opens in (its tree, view and inspector side by side). */
const EDITOR_MIN_WIDTH = 1024;

/** Under 1024 px: what the editor needs, and what works here instead (the project, its live tours,
 *  reservations, the account). No 3D is loaded. */
function DesktopOnly({ project: p }: { project: Property }) {
  const base = `/studio/${encodeURIComponent(p.id)}`;
  const f = p.features ?? { reservations: true, website: true };
  return (
    <div className="ed2">
      <main className="pl">
        <header className="pl-top">
          <nav className="ed2-crumb" aria-label="Breadcrumb">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the studio's pages load whole */}
            <a href="/studio">Projects</a><span aria-hidden>/</span><a href={base}>{p.title}</a><span aria-hidden>/</span><span className="ed2-crumb-here">Editor</span>
          </nav>
          <span className="pl-top-actions"><StudioAccount /></span>
        </header>
        <section className="pl-body">
          <div className="pl-empty ed2-desktop-only">
            <h1>The editor needs a wider screen</h1>
            <p>Placing hotspots, camera tracks and collision boxes needs the 3D view beside its panels: open this page on a computer or a tablet held sideways, at least {EDITOR_MIN_WIDTH} pixels wide.</p>
            <p className="pl-sub">On this device you can still open the project, its live tours{f.reservations !== false ? ', reservations' : ''}{f.website !== false ? ' and its website' : ''}.</p>
            <span className="ph-links">
              <a className="pl-btn pl-btn-main" href={base}>Open {p.title}</a>
              <a className="pl-btn" href={projectToursHref(p.address ?? p.id)} target="_blank" rel="noopener">Its live tours ↗</a>
              {f.reservations !== false && <a className="pl-btn" href={`${base}/reservations`}>Reservations</a>}
            </span>
            <p className="pl-sub">Widened the window? <button type="button" className="pl-link" onClick={() => location.reload()}>Reload</button></p>
          </div>
        </section>
      </main>
    </div>
  );
}

type Gate =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'offline'; message: string }
  | { kind: 'ready'; property: Property };

/**
 * The editor, inside one client's project (a "property" in code, §0.2):
 * /studio/<project>/edit, or ?space=<id> to open on that space (the project
 * home's space cards). The space list is scoped BEFORE the 3D mounts, so the
 * renderer never starts streaming another client's model. A project with no
 * spaces yet goes back to its home, which offers the upload.
 */
export default function PropertyEditorPage({ params }: { params: Promise<{ property: string }> }) {
  const { property: id } = use(params);
  const ok = useStudioSession(`/studio/${id}/edit`);
  const [gate, setGate] = useState<Gate>({ kind: 'loading' });
  // Desktop first (2026-12-18): under 1024 px the editor's panels leave no room for the view, so
  // the renderer isn't started at all. Decided once on opening: switching later would unmount the
  // page-singleton renderer mid-edit. The studio's own phone-size Preview window is let through.
  const [narrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < EDITOR_MIN_WIDTH
    && new URLSearchParams(location.search).get('preview') !== 'phone');

  useEffect(() => {
    if (!ok) return;
    (async () => {
      const p = await getProperty(id);
      if (!p) return setGate({ kind: 'missing' });
      // The client's staff have no spaces to edit here: their page is the reservations.
      if (p.access === 'staff') { location.replace(`/studio/${encodeURIComponent(p.id)}/reservations`); return; }
      // So the project list can show which one you were working in.
      try { localStorage.setItem(LAST_PROJECT_KEY, p.id); } catch { /* private mode */ }
      applyTheme(p.theme, p.title, p.info?.whatsapp ?? null, p.features); // so Preview shows the project's own branding
      hydrateScenes(await getScenes());
      const space = new URLSearchParams(location.search).get('space');
      if (!scopeToProperty(p.id, space)) { location.replace(`/studio/${encodeURIComponent(p.id)}`); return; }
      setGate({ kind: 'ready', property: p });
    })().catch((e: unknown) =>
      setGate({ kind: 'offline', message: e instanceof Error ? e.message : 'The studio server isn’t answering.' }));
  }, [ok, id]);

  if (!ok || gate.kind === 'loading') return <div className="ed2-boot">Opening the studio…</div>;
  if (gate.kind === 'ready' && narrow) return <DesktopOnly project={gate.property} />;
  if (gate.kind === 'ready') return <App property={gate.property} />;

  return (
    <div className="ed2">
      <main className="pl">
        <section className="pl-body">
          <div className="pl-empty">
            <h1>{gate.kind === 'missing' ? 'That project doesn’t exist' : 'The studio server isn’t answering'}</h1>
            <p>{gate.kind === 'missing' ? 'It may have been deleted, or the link is wrong. Pick one from the list.' : gate.message}</p>
            {gate.kind === 'offline' && <button className="pl-btn pl-btn-main" onClick={() => location.reload()}>Try again</button>}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the studio’s 3D renderer is a page singleton: leave with a full page load */}
            <a className="pl-btn" href="/studio">All projects</a>
          </div>
        </section>
      </main>
    </div>
  );
}
