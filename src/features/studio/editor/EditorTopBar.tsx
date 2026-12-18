'use client';

import { ask } from "../../../components/ui/Ask";
import { useEffect, useRef, useState } from "react";
import { canRedo, canUndo, redo, undo } from "../history";
import { hasUnsavedChanges } from "../../scene/sceneDoc";
import { getProperties } from "../../../lib/api";
import { ThemeToggle } from "../../../components/ui/ThemeToggle";
import type { Property } from "../../../@types/scene.types";
import { PublishButton } from "../publishing/PublishButton";
import { SaveToServerButton } from './DraftControls';
import { StudioAccount } from '../StudioAccount';
import { manualTier, setManualTier, clearManualTier } from '../../scene/deviceTier';
import { detectTier } from '../../scene/lccConfig';

/** The tour at a phone's size (2026-10-13): this editor page in a 390×844 window,
 *  opened straight into Preview (App reads ?preview=phone), so the phone layout's
 *  media queries apply. It loads the saved draft, so unsaved edits aren't in it. */
async function openPhonePreview(sceneId: string) {
  if (hasUnsavedChanges(sceneId) && !(await ask({ title: 'Preview without your unsaved changes?', body: 'The phone preview opens the saved version of this space. Save first to see your latest edits in it.', action: 'Open the preview' }))) return;
  const u = new URL(location.href);
  u.searchParams.set('space', sceneId);
  u.searchParams.set('preview', 'phone');
  window.open(u.toString(), 'rcaas-phone-preview', 'popup,width=390,height=844');
}

/** One bar, left to right: where you are (home, project, the hierarchy below 1100 px),
 *  the tools (undo, redo, measure, phone preview, Preview), then the draft's state with
 *  Save and Publish, and this computer's settings and the account. Nothing in it wraps
 *  or hides the account from 1024 px up (2026-12-18). The tour's brand name, which sat
 *  here too, is edited under Look → Brand. */
export function TopBar({ onPreview, onMeasure, sceneId, property, treeOpen, onTree }: {
  onPreview: () => void; onMeasure: () => void; sceneId: string; property?: Property; treeOpen: boolean; onTree: () => void;
}) {
  return (
    <div className="ed2-top">
      {/* Plain <a>s, not <Link>: leaving the editor must tear the renderer
       *  down (LCCRender is a page singleton), which only a full load does. */}
      <a href={property ? `/studio/${encodeURIComponent(property.id)}` : '/studio'} className="ed2-home" aria-label="Project home" title="Project home">
        {/* the RCAAS mark: a viewfinder with a dot, as in the site's logo */}
        <svg viewBox="0 0 24 24" aria-hidden><path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15" /><circle cx="12" cy="12" r="3.4" /></svg>
      </a>
      {property && (
        <nav className="ed2-crumb" aria-label="Breadcrumb">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the studio’s 3D renderer is a page singleton: leave with a full page load */}
          <a href="/studio">Projects</a>
          <span aria-hidden>/</span>
          <ProjectSwitcher property={property} />
        </nav>
      )}
      <button className="ed2-phone ed2-layers" onClick={onTree} aria-pressed={treeOpen} aria-label="Hierarchy" title="Spaces, hotspots and tracks">
        <svg viewBox="0 0 24 24" aria-hidden><path d="M4 6h16M4 12h10M4 18h13" /></svg>
      </button>
      <span className="ed2-tools">
        <span className="ed2-undo">
          <button onClick={() => undo(sceneId)} disabled={!canUndo(sceneId)} title="Undo (Ctrl+Z)" aria-label="Undo">↶</button>
          <button onClick={() => redo(sceneId)} disabled={!canRedo(sceneId)} title="Redo (Ctrl+Y)" aria-label="Redo">↷</button>
        </span>
        <button className="ed2-phone" onClick={onMeasure} title="Measure a distance (M); correct the space's scale" aria-label="Measure">
          <svg viewBox="0 0 24 24" aria-hidden><path d="M3 15.5 15.5 3l5.5 5.5L8.5 21z" /><path d="M7 12l2 2M10 9l2 2M13 6l2 2" /></svg>
        </button>
        <button className="ed2-phone" onClick={() => openPhonePreview(sceneId)} title="Preview at phone size, in its own window (the saved version)" aria-label="Preview at phone size">
          <svg viewBox="0 0 24 24" aria-hidden><rect x="6.5" y="2.5" width="11" height="19" rx="2.5" /><path d="M10.5 18.5h3" /></svg>
        </button>
        <button className="ed2-preview" onClick={onPreview} title="Walk the space as visitors will see it">▶ Preview</button>
      </span>
      <span className="ed2-top-sep" aria-hidden />
      <SaveToServerButton sceneId={sceneId} />
      <PublishButton sceneId={sceneId} />
      <span className="ed2-top-sep" aria-hidden />
      <StudioQuality />
      <ThemeToggle className="ed2-theme" />
      <StudioAccount beforeLogout={() => confirmLeave(sceneId)} />
    </div>
  );
}

/** The browser's own "Leave site?" prompt while the open space has unsaved
 *  edits — switching project, the breadcrumb and a reload are all full page
 *  loads, and each would otherwise drop them silently. */
/** How heavy the 3D view is on this computer (2026-12-08): the tour's own setting, shared
 *  with it. Low loads a space's lighter export when it has one and draws fewer pixels: for
 *  laptops that run hot. The renderer is a page singleton (rule 6), so a change reloads. */
function StudioQuality() {
  const auto = { high: 'High', medium: 'Medium', low: 'Low' }[detectTier()];
  return (
    <label className="ed2-quality" title="Quality of the 3D view on this computer. The page reloads; unsaved edits are asked about first.">
      <select aria-label="3D quality" defaultValue={manualTier() ?? 'auto'} onChange={(e) => {
        const v = e.target.value;
        if (v === 'auto') clearManualTier(); else setManualTier(v as 'high' | 'medium' | 'low');
        location.reload();
      }}>
        <option value="auto">Quality: Auto{manualTier() ? '' : ` (${auto})`}</option>
        <option value="high">Quality: High</option>
        <option value="medium">Quality: Medium</option>
        <option value="low">Quality: Low (cooler, faster)</option>
      </select>
    </label>
  );
}

let leaveConfirmed = false;
/** Log out with unsaved edits: asked here once, so the browser doesn't ask again after the session is gone. */
async function confirmLeave(sceneId: string) {
  if (!hasUnsavedChanges(sceneId)) return true;
  leaveConfirmed = await ask({ title: 'Log out without saving?', body: 'This space has changes that aren’t saved to the server. Save first to keep them.', action: 'Log out', danger: true });
  return leaveConfirmed;
}

export function LeaveGuard({ dirty }: { dirty: boolean }) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { if (leaveConfirmed) return; e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  return null;
}

/**
 * The project you're in, always visible in the top bar. Click it to see every
 * project and jump to another. A plain <a> each: a project switch must be a
 * full page load so the renderer (a page singleton) starts clean.
 */
function ProjectSwitcher({ property }: { property: Property }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Property[] | null>(null);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    getProperties()
      .then((l) => setList(l ?? []))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load projects.'));
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  const spaces = (n = 0) => (n === 1 ? '1 space' : `${n} spaces`);

  return (
    <div className="ed2-switch" ref={ref}>
      <button
        className="ed2-crumb-here ed2-switch-btn" onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu" aria-expanded={open} title="Switch project"
      >
        <span className="ed2-switch-name">{property.title}</span>
        <svg viewBox="0 0 20 20" className={`ed2-caret ${open ? 'open' : ''}`} aria-hidden>
          <path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="ed2-switch-menu" role="menu" aria-label="Projects">
          <p className="ed2-switch-lbl">Projects</p>
          {!list && !error && <p className="ed2-muted ed2-fine">Loading…</p>}
          {error && <p className="ed2-warn ed2-fine">{error}</p>}
          {list?.map((p) => (p.id === property.id ? (
            <span key={p.id} className="ed2-switch-item is-current" aria-current="page">
              <span className="ed2-switch-tick" aria-hidden>✓</span>
              <span className="ed2-switch-name">{p.title}</span>
              <span className="ed2-switch-n">{spaces(p.spaceCount)}</span>
            </span>
          ) : (
            <a key={p.id} className="ed2-switch-item" href={`/studio/${p.id}`} role="menuitem">
              <span className="ed2-switch-tick" aria-hidden />
              <span className="ed2-switch-name">{p.title}</span>
              <span className="ed2-switch-n">{spaces(p.spaceCount)}</span>
            </a>
          )))}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the studio’s 3D renderer is a page singleton: leave with a full page load */}
          <a className="ed2-switch-all" href="/studio" role="menuitem">All projects</a>
        </div>
      )}
    </div>
  );
}
