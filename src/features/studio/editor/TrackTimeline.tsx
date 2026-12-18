'use client';

import { useEffect, useRef, useState } from 'react';
import { moveWaypoint, updateSessionViewpoint } from '../../scene/viewpoints';
import { keyTimes } from '../../scene/trackPath';
import { apiUrl } from '../../../lib/api';
import { ask } from '../../../components/ui/Ask';
import type { EditorApi } from '../../../@types/app.types';
import type { Viewpoint } from '../../../@types/viewpoint.types';

const OPEN_KEY = 'rcaas-timeline-open';
const secs = (s: number) => `${s.toFixed(1)} s`;

/**
 * The selected camera track on a time rail (2026-12-18), along the foot of the view: play and
 * pause from the playhead, scrub, its keyframes where the camera faces each, and the edits a
 * track needs (move to the camera, reorder, insert, delete, length, pace). Every edit goes
 * through the viewpoint store, so undo/redo and the unsaved marker follow it as for the
 * inspector's. Keys pressed in it work it, not the camera (cameraInput.ts data-own-keys).
 * Keyframes are spaced evenly in the stored track (sceneDoc.ts), so there is no per-keyframe
 * timing to edit; a track's picture is the arrival view's.
 */
export function TrackTimeline({ ed, track, sceneId }: { ed: EditorApi; track: Viewpoint; sceneId: string }) {
  const editable = !!track.session;
  const n = track.path.length;
  const total = Math.max(0.4, track.seconds || 4);
  const times = keyTimes(track);
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) !== '0'; } catch { return true; } });
  const [playing, setPlaying] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [stale, setStale] = useState(false); // the arrival keyframe changed: its picture is the old one
  const uRef = useRef(0);
  const range = useRef<HTMLInputElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const marks = useRef<(HTMLButtonElement | null)[]>([]);

  // a new track starts at its start with nothing selected; leaving one ends its preview. Keyed on the
  // track alone: a new editor object (the renderer reloading) must not drop the selection or the playhead.
  const edRef = useRef(ed);
  useEffect(() => { edRef.current = ed; });
  useEffect(() => {
    uRef.current = 0; setSel(null); setStale(false); setPlaying(false);
    return () => edRef.current.pauseTrack();
  }, [track.id]);
  useEffect(() => { if (sel !== null && sel >= n) setSel(n ? n - 1 : null); }, [n, sel]);
  useEffect(() => { try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch { /* private mode */ } }, [open]);

  /** The playhead without a React render per frame: the range input and the clock are set directly. */
  const show = (u: number) => {
    uRef.current = u;
    if (range.current) range.current.value = String(Math.round(u * 1000));
    if (clock.current) clock.current.textContent = secs(u * total);
  };
  const toggle = () => {
    if (playing) { ed.pauseTrack(); return; }
    if (!n) return;
    setPlaying(true);
    ed.previewTrack(track, uRef.current, show, (arrived) => { setPlaying(false); if (arrived) show(1); });
  };
  const pick = (i: number, focus = false) => {
    setSel(i); show(times[i] ?? 0); ed.goToWp(track.id, i);
    if (focus) marks.current[i]?.focus();
  };
  const move = (i: number, dir: -1 | 1) => {
    if (!moveWaypoint(sceneId, track.id, i, dir)) return;
    if (i === n - 1 || i + dir === n - 1) setStale(true);
    setSel(i + dir);
  };
  const insert = (i: number) => {
    ed.insertWpAfter(track.id, i);
    if (i === n - 1) setStale(true);
    setSel(i + 1); show(keyTimes({ path: [...track.path, track.path[0]], ease: track.ease })[i + 1] ?? 1);
  };
  const remove = async (i: number) => {
    if (n < 2) return;
    if (!(await ask({ title: `Delete keyframe ${i + 1}?`, body: `The track keeps its other ${n - 1} ${n - 1 === 1 ? 'keyframe' : 'keyframes'}. Undo (Ctrl+Z) brings it back.`, action: 'Delete keyframe', danger: true }))) return;
    ed.removeWpFrom(track.id, i);
    if (i === n - 1) setStale(true);
    setSel(n - 2 >= 0 ? Math.min(i, n - 2) : null);
  };
  const onMarkKey = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (to !== null) { e.preventDefault(); if (to >= 0 && to < n) pick(to, true); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && editable) { e.preventDefault(); void remove(i); }
  };

  return (
    <section className={`ed2-tmln ${open ? '' : 'is-closed'}`} data-own-keys aria-label={`Timeline of ${track.label}`}
      onKeyDown={(e) => {
        // Space plays and pauses anywhere in the timeline except on a button (which it presses)
        if (e.key === ' ' && !(e.target as HTMLElement).closest('button, select, input[type=number]')) { e.preventDefault(); toggle(); }
      }}>
      <header className="ed2-tmln-head">
        <button type="button" className="ed2-tmln-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)} title={open ? 'Hide the timeline' : 'Show the timeline'}>
          <span aria-hidden>{open ? '▾' : '▸'}</span> Timeline
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {track.thumb && <img className="ed2-tmln-pic" src={apiUrl(track.thumb)!} alt="" title="The track’s picture: its arrival view" />}
        <b className="ed2-tmln-name">{track.label}</b>
        <button type="button" className="ed2-tmln-play" onClick={toggle} disabled={!n} aria-label={playing ? 'Pause' : 'Play from the playhead'}>
          {playing ? '❚❚' : '▶'}
        </button>
        <span className="ed2-tmln-clock" aria-live="off"><span ref={clock}>{secs(uRef.current * total)}</span> / {secs(total)}</span>
        {open && editable && (
          <span className="ed2-tmln-opts">
            <label>Length <input type="number" min={1} max={60} step={0.5} value={track.seconds || 4}
              onChange={(e) => { const x = Number(e.target.value); if (x >= 1 && x <= 60) ed.setViewSeconds(track.id, x); }} /> s</label>
            <label>Pace <select value={track.ease === 'linear' ? 'linear' : 'smooth'}
              onChange={(e) => updateSessionViewpoint(sceneId, track.id, { ease: e.target.value === 'linear' ? 'linear' : undefined })}>
              <option value="smooth">Smooth</option>
              <option value="linear">Even</option>
            </select></label>
          </span>
        )}
      </header>

      {open && (
        <>
          <div className="ed2-tmln-rail">
            <input ref={range} type="range" min={0} max={1000} step={1} defaultValue={0} disabled={!n}
              aria-label="Playhead" aria-valuetext={`${secs(uRef.current * total)} of ${secs(total)}`}
              onChange={(e) => { const u = Number(e.target.value) / 1000; show(u); ed.seekTrack(track, u); }} />
            <div className="ed2-tmln-marks" role="listbox" aria-label="Keyframes" aria-orientation="horizontal">
              {track.path.map((_, i) => (
                <button type="button" key={i} ref={(el) => { marks.current[i] = el; }} role="option" aria-selected={sel === i}
                  tabIndex={sel === i || (sel === null && i === 0) ? 0 : -1}
                  className={`ed2-tmln-mark ${sel === i ? 'on' : ''} ${i === n - 1 ? 'is-arrival' : ''}`}
                  style={{ left: `${(times[i] ?? 0) * 100}%` }}
                  aria-label={`Keyframe ${i + 1} of ${n}${i === n - 1 ? ', the arrival' : ''}, at ${secs((times[i] ?? 0) * total)}`}
                  onClick={() => pick(i)} onKeyDown={(e) => onMarkKey(e, i)}>
                  {i + 1}
                </button>
              ))}
            </div>
          </div>
          <div className="ed2-tmln-tools">
            {sel !== null && sel < n ? (
              <>
                <span className="ed2-tmln-sel">Keyframe {sel + 1}{sel === n - 1 ? ' (arrival)' : ''}</span>
                <button type="button" onClick={() => ed.goToWp(track.id, sel)} title="Take the camera there">Go</button>
                {editable && <>
                  <button type="button" onClick={() => { ed.setWpTo(track.id, sel); if (sel === n - 1) setStale(false); }} title="Move this keyframe to where the camera is now">Set here</button>
                  <button type="button" onClick={() => move(sel, -1)} disabled={sel === 0} aria-label="Move earlier">◀</button>
                  <button type="button" onClick={() => move(sel, 1)} disabled={sel === n - 1} aria-label="Move later">▶</button>
                  <button type="button" onClick={() => insert(sel)} title="A new keyframe here, from the camera now">＋ After</button>
                  <button type="button" className="ed2-tmln-del" onClick={() => remove(sel)} disabled={n < 2} title={n < 2 ? 'A track needs one keyframe' : 'Delete'}>Delete</button>
                </>}
              </>
            ) : (
              <span className="ed2-muted">{n ? 'Pick a keyframe to go there or edit it. Drag the playhead to look along the track.' : 'No keyframes yet.'}</span>
            )}
            {editable && <button type="button" className="ed2-tmln-add" onClick={() => { ed.appendWpTo(track.id); setStale(true); setSel(n); }}>＋ Keyframe at the end</button>}
            {!editable && <span className="ed2-muted">Baked in code: play and scrub only.</span>}
          </div>
          {stale && <p className="ed2-warn ed2-fine ed2-tmln-note">The arrival keyframe changed. Select it, then Set here, to retake the track’s picture.</p>}
        </>
      )}
    </section>
  );
}
