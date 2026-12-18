'use client';

import { useRef, useState } from 'react';
import { pictureFor, setPicture, shownPictureFor } from '../../scene/sceneDoc';
import { liveViewpoints } from '../../scene/viewpoints';
import { apiUrl } from '../../../lib/api';
import type { EditorApi } from '../../../@types/app.types';
import { Section } from './controls';

/** Largest picture sent: the server takes 512 KB and 4096 px (routes/scenes.js track-preview). */
const MAX_BYTES = 500 * 1024;
const MAX_WIDTH = 1280;
const dataBytes = (url: string) => Math.ceil(((url.length - url.indexOf(',') - 1) * 3) / 4);

/** A picked photo as a JPEG data URL, at most 1280 px wide and under 500 KB, or an error sentence. */
export async function pictureFromFile(file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPEG, PNG or WebP picture.');
  if (file.size > 25 * 1024 * 1024) throw new Error('That picture is over 25 MB. Choose a smaller one.');
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('That file could not be read as a picture.');
  if (bitmap.width < 320 || bitmap.height < 160) { bitmap.close(); throw new Error('That picture is too small: at least 320 × 160 pixels.'); }
  const k = Math.min(1, MAX_WIDTH / bitmap.width);
  const c = document.createElement('canvas');
  c.width = Math.round(bitmap.width * k); c.height = Math.round(bitmap.height * k);
  c.getContext('2d')!.drawImage(bitmap, 0, 0, c.width, c.height);
  bitmap.close();
  for (const q of [0.85, 0.72, 0.6, 0.48]) {
    const url = c.toDataURL('image/jpeg', q);
    if (dataBytes(url) <= MAX_BYTES) return url;
  }
  throw new Error('That picture is too detailed to send. Try a smaller one.');
}

/** The space's picture (2026-12-18): its card on the projects pages, its link preview and the
 *  tour's loading screen. Its own, or automatic (the first camera track's picture). Saved with
 *  the draft as a file, never inline; visitors see a change only after the next publish. */
export function PictureSection({ sceneId, editor }: { sceneId: string; editor: EditorApi }) {
  const own = pictureFor(sceneId);
  const shown = shownPictureFor(sceneId);
  const frames = [...new Map(liveViewpoints(sceneId).filter((v) => v.thumb).map((v) => [v.thumb!, v.label])).entries()];
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const capture = () => {
    const url = editor.snapshot(MAX_WIDTH);
    if (!url) return setError('The view could not be captured. Try again once the space has loaded.');
    if (dataBytes(url) > MAX_BYTES) return setError('That view is too detailed to send. Try a simpler view.');
    setError(''); setPicture(sceneId, url);
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    try { setPicture(sceneId, await pictureFromFile(f)); setError(''); }
    catch (e) { setError((e as Error).message); }
    finally { if (file.current) file.current.value = ''; }
  };

  return (
    <Section title="Picture">
      <figure className="ed2-pic">
        {/* eslint-disable-next-line @next/next/no-img-element -- a draft picture, private to the team: plain img with the session */}
        {shown ? <img src={apiUrl(shown)!} alt="" /> : <span className="ed2-pic-ph">No picture yet</span>}
        <figcaption className="ed2-muted ed2-fine">
          {own ? (own.startsWith('data:') ? 'Your picture (saves with the space)' : 'Your picture')
            : shown ? 'Automatic: the first camera track’s picture' : 'Automatic: add a camera track, or choose one below'}
        </figcaption>
      </figure>
      <div className="ed2-row">
        <button onClick={capture} title="Use what the 3D view shows now">Use this view</button>
        <button onClick={() => file.current?.click()}>Upload…</button>
        <button onClick={() => { setPicture(sceneId, null); setError(''); }} disabled={!own}>Automatic</button>
      </div>
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Upload a picture for the space"
        onChange={(e) => pick(e.target.files?.[0])} />
      {frames.length > 0 && (
        <>
          <div className="ed2-lbl" style={{ marginTop: 10 }}>Or a camera track’s picture</div>
          <div className="ed2-pic-frames" role="group" aria-label="Camera track pictures">
            {frames.map(([thumb, label]) => (
              <button key={thumb} className={own === thumb ? 'on' : ''} aria-pressed={own === thumb}
                title={label} aria-label={`Use the picture of ${label}`} onClick={() => { setPicture(sceneId, thumb); setError(''); }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a draft picture, private to the team */}
                <img src={apiUrl(thumb)!} alt="" />
              </button>
            ))}
          </div>
        </>
      )}
      {error && <p className="ed2-warn ed2-fine" role="alert">{error}</p>}
      <p className="ed2-muted ed2-fine">Shown on project cards, link previews and the tour’s loading screen. Visitors see a change after you publish.</p>
    </Section>
  );
}
