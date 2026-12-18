'use client';

import { useRef, useState } from 'react';
import { apiUrl, setProjectCover, uploadProjectCover } from '../../lib/api';
import { useEscape } from '../../hooks/useEscape';
import { toast } from '../../components/ui/Ask';
import type { Property } from '../../@types/scene.types';

/** A space as the cover picker sees it: its picture (the draft's own, else its published one). */
export interface CoverSpace { id: string; title: string; pic: string | null; live: boolean }

/** CSS object-position for a focal point (0–1 across and down). */
export const focus = (x = 0.5, y = 0.5) => `${Math.round(x * 100)}% ${Math.round(y * 100)}%`;

/** What a project's cover shows in the studio: the chosen picture, the chosen space's picture,
 *  else the first live space's (as the public pages pick it, server routes/scenes.js projectCover). */
export function coverOf(p: Property, spaces: CoverSpace[]): { src: string | null; pos?: string; auto: boolean } {
  const c = p.cover;
  if (c?.image) return { src: apiUrl(c.image), pos: focus(c.x, c.y), auto: false };
  const chosen = c?.space && spaces.find((s) => s.id === c.space && s.pic);
  if (chosen) return { src: apiUrl(chosen.pic), pos: focus(c.x, c.y), auto: false };
  return { src: apiUrl(spaces.find((s) => s.live && s.pic)?.pic ?? null), auto: true };
}

/** A picked photo made ready for the cover: JPEG, at most 2400 px wide and 3.5 MB (the server
 *  takes 4 MB and 640–4096 px). Throws a sentence for the owner. */
async function coverFromFile(file: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPEG, PNG or WebP picture.');
  if (file.size > 40 * 1024 * 1024) throw new Error('That picture is over 40 MB. Choose a smaller one.');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('That file could not be read as a picture.');
  if (bitmap.width < 640) { bitmap.close(); throw new Error('A cover needs a picture at least 640 pixels wide.'); }
  const k = Math.min(1, 2400 / bitmap.width);
  const c = document.createElement('canvas');
  c.width = Math.round(bitmap.width * k); c.height = Math.round(bitmap.height * k);
  c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  for (const q of [0.86, 0.76, 0.64]) {
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', q));
    if (blob && blob.size <= 3.5 * 1024 * 1024) return blob;
  }
  throw new Error('That picture is too detailed to send. Try a smaller one.');
}

type Choice = { kind: 'auto' } | { kind: 'space'; id: string } | { kind: 'image'; image: string };

/** Choose the project's cover (2026-12-18): automatic, one of its spaces' pictures, or a picture
 *  of its own, with the point that stays in view when the picture is cropped. Owner only. The
 *  cover shows on the studio's project cards, the project page and the tours list; visitors see
 *  it only once a space is live (server assetAccess.js). Nothing is deleted when it changes. */
export function CoverDialog({ project, spaces, onClose, onSaved }: { project: Property; spaces: CoverSpace[]; onClose: () => void; onSaved: () => void }) {
  useEscape(onClose);
  const c = project.cover;
  const [choice, setChoice] = useState<Choice>(c?.image ? { kind: 'image', image: c.image } : c?.space ? { kind: 'space', id: c.space } : { kind: 'auto' });
  const [uploaded, setUploaded] = useState<string | null>(c?.image ?? null);
  const [x, setX] = useState(c?.x ?? 0.5);
  const [y, setY] = useState(c?.y ?? 0.5);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const withPics = spaces.filter((s) => s.pic);
  const auto = spaces.find((s) => s.live && s.pic);
  const src = apiUrl(choice.kind === 'image' ? choice.image : choice.kind === 'space' ? spaces.find((s) => s.id === choice.id)?.pic ?? null : auto?.pic ?? null);
  const pos = choice.kind === 'auto' ? undefined : focus(x, y);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy('upload'); setError('');
    try {
      const image = (await uploadProjectCover(project.id, await coverFromFile(f)))?.image;
      if (!image) throw new Error('The server did not confirm the upload. Try again.');
      setUploaded(image); setChoice({ kind: 'image', image }); setX(0.5); setY(0.5);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That picture didn’t upload. Try again.');
    } finally {
      setBusy('');
      if (file.current) file.current.value = '';
    }
  };
  const aim = (e: React.MouseEvent<HTMLElement>) => {
    if (choice.kind === 'auto') return;
    const r = e.currentTarget.getBoundingClientRect();
    setX(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    setY(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
  };
  const save = async () => {
    setBusy('save'); setError('');
    try {
      await setProjectCover(project.id, choice.kind === 'auto' ? null
        : choice.kind === 'space' ? { space: choice.id, x, y } : { image: choice.image, x, y });
      toast(choice.kind === 'auto' ? 'The cover is automatic again.' : 'Cover saved.');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t save. Try again.');
      setBusy('');
    }
  };
  const live = spaces.some((s) => s.live);

  return (
    <div className="np-scrim" onClick={onClose}>
      <div className="pl-dialog pl-dialog-wide cv" role="dialog" aria-modal="true" aria-label={`Cover for ${project.title}`} onClick={(e) => e.stopPropagation()}>
        <header className="np-head">
          <h2>Cover</h2>
          <button className="np-x" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="pl-dialog-body cv-body">
          <div className="cv-previews">
            {[['Card', 'cv-card'], ['Banner', 'cv-banner']].map(([label, cls]) => (
              <figure key={cls} className={`cv-frame ${cls}`}>
                <div className={`cv-pic ${choice.kind === 'auto' ? '' : 'can-aim'}`} onClick={aim}
                  title={choice.kind === 'auto' ? undefined : 'Click the part that should stay in view'}>
                  {/* the studio's own pictures, private until a space is live: plain img with the session */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {src ? <img src={src} alt="" style={{ objectPosition: pos }} /> : <span className="cv-none">{project.title.slice(0, 1).toUpperCase()}</span>}
                  {src && choice.kind !== 'auto' && <i className="cv-dot" style={{ left: `${x * 100}%`, top: `${y * 100}%` }} aria-hidden />}
                </div>
                <figcaption className="pl-sub">{label}</figcaption>
              </figure>
            ))}
          </div>

          <fieldset className="cv-options">
            <legend className="ed2-lbl">Picture</legend>
            <label className="cv-opt">
              <input type="radio" name="cv" checked={choice.kind === 'auto'} onChange={() => setChoice({ kind: 'auto' })} />
              <span><b>Automatic</b><span className="pl-sub">{auto ? `The first live space’s picture (${auto.title}).` : 'The first live space’s picture, once one is published.'}</span></span>
            </label>
            {withPics.map((s) => (
              <label key={s.id} className="cv-opt">
                <input type="radio" name="cv" checked={choice.kind === 'space' && choice.id === s.id} onChange={() => setChoice({ kind: 'space', id: s.id })} />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={apiUrl(s.pic)!} alt="" className="cv-thumb" />
                <span><b>{s.title}</b><span className="pl-sub">{s.live ? 'Visitors see the published picture. Draft changes show after publishing.' : 'Not live yet: shown once it’s published.'}</span></span>
              </label>
            ))}
            {uploaded && (
              <label className="cv-opt">
                <input type="radio" name="cv" checked={choice.kind === 'image'} onChange={() => setChoice({ kind: 'image', image: uploaded })} />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={apiUrl(uploaded)!} alt="" className="cv-thumb" />
                <span><b>Your picture</b><span className="pl-sub">Uploaded for this project.</span></span>
              </label>
            )}
            <div className="ph-links">
              <button className="pl-btn" onClick={() => file.current?.click()} disabled={!!busy}>{busy === 'upload' ? 'Uploading…' : uploaded ? 'Upload another picture…' : 'Upload a picture…'}</button>
            </div>
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Upload a cover picture" onChange={(e) => pick(e.target.files?.[0])} />
            <p className="pl-sub">JPEG, PNG or WebP, at least 640 pixels wide. Large photos are made smaller before they’re sent.</p>
          </fieldset>

          {choice.kind !== 'auto' && src && (
            <fieldset className="cv-aim">
              <legend className="ed2-lbl">What stays in view</legend>
              <p className="pl-sub">Click the previews, or move these.</p>
              <label>Across <input type="range" min={0} max={1} step={0.01} value={x} onChange={(e) => setX(Number(e.target.value))} /></label>
              <label>Down <input type="range" min={0} max={1} step={0.01} value={y} onChange={(e) => setY(Number(e.target.value))} /></label>
            </fieldset>
          )}
          {error && <p className="ed2-warn ed2-fine" role="alert">{error}</p>}
        </div>
        <footer className="np-foot">
          <p className="pl-sub np-note">{live ? 'Shown on project cards, the project page and the tours list.' : 'Visitors see it once a space is live; until then only your team does.'}</p>
          <button className="pl-btn" onClick={onClose}>Cancel</button>
          <button className="pl-btn pl-btn-main" onClick={save} disabled={!!busy || (choice.kind !== 'auto' && !src)}>{busy === 'save' ? 'Saving…' : 'Save cover'}</button>
        </footer>
      </div>
    </div>
  );
}
