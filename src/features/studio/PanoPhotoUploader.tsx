'use client';

import { useEffect, useRef, useState } from 'react';
import { checkImage360, isPanoImageFile, uploadImage360 } from './upload';
import { saveScene } from '../../lib/api';
import { blankSceneDoc } from '../scene/sceneDoc';
import { hydrateScenes } from '../scene/scenes';
import { formatBytes, freeSceneId, slugify } from './Uploader';
import type { SceneDoc } from '../../@types/scene.types';
import type { UploadResult } from '../../@types/upload.types';

/**
 * 360 photos, several at once (2026-12-08): each photo becomes a space of its
 * own in the project, named from its file (editable), all filed under one
 * optional location ("Main building"). Each is checked here first (picture,
 * 2:1, size), then uploaded and created one after another, so a bad file
 * leaves the rest. Link them with portal hotspots in the editor.
 */
interface Row {
  key: string;
  file: File;
  title: string;
  preview: string;
  state: 'checking' | 'ready' | 'invalid' | 'uploading' | 'done' | 'error';
  pct?: number;
  error?: string;
  sceneId?: string;
  asset?: UploadResult;
}

const titleFrom = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'View';

export function PanoPhotoUploader({ propertyId, onCreated }: { propertyId: string | null; onCreated: (sceneId: string) => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [place, setPlace] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const run = useRef<AbortController | null>(null);
  const [over, setOver] = useState(false);

  const patch = (key: string, p: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)));

  // previews are object URLs: let them go with the dialog
  const urls = useRef<string[]>([]);
  useEffect(() => () => { run.current?.abort(); urls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);

  const add = (files: File[]) => {
    const fresh = files.filter((f) => isPanoImageFile(f.name)).map((file) => {
      const preview = URL.createObjectURL(file);
      urls.current.push(preview);
      return { key: `${file.name}-${file.size}-${file.lastModified}`, file, title: titleFrom(file.name), preview, state: 'checking' as const };
    });
    const skipped = files.length - fresh.length;
    setRows((all) => [...all, ...fresh.filter((r) => !all.some((a) => a.key === r.key))]);
    for (const r of fresh) checkImage360(r.file).then((why) => patch(r.key, why ? { state: 'invalid', error: why } : { state: 'ready' }));
    if (skipped) setNote(`${skipped} file${skipped === 1 ? ' isn’t a picture' : 's aren’t pictures'} (JPEG, PNG or WebP) and ${skipped === 1 ? 'was' : 'were'} left out.`);
  };
  const [note, setNote] = useState('');

  const start = async () => {
    if (run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    let first: string | null = null;
    for (const r of rows.filter((x) => x.state === 'ready' || x.state === 'error')) {
      patch(r.key, { state: 'uploading', pct: 0, error: undefined });
      try {
        const up = r.asset ?? await uploadImage360(r.file, (p) => patch(r.key, { pct: p.bytesTotal ? Math.round((p.bytesSent / p.bytesTotal) * 100) : 0 }), { project: propertyId, signal: controller.signal });
        patch(r.key, { asset: up });
        controller.signal.throwIfAborted();
        const title = r.title.trim() || titleFrom(r.file.name);
        const id = freeSceneId(propertyId ? `${propertyId}-${slugify(title)}` : slugify(title));
        const doc: SceneDoc = {
          ...blankSceneDoc(id, title, { high: { assetId: up.assetId, meta: up.meta, bytes: up.bytes } }, propertyId, 'image360'),
          ...(place.trim() ? { building: place.trim() } : {})
        };
        await saveScene(id, doc, { createOnly: true });
        patch(r.key, { state: 'done', sceneId: id });
        first ??= id;
        // Register the new id only after its draft was created.
        hydrateScenes([{ ...doc, assetId: up.assetId, meta: up.meta, format: 'image360' }]);
      } catch (e) {
        patch(r.key, { state: 'error', error: controller.signal.aborted ? 'Upload paused. Select Add spaces to resume.' : e instanceof Error ? e.message : 'Upload failed. Try again.' });
      }
      if (controller.signal.aborted) break;
    }
    run.current = null;
    setBusy(false);
    if (first) setNote('Done. Open one in the editor to set where it faces, add hotspots, and link the photos to each other with portal hotspots.');
  };

  const ready = rows.filter((r) => r.state === 'ready' || r.state === 'error').length;
  const done = rows.filter((r) => r.state === 'done');

  return (
    <div className="up-pano">
      <p className="up-sub">
        360° photos from a 360 camera, exported as equirectangular JPEG, PNG or WebP (twice as wide as tall, up to 60 MB each).
        Each photo becomes its own space in this project. Pick several at once.
      </p>

      <div
        className={`up-slot up-slot-idle ${over ? 'up-slot-over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) add([...e.dataTransfer.files]); }}
      >
        <div className="up-browse-row">
          <button type="button" className="up-browse" onClick={() => pick.current?.click()} disabled={busy}>Drop 360 photos here or browse</button>
        </div>
        <input ref={pick} type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" multiple hidden
          onChange={(e) => { if (e.target.files) add([...e.target.files]); e.target.value = ''; }} />
      </div>

      {rows.length > 0 && (
        <>
          <label className="up-field">
            <span>Location <small>optional: a building or area, to group these in the tour</small></span>
            <input value={place} onChange={(e) => setPlace(e.target.value)} placeholder="Main building" disabled={busy} />
          </label>
          <ul className="up-pano-list">
            {rows.map((r) => (
              <li key={r.key} className={`up-pano-row is-${r.state}`}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a local preview (object URL) */}
                <img src={r.preview} alt="" />
                <div>
                  <input aria-label={`Name of the space for ${r.file.name}`} value={r.title} disabled={busy || r.state === 'done'}
                    onChange={(e) => patch(r.key, { title: e.target.value })} />
                  <p className="up-slot-hint">
                    {r.state === 'checking' && 'Checking…'}
                    {r.state === 'ready' && `${formatBytes(r.file.size)} · ready`}
                    {r.state === 'uploading' && `Uploading ${r.pct ?? 0}%`}
                    {r.state === 'done' && '✓ Added'}
                    {(r.state === 'invalid' || r.state === 'error') && <span className="up-slot-error">{r.error}</span>}
                  </p>
                </div>
                {!busy && r.state !== 'done' && (
                  <button type="button" className="up-x" aria-label={`Remove ${r.file.name}`} onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}>✕</button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {note && <p className="up-slot-hint" role="status">{note}</p>}

      <div className="up-pano-actions">
        {busy && <button type="button" className="up-browse" onClick={() => run.current?.abort()}>Pause uploads</button>}
        {done.length > 0 && !busy && (
          <button type="button" className="up-browse" onClick={() => onCreated(done[0].sceneId!)}>Open in the editor</button>
        )}
        <button type="button" className="up-create" disabled={busy || !ready} onClick={start}>
          {busy ? 'Uploading…' : ready ? `Add ${ready} ${ready === 1 ? 'space' : 'spaces'}` : 'Add spaces'}
        </button>
      </div>
    </div>
  );
}
