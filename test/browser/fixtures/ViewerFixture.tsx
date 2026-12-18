'use client';
import { useEffect, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useLccWalker } from '@/features/scene/useLccWalker';
import { useCameraDirector } from '@/features/scene/useCameraDirector';
import { createTour } from '@/features/scene/tourSequence';
import { TouchControls } from '@/features/scene/TouchControls';
import { touch } from '@/features/scene/mobileInput';
import { walkerCfg } from '@/features/scene/walkerConfig';
import { setVisitorMode } from '@/features/scene/navMode';
import { pointerPick, letGoAfterPick } from '@/features/scene/cameraInput';
import { RenderPacer, GlLostNotice, pacing } from '@/features/scene/renderLoop';
import { capsuleBoxPush } from '@/features/scene/collision';
import type { Viewpoint } from '@/@types/viewpoint.types';
import '@/features/tour/viewer.css';

/**
 * Copied into an isolated checkout by browser-test-server; never a real app
 * route. The real walker, flight director, guided-tour runner, joystick, idle
 * pacer and context-loss notice, wired as App.tsx wires them, over stand-in
 * collision (the XGRIDS SDK's per-frame update is a no-op with nothing
 * loaded): horizontal slabs, a flat floor at y = 0 unless a test sets more
 * storeys, and `ready` false for a scan whose collision hasn't streamed in.
 * `window.__fx` lets the test read the camera and drive the setup.
 */
type Fx = Record<string, unknown>;
const fx = (): Fx => ((window as unknown as { __fx?: Fx }).__fx ??= {});

type XYZ = { x: number; y: number; z: number };
/** A tilted walking surface (2026-12-18, walk physics tests): n·p + d = 0 with n a unit
 *  normal, over x and z ranges; the capsule is pushed out along n when closer than its radius. */
interface Plane { n: [number, number, number]; d: number; x: [number, number]; z: [number, number] }
const world = { ready: true, slabs: [0], planes: [] as Plane[], boxes: [] as { position: number[]; size: number[]; yaw: number }[] };
const floor = {
  hasCollision: () => true,
  getBounds: () => ({ min: { x: -20, y: 0, z: -20 }, max: { x: 20, y: Math.max(3, ...world.slabs), z: 20 } }),
  // a capsule wholly above a slab is pushed up onto it, otherwise down; planes and boxes
  // (collision.ts capsuleBoxPush, the studio's collision boxes) add their own pushes
  intersectsCapsule: ({ start, end, radius }: { start: XYZ; end: XYZ; radius: number }) => {
    if (!world.ready) return { hit: false };
    const a = Math.min(start.y, end.y), b = Math.max(start.y, end.y);
    let dy = 0;
    for (const h of world.slabs) {
      if (!(h > a - radius && h < b + radius)) continue;
      const push = a > h ? h - (a - radius) + 1e-6 : h - (b + radius) - 1e-6;
      if (Math.abs(push) > Math.abs(dy)) dy = push;
    }
    const sum = { x: 0, y: dy, z: 0 };
    for (const p of world.planes) {
      if (start.x < p.x[0] || start.x > p.x[1] || start.z < p.z[0] || start.z > p.z[1]) continue;
      const f = (q: XYZ) => p.n[0] * q.x + p.n[1] * q.y + p.n[2] * q.z + p.d;
      const dist = Math.min(f(start), f(end));
      if (dist >= radius || dist < -radius) continue;
      const k = radius - dist + 1e-6;
      sum.x += p.n[0] * k; sum.y += p.n[1] * k; sum.z += p.n[2] * k;
    }
    for (const box of world.boxes) {
      const d = capsuleBoxPush({ start, end, radius }, box);
      if (d) { sum.x += d.x; sum.y += d.y; sum.z += d.z; }
    }
    return sum.x || sum.y || sum.z ? { hit: true, delta: sum } : { hit: false };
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
  const drawn = useRef(0);
  useFrame(() => { drawn.current++; });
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
      world,
      frames: () => drawn.current,
      idle: () => pacing.idle,
      pos: () => camera.position.toArray(),
      quat: () => camera.quaternion.toArray(),
      setPos: (x: number, y: number, z: number) => walkerRef.current?.reset([x, y, z], 0),
      setPose: (x: number, y: number, z: number, yaw: number) => walkerRef.current?.reset([x, y, z], yaw),
      grounded: () => walkerRef.current?.grounded() ?? false,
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
  return <RenderPacer busy={flying} />;
}

export default function ViewerFixture() {
  const [flying, setFlying] = useState(false);
  const [controls, setControls] = useState(true);
  const [lang, setLang] = useState('en');
  const [name, setName] = useState('');
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    Object.assign(fx(), {
      flying: () => flying,
      setControls,
      setVisitorMode,
      walkerCfg,
      touch,
      active: () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName ?? null,
      loseContext: () => (canvas?.getContext('webgl2') as WebGL2RenderingContext | null)?.getExtension('WEBGL_lose_context')?.loseContext(),
    });
  }, [flying, canvas]);
  return <main style={{ position: 'fixed', inset: 0 }}>
    <Canvas style={{ position: 'absolute', inset: 0 }} frameloop="demand" onCreated={({ gl }) => setCanvas(gl.domElement)}
      camera={{ fov: 60, near: 0.25, far: 300, position: [0, 1.65, 3] }}>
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
    <GlLostNotice canvas={canvas} studio={false} />
  </main>;
}
