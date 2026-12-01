'use client';
import { useEffect, useRef, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { useLccWalker } from '@/features/scene/useLccWalker';
import { useCameraDirector } from '@/features/scene/useCameraDirector';
import { createTour } from '@/features/scene/tourSequence';
import { TouchControls } from '@/features/scene/TouchControls';
import { touch } from '@/features/scene/mobileInput';
import { walkerCfg } from '@/features/scene/walkerConfig';
import { setVisitorMode } from '@/features/scene/navMode';
import { pointerPick, letGoAfterPick } from '@/features/scene/cameraInput';
import type { Viewpoint } from '@/@types/viewpoint.types';
import '@/features/tour/viewer.css';

/**
 * Copied into an isolated checkout by browser-test-server; never a real app
 * route. The real walker, flight director, guided-tour runner and joystick,
 * wired as App.tsx wires them, over a flat floor at y = 0 standing in for a
 * scan's collision (the XGRIDS SDK's per-frame update is a no-op with nothing
 * loaded). `window.__fx` lets the test read the camera and drive the setup.
 */
type Fx = Record<string, unknown>;
const fx = (): Fx => ((window as unknown as { __fx?: Fx }).__fx ??= {});

const floor = {
  hasCollision: () => true,
  getBounds: () => ({ min: { x: -20, y: 0, z: -20 }, max: { x: 20, y: 3, z: 20 } }),
  intersectsCapsule: ({ start, end, radius }: { start: { y: number }; end: { y: number }; radius: number }) => {
    const low = Math.min(start.y, end.y) - radius;
    return low < 0 ? { hit: true, delta: { x: 0, y: -low, z: 0 } } : { hit: false };
  },
};

const VIEWS: Viewpoint[] = [
  { id: 'v1', label: 'One', seconds: 0.5, path: [{ pos: [0, 1.65, -1], look: [0, 1.65, -3] }] },
  { id: 'v2', label: 'Two', seconds: 0.5, path: [{ pos: [1, 1.65, -1], look: [1, 1.65, -3] }] },
];

function Rig({ setFlying, flying }: { setFlying: (on: boolean) => void; flying: boolean }) {
  const { camera } = useThree();
  const walkerRef = useRef<ReturnType<typeof useLccWalker> | null>(null);
  const tourRef = useRef<ReturnType<typeof createTour> | null>(null);
  const phase = useRef<'idle' | 'flight' | 'pause' | 'ended'>('idle');
  const log = useRef({ indexes: [] as number[], ends: 0 });
  const { play, stop } = useCameraDirector({
    onArrive: () => walkerRef.current?.adoptCameraOrientation(),
    onInput: () => tourRef.current?.cancel()
  });
  const walker = useLccWalker({ renderer: floor, sceneId: 'fixture', enabled: !flying, pointerLock: true, alwaysControl: false });
  walkerRef.current = walker;
  tourRef.current ??= createTour({
    play: (vp, onDone) => {
      phase.current = 'flight';
      play(vp, { onDone: (arrived) => { if (arrived) phase.current = 'pause'; onDone(arrived); } });
    },
    stop,
    setFlying
  });
  useEffect(() => {
    Object.assign(fx(), {
      ready: true,
      pos: () => camera.position.toArray(),
      quat: () => camera.quaternion.toArray(),
      setPos: (x: number, y: number, z: number) => walkerRef.current?.reset([x, y, z], 0),
      // straight up into the air, without reset()'s floor snap
      lift: (y: number) => { camera.position.y = y; },
      phase: () => phase.current,
      indexes: () => log.current.indexes.slice(),
      ends: () => log.current.ends,
      running: () => !!tourRef.current?.running(),
      startTour: () => {
        log.current = { indexes: [], ends: 0 };
        tourRef.current?.start(VIEWS, {
          onIndex: (i) => log.current.indexes.push(i),
          onEnd: () => { log.current.ends++; phase.current = 'ended'; }
        });
      },
      // one camera flight, as a view card or the arrival glide starts one
      flyOnce: (seconds = 0.6) => {
        setFlying(true);
        play({ id: 'once', label: '', seconds, path: [{ pos: [0, 1.65, 0], look: [0, 1.65, -2] }] }, { onDone: () => setFlying(false) });
      },
    });
  }, [camera, play, stop, setFlying]);
  return null;
}

export default function ViewerFixture() {
  const [flying, setFlying] = useState(false);
  const [controls, setControls] = useState(true);
  const [lang, setLang] = useState('en');
  const [name, setName] = useState('');
  useEffect(() => {
    Object.assign(fx(), {
      flying: () => flying,
      setControls,
      setVisitorMode,
      walkerCfg,
      touch,
      active: () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null,
    });
  }, [flying]);
  return <main style={{ position: 'fixed', inset: 0 }}>
    <Canvas style={{ position: 'absolute', inset: 0 }} camera={{ fov: 60, near: 0.25, far: 300, position: [0, 1.65, 3] }}>
      <Rig setFlying={setFlying} flying={flying} />
    </Canvas>
    <div style={{ position: 'absolute', top: 8, right: 8, zIndex: 20, display: 'grid', gap: 4 }}>
      {/* wired exactly as the tour's language, building and place dropdowns */}
      <select aria-label="Language" value={lang} {...pointerPick}
        onChange={(e) => { setLang(e.target.value); letGoAfterPick(e.currentTarget); }}>
        <option value="en">English</option><option value="ne">नेपाली</option><option value="zh">中文</option>
      </select>
      <output data-testid="lang">{lang}</output>
      <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
    </div>
    <TouchControls visible={controls && !flying} />
  </main>;
}
