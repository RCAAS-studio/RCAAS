'use client';

import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useT } from '../../lib/i18n';

/**
 * Idle pacing. The Canvas runs frameloop="demand" and this keeps it drawing
 * every frame while anything happens: input, the camera moving, a load, a
 * flight, a 360 video. After IDLE_MS of nothing it draws on a timer at most
 * IDLE_FPS (22 measured in headless Chrome) instead of 60+, so a visitor reading a hotspot card doesn't keep
 * the GPU flat out. It never stops: LCCRender.update() still runs on every
 * drawn frame (streaming, LOD, sort), only less often while nothing moves,
 * and any input draws the next frame at once. Not measured on a phone yet.
 */
const IDLE_MS = 3000;
const IDLE_FPS = 30;
// Still idle after this long (reading a card, the tab left open): 10 frames a second is
// enough to finish streaming, and spares a laptop's GPU and battery (2026-12-08).
const DEEP_IDLE_MS = 20000;
const DEEP_IDLE_FPS = 10;

/** Read by the FPS monitor (useSceneManager): frames drawn on the idle timer say nothing about the device. */
export const pacing = { idle: false };

export function RenderPacer({ busy }: { busy: boolean }) {
  const invalidate = useThree((s) => s.invalidate);
  const camera = useThree((s) => s.camera);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const seen = useRef(new THREE.Matrix4());
  const activeAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeAt.current = performance.now();
    const wake = () => { activeAt.current = performance.now(); invalidate(); };
    const updateVisibility = () => {
      if (!document.hidden) { wake(); return; }
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const onMove = (e: PointerEvent) => { if (e.buttons) wake(); };
    const events = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'touchmove', 'resize'];
    for (const ev of events) window.addEventListener(ev, wake, { passive: true });
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('visibilitychange', updateVisibility);
    invalidate();
    return () => {
      for (const ev of events) window.removeEventListener(ev, wake);
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', updateVisibility);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      pacing.idle = false;
    };
  }, [invalidate]);

  useFrame(() => {
    if (document.hidden) { pacing.idle = true; return; }
    const now = performance.now();
    if (!seen.current.equals(camera.matrixWorld)) {
      seen.current.copy(camera.matrixWorld);
      activeAt.current = now;
    }
    pacing.idle = !busyRef.current && now - activeAt.current > IDLE_MS;
    if (!pacing.idle) invalidate();
    else if (!timer.current) {
      const fps = now - activeAt.current > DEEP_IDLE_MS ? DEEP_IDLE_FPS : IDLE_FPS;
      timer.current = setTimeout(() => { timer.current = null; invalidate(); }, 1000 / fps);
    }
  });
  return null;
}

/**
 * WebGL context loss (the GPU reset, the tab was dropped from video memory,
 * a phone ran short). three.js keeps the context restorable, but the XGRIDS
 * SDK documents nothing about it and keeps its own GPU data, so restoring the
 * splats in place would be a guess (CLAUDE.md rule 7). Say what happened and
 * offer a reload instead of a black screen. In the studio the reload goes
 * through its unsaved-changes warning (EditorTopBar beforeunload).
 */
export function GlLostNotice({ canvas, studio }: { canvas: HTMLCanvasElement | null; studio: boolean }) {
  const t = useT();
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!canvas) return;
    const onLost = () => setLost(true);
    canvas.addEventListener('webglcontextlost', onLost);
    return () => canvas.removeEventListener('webglcontextlost', onLost);
  }, [canvas]);
  if (!lost) return null;
  return (
    <div className="vw-failed vw-gl-lost" role="alert">
      <h2>{t('The 3D view stopped')}</h2>
      <p>
        {t('Your device’s graphics were reset, often from low memory or switching apps.')}{' '}
        {studio ? t('Save your edits, then reload.') : t('Reload to carry on.')}
      </p>
      <button type="button" className="vw-gl-reload" onClick={() => location.reload()}>{t('Reload')}</button>
    </div>
  );
}
