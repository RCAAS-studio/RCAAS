import { useCallback, useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { LCCRender } from '../../vendor/sdk/lcc-web-sdk.js';
import { SCENE_BY_ID, metaPath, spawnFor, firstScene, variantFor, isPanoFormat } from './scenes';
import { buildLoadOptions, tuneCameraForRoom, resolveTier } from './lccConfig';
import { persistMeasuredTier, createQualityWatch, logTierLine } from './deviceTier';
import { walkerCfg, scaleWalkerCfg } from './walkerConfig';
import { withColliders } from './collision';
import { collidersFor } from './sceneDoc';
import { pacing } from './renderLoop';
import type { Tier } from '../../@types/config.types';

/** The SDK's per-scene renderer handle (collision, raycast, bounds — untyped,
 *  see @types/vendor.d.ts) plus our own load bookkeeping. */
interface SceneEntry {
  id: string;
  /** 'mesh' = a 3D-model space: `renderer` is a MeshModel (meshModel.ts)
   *  with the same collision/bounds methods, and no LCCRender involved. */
  kind: 'lcc' | 'mesh';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor SDK renderer handle, see @types/vendor.d.ts
  renderer: any;
  mesh: THREE.Object3D | null;
  state: 'loading' | 'ready' | 'error';
  t0: number;
  abort: AbortController;
  loadMs?: number;
  unitScale?: number;
}

/**
 * Fallback guess for world-units-per-metre from the scan's bbox, used only when
 * a scene has no explicit `unitScale`. Lixel Studio exports are metric almost
 * without exception and the meta bbox is often inflated by stray splats far
 * from the room (bar-restro's spans ~58 units), so this defaults to 1 and only
 * scales up when the whole scan is clearly sub-metre. Set an explicit
 * `unitScale` in scenes.js for any scene that is genuinely not in metres.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor SDK renderer handle
function unitScaleFromBounds(renderer: any): number {
  try {
    const b = renderer?.getBounds?.();
    if (!b) return 1;
    const diag = Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
    if (!isFinite(diag) || diag <= 0) return 1;
    if (diag < 1.5) return Math.min(3 / diag, 20);
    return 1;
  } catch {
    return 1;
  }
}

/**
 * LCC is Z-up, Three is Y-up. Correct it on the MODEL, not the camera, so
 * gravity stays at -Y and every controller assumption stays simple. This exact
 * matrix is from the SDK's own three.html example.
 */
export const LCC_MODEL_MATRIX = new THREE.Matrix4(
  -1, 0, 0, 0,
   0, 0, 1, 0,
   0, 1, 0, 0,
   0, 0, 0, 1
);

/** A 3D model is converted upright, in metres, before upload
 *  (modelConvert.ts), so it gets no base correction. */
export const MESH_MODEL_MATRIX = new THREE.Matrix4();

/** Spaces loaded by our own code, not the XGRIDS SDK: a 3D model
 *  (meshModel.ts) or a 360 photo or video (panoModel.ts). */
const isMeshFormat = (f: string | undefined) => f === 'glb' || f === 'video360' || f === 'image360';

/**
 * Loads exactly ONE hotel scene at a time.
 *
 * The campus demo kept 5 rooms resident with LRU eviction and graph prefetch
 * because you could walk between them. These two scans are unrelated spaces
 * picked from a menu, so the rule is simpler and lighter: load the chosen
 * scene, unload whatever was loaded before, done.
 *
 * `LCCRender.load()` returns a per-scene renderer (collision, raycast,
 * setVisible); `LCCRender.unload(renderer)` calls destroyRenderer() internally,
 * which is what actually frees GPU memory.
 */
export function useSceneManager({ dev = false, appKey = null, onDowngrade }: {
  dev?: boolean; appKey?: string | null;
  /** The FPS monitor measured this device too slow: show it at `next` (App.tsx lowers the Canvas's pixel ratio; nothing reloads). */
  onDowngrade?: (next: Tier) => void;
} = {}) {
  const { scene, camera, gl } = useThree() as { scene: THREE.Scene; camera: THREE.PerspectiveCamera; gl: THREE.WebGLRenderer };

  // CLAUDE.md §8.1: a GUESS, corrected by measurement. tierRef is mutable
  // because the FPS monitor below can downgrade it once per visit. That no
  // longer reloads the space (2026-12-01): the open space stays as it is, the
  // Canvas draws fewer pixels at once (onDowngrade), and the next space loads
  // at the lower tier (useEnv).
  const resolved = useRef(resolveTier()).current; // { tier, guessed, source, deviceStorageKey }
  const tierRef = useRef(resolved.tier);
  const onDowngradeRef = useRef(onDowngrade);
  onDowngradeRef.current = onDowngrade;
  const quality = useRef<ReturnType<typeof createQualityWatch> | null>(null);
  quality.current ??= createQualityWatch((nextTier, medianFps) => {
    console.warn(`[tier] median ${medianFps.toFixed(1)}fps on "${tierRef.current}": showing it at "${nextTier}", no reload`);
    tierRef.current = nextTier;
    persistMeasuredTier(resolved.deviceStorageKey, nextTier);
    onDowngradeRef.current?.(nextTier);
  });

  const current = useRef<SceneEntry | null>(null);
  const [activeId, setActiveId] = useState(firstScene);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState(0);
  const [decoding, setDecoding] = useState(false);
  const [ready, setReady] = useState(false);
  // The last load failed (missing files, a network error). The viewer keeps
  // its chrome up so the visitor can pick another space instead of staring
  // at a black screen with no way out.
  const [failed, setFailed] = useState(false);
  // Why: the scan isn't on the server ('missing': not uploaded yet, or not copied here),
  // or anything else ('error': network, a broken file). The tour says which (2026-12-08).
  const [failReason, setFailReason] = useState<'missing' | 'error' | null>(null);
  // Surfaced as state (not read off the ref during render) so consumers
  // re-render when they land.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor SDK renderer handle
  const [renderer, setRenderer] = useState<any>(null);
  const [unitScale, setUnitScale] = useState(1);

  const load = useCallback(
    (sceneId: string) => {
      const conf = SCENE_BY_ID[sceneId];
      if (!conf) {
        console.error(`[scene] unknown scene "${sceneId}"`);
        return;
      }

      // The last space's frame-rate monitor goes with it: frames while this
      // one streams in say nothing about the device, and only the open space
      // may make a quality decision.
      quality.current!.reset();

      // Tear down the previous scene first — one renderer at a time.
      const prev = current.current;
      current.current = null;
      prev?.abort.abort();
      if (prev?.kind === 'mesh') {
        prev.renderer?.dispose();
      } else if (prev?.renderer) {
        LCCRender.unload(prev.renderer);
        if (prev.mesh?.parent) {
          prev.mesh.parent.remove(prev.mesh);
        }
      }

      const kind = isMeshFormat(conf.format) ? 'mesh' : 'lcc';
      const entry: SceneEntry = { id: sceneId, kind, renderer: null, mesh: null, state: 'loading', t0: performance.now(), abort: new AbortController() };
      current.current = entry;

      setActiveId(sceneId);
      setRenderer(null);
      setReady(false);
      setFailed(false);
      setFailReason(null);
      setLoading(true);
      setProgress(0);
      setDecoding(false);

      const tier = tierRef.current;
      // Loading the same space again (nothing does since quality changes stopped
      // reloading, 2026-12-01) keeps the visitor where they are (App.tsx too).
      if (prev?.id !== sceneId) camera.position.set(...spawnFor(sceneId).spawn);
      tuneCameraForRoom(camera, { outdoor: !!conf.outdoor, tier });

      const onLoaded = (mesh: THREE.Object3D) => {
        if (current.current !== entry || entry.state !== 'loading') return;
        entry.mesh = mesh;
        entry.state = 'ready';
        entry.loadMs = Math.round(performance.now() - entry.t0);

        // Bind the SDK's sorter/culler to this exact camera instance.
        if (kind === 'lcc') LCCRender.setCamera?.(camera);

        // World-units-per-metre: an explicit `unitScale` in scenes.js wins;
        // otherwise measure the scan's bbox. The measurement drives eye
        // height, speeds, collision radius, gravity and the near plane, so a
        // wrong value here is what makes you fall through the floor or spawn
        // in the ceiling.
        const measured = unitScaleFromBounds(entry.renderer);
        const u = typeof conf.unitScale === 'number' && Number.isFinite(conf.unitScale) && conf.unitScale > 0
          ? conf.unitScale
          : measured;
        scaleWalkerCfg(u);
        // A 360 video is one point of view: look round, don't walk (the next
        // space's scaleWalkerCfg puts the speed back).
        if (isPanoFormat(conf.format)) walkerCfg.speed = 0;
        // a 360 space zooms by field of view (useLccWalker); every space opens at the normal one
        walkerCfg.pano = isPanoFormat(conf.format);
        camera.fov = 60;
        const b = entry.renderer?.getBounds?.();
        if (b) {
          const diag = Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
          walkerCfg.far = Math.max(diag * 4, 60 * u);
        }
        camera.near = walkerCfg.near;
        camera.far = walkerCfg.far;
        camera.updateProjectionMatrix();
        entry.unitScale = u;

        // CLAUDE.md §8.1: one log line every load, tier + why. Also arms the
        // measured-downgrade monitor (sampled in the useFrame below): once per
        // visit, and only with something lower to fall to ('low' can still
        // give up a phone's pixel budget, deviceTier canvasDpr).
        logTierLine({ tier, guessed: resolved.guessed, downgraded: quality.current!.downgraded(), variant: kind === 'lcc' ? variantFor(conf, tier) : 'high' });
        // the visitor's own pick (the tour's Quality menu) is never downgraded behind their back
        quality.current!.arm(tier, resolved.source !== 'manual' && (tier !== 'low' || gl.getPixelRatio() > 0.75));

        if (dev) {
          window.__LCC = LCCRender;
          window.__scene = entry.renderer;
          window.__camera = camera;
          console.log(
            `[scene] "${sceneId}" ready in ${entry.loadMs}ms`,
            `\n  collision=${!!entry.renderer?.hasCollision?.()}`,
            `shCoef=${!!entry.renderer?.hasShcoef?.()}`,
            `env=${!!entry.renderer?.hasEnvironment?.()}`,
            b ? `\n  bounds=${JSON.stringify(b)}` : '',
            `\n  unitScale=${u.toFixed(3)} ${conf.unitScale ? '(pinned in scenes.js)' : `(auto; bbox fallback = ${measured.toFixed(2)})`}`,
            `\n  eyeHeight=${walkerCfg.eyeHeight.toFixed(2)} radius=${walkerCfg.radius.toFixed(2)}`,
            `near=${walkerCfg.near.toFixed(3)} far=${walkerCfg.far.toFixed(0)}`
          );
        }
        setProgress(1);
        setDecoding(false);
        setUnitScale(u);
        // The author's collision boxes join the scan's own collision here, once.
        setRenderer(withColliders(entry.renderer, () => collidersFor(sceneId)));
        setReady(true);
        setLoading(false);
      };
      const onProgress = (p: number) => {
        if (current.current === entry && entry.state === 'loading' && Number.isFinite(p)) {
          setProgress((value) => Math.max(value, Math.min(1, p)));
        }
      };
      const onError = () => {
        if (current.current !== entry || entry.state !== 'loading') return;
        entry.state = 'error';
        setFailReason('error');
        setFailed(true);
        setLoading(false);
        console.error(`[scene] "${sceneId}" failed to load — ${metaPath(sceneId, tier)}`);
        // Its file missing reads differently from a network error: ask the server once.
        fetch(metaPath(sceneId, tier), { method: 'HEAD', credentials: 'include', signal: entry.abort.signal })
          .then((r) => { if (current.current === entry && r.status === 404) setFailReason('missing'); })
          .catch(() => { /* offline: an error it is */ });
      };

      if (kind === 'mesh') {
        // A 3D model (.glb): three's GLTFLoader, a handle with the SDK renderer's methods
        // (meshModel.ts); a 360 video, the same handle (panoModel.ts). Imported
        // on demand so LCC spaces never load either.
        (conf.format === 'video360'
          ? import('./panoModel').then(({ loadPanoVideo }) => loadPanoVideo(metaPath(sceneId, tier), entry.abort.signal))
          : conf.format === 'image360'
          // no wider than the GPU takes, and 4096 on the low tier (phones, integrated graphics)
          ? import('./panoModel').then(({ loadPanoImage }) => loadPanoImage(
            metaPath(sceneId, tier), onProgress, Math.min(gl.capabilities.maxTextureSize, tier === 'low' ? 4096 : 8192),
            entry.abort.signal, () => { if (current.current === entry) setDecoding(true); }
          ))
          : import('./meshModel').then(({ loadMeshModel }) => loadMeshModel(metaPath(sceneId, tier), onProgress)))
          .then((model) => {
            if (current.current !== entry) { model.dispose(); return; } // superseded mid-load
            scene.add(model.root);
            entry.renderer = model;
            onLoaded(model.root);
          })
          .catch(onError);
        return;
      }

      entry.renderer = LCCRender.load(
        buildLoadOptions({
          camera, scene, renderer: gl, canvas: gl.domElement, THREE,
          dataPath: metaPath(sceneId, tier),
          modelMatrix: LCC_MODEL_MATRIX,
          appKey,
          visible: true,
          tier
        }),
        onLoaded,
        onProgress,
        onError
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tierRef/resolved/quality are refs, stable identity
    [scene, camera, gl, appKey, dev]
  );

  const select = useCallback(
    (sceneId: string) => {
      if (sceneId === current.current?.id) return;
      load(sceneId);
    },
    [load]
  );
  /** Load the open space again, after a failure or a stall. */
  const retry = useCallback(() => { if (current.current) load(current.current.id); }, [load]);

  // Initial load + teardown.
  useEffect(() => {
    load(firstScene());
    return () => {
      const last = current.current;
      current.current = null;
      last?.abort.abort();
      if (last?.kind === 'mesh') last.renderer?.dispose();
      LCCRender.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // CLAUDE.md §8.1 rule 6: verify the guess by measurement. Runs every frame,
  // but the monitor itself only checks its rolling window every ~5s and only
  // acts (downgrade, once, never upgrade) if it's stayed bad for 3 of them.
  // Frames drawn on the idle timer (renderLoop.tsx) are slow on purpose.
  useFrame((_, dt) => {
    if (!pacing.idle) quality.current?.sample(dt);
  });

  const conf = SCENE_BY_ID[activeId];

  return {
    activeId,
    activeName: conf?.name ?? '',
    tagline: conf?.tagline ?? '',
    loading,
    progress,
    decoding,
    ready,
    failed,
    failReason,
    select,
    retry,
    /** Pass to the walker so it only collides with the live scene. */
    renderer,
    unitScale,
    /** What the author transform sits on: LCC's Z-up fix, or nothing for a model (converted upright). */
    baseMatrix: isMeshFormat(conf?.format) ? MESH_MODEL_MATRIX : LCC_MODEL_MATRIX,
    stats: () => ({
      tier: tierRef.current,
      scene: activeId,
      renderers: LCCRender.getAllRenderers?.()?.length ?? 0,
      drawCalls: gl.info.render.calls,
      textures: gl.info.memory.textures,
      geometries: gl.info.memory.geometries,
      far: camera.far,
      loadMs: current.current?.loadMs ?? null
    })
  };
}
