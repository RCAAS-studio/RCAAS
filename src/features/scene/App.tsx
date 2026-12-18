'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useSceneManager } from './useSceneManager';
import { Gizmo, useSceneTransform } from '../studio/Gizmo';
import { ColliderBoxes } from '../studio/ColliderBoxes';
import { HotspotGizmo } from '../studio/HotspotGizmo';
import { transformFor, setTransform, IDENTITY } from './transform';
import { walkerCfg, frameAround, studioOrbitStep } from './walkerConfig';
import { createTour } from './tourSequence';
import { clearOrbitDistance, findFloorBelow, findStandingSpot, scanOf, surfaceDistance } from './collision';
import { useCameraDirector } from './useCameraDirector';
import { useLccWalker } from './useLccWalker';
import { spawnFor, setSessionSpawn, hydrateScenes, SCENE_BY_ID, firstScene, isPublicTour, isPanoFormat } from './scenes';
import { hasWebGL2, canvasDpr } from './deviceTier';
import { detectTier, tierProfile } from './lccConfig';
import { RenderPacer, GlLostNotice } from './renderLoop';
import type { Tier } from '../../@types/config.types';
import { EnquiryPanel } from '../enquiry/EnquiryPanel';
import { useVisitBeacon } from '../../lib/stats';
import '../tour/viewer.css';
import {
  liveViewpoints, subscribeViewpoints, exportViewpoints, poseWaypoint,
  newSessionViewpoint, updateSessionViewpoint, removeSessionViewpoint,
  appendWaypoint, removeWaypointFrom, setWaypointAt, insertWaypointAfter
} from './viewpoints';
import {
  hotspotsFor, addHotspot, updateHotspot, removeHotspot,
  placeHotspotAtCamera, exportSceneJSON, loadSceneDoc, addCollider, placeColliderAtCamera,
  lookFor, lookFilter, subscribeDoc
} from './sceneDoc';
import { projected } from '../hotspots/hotspotProjector';
import { resetNavMode, navMode, useNavMode } from './navMode';
import { touch, isTouchDevice } from './mobileInput';
import { Viewer } from '../tour/Viewer';
import { EditorShell } from '../studio/EditorShell';
import { editorActive } from './editorActive';
import { uiConfig, useUiConfig } from '../../lib/uiConfig';
import { getScenes } from '../../lib/api';
import { playClip, unlockAudio } from '../../lib/audio';
import { resolveAsset } from '../../lib/api';
import { mapPose, setMapGoto } from '../tour/floorMapData';
import type { EditorApi, ViewerState } from '../../@types/app.types';
import type { Viewpoint } from '../../@types/viewpoint.types';
import type { ProjectedHotspot } from '../../@types/hotspot.types';
import type { Property } from '../../@types/scene.types';

/* ================================================================== */
/* Inside the Canvas                                                   */
/* ================================================================== */

interface StageProps {
  onState: (s: ViewerState) => void;
  viewerMode: boolean;
  onDowngrade: (next: Tier) => void;
}

function Stage({ onState, viewerMode, onDowngrade }: StageProps) {
  const mgr = useSceneManager({ dev: (process.env.NODE_ENV !== 'production'), onDowngrade });
  const { camera, gl, scene } = useThree() as { camera: THREE.PerspectiveCamera; gl: THREE.WebGLRenderer; scene: THREE.Scene };

  const walkerRef = useRef<ReturnType<typeof useLccWalker> | null>(null);
  const [flying, setFlying] = useState(false);
  const [vpTick, bumpVp] = useReducer((n) => n + 1, 0);
  // The guided tour (tourSequence.ts). Camera input ends it, also in the pause
  // between two views, where no flight is running for the director to abort.
  const tourRef = useRef<ReturnType<typeof createTour> | null>(null);

  const { play, stop, preview, seek } = useCameraDirector({
    onArrive: () => walkerRef.current?.adoptCameraOrientation(),
    onInput: () => tourRef.current?.cancel()
  });

  const walker = useLccWalker({
    // the studio's camera passes through collision boxes (collision.ts scanOf); visitors and Preview bump into them
    renderer: viewerMode ? mgr.renderer : scanOf(mgr.renderer),
    sceneId: mgr.activeId,
    enabled: mgr.ready && !mgr.loading && !flying,
    pointerLock: viewerMode,
    alwaysControl: !viewerMode
  });
  walkerRef.current = walker;

  // The floor map (FloorMap.tsx): where the camera is in the scan's own
  // coordinates, every frame, and how to jump to a point on the plan.
  const mapP = useRef(new THREE.Vector3()).current, mapF = useRef(new THREE.Vector3()).current;
  useFrame(() => {
    const root: THREE.Object3D | undefined = mgr.renderer?.root;
    if (!root || !mgr.ready) { mapPose.ok = false; return; }
    root.worldToLocal(mapP.copy(camera.position));
    root.worldToLocal(mapF.set(0, 0, -1).applyQuaternion(camera.quaternion).add(camera.position));
    const fx = mapF.x - mapP.x, fy = mapF.y - mapP.y, l = Math.hypot(fx, fy) || 1;
    mapPose.x = mapP.x; mapPose.y = mapP.y; mapPose.fx = fx / l; mapPose.fy = fy / l; mapPose.ok = true;
  });
  useEffect(() => {
    setMapGoto((x, y, z) => {
      const root: THREE.Object3D | undefined = mgr.renderer?.root;
      const w = walkerRef.current;
      if (!root || !w) return;
      const p = root.localToWorld(new THREE.Vector3(x, y, z));
      w.reset([p.x, p.y, p.z], w.yaw());
    });
    return () => setMapGoto(null);
  }, [mgr.renderer]);

  useEffect(() => subscribeViewpoints(bumpVp), []);

  // The space's colour (sceneDoc lookFor): a CSS filter on the canvas, so it costs the SDK nothing.
  useEffect(() => {
    const apply = () => { gl.domElement.style.filter = lookFilter(lookFor(mgr.activeId)); };
    apply();
    return subscribeDoc(apply);
  }, [gl, mgr.activeId]);

  /**
   * Fly mode: circle the middle of the space, looking down on it. The middle
   * is taken from what was authored — every camera-track waypoint, or the
   * start view — not from the scan's bounds, which stray splats inflate
   * (§14). The camera is aimed high and far; the walker then pulls it in to
   * the first wall or ceiling in the way (collision.ts clearOrbitDistance),
   * so indoors it circles just under the ceiling and outdoors it stays up in
   * the air. Called on entering Fly, on Reset, and when a new space opens
   * while flying.
   */
  const openFloor = useRef(new Map<string, { x: number; y: number; z: number } | null>());
  /** Orbit: frame the room — circle its middle at eye level. (Fly is free
   *  flight and needs no framing; it takes off from where you are.) */
  const frameAerial = useCallback(() => {
    const pts: [number, number, number][] = [];
    for (const vp of liveViewpoints(mgr.activeId)) for (const w of vp.path) pts.push(w.pos);
    if (!pts.length) {
      // No tracks: the start view may still be the placeholder, anywhere at
      // all. Use the open floor nearest the middle of the scan instead — the
      // walker's own "somewhere to stand" search — found once per space.
      let spot = openFloor.current.get(mgr.activeId);
      if (spot === undefined) {
        const r = mgr.renderer;
        spot = r ? findStandingSpot(r, r.getBounds?.(), { eyeHeight: walkerCfg.eyeHeight, radius: walkerCfg.radius }) : null;
        openFloor.current.set(mgr.activeId, spot);
      }
      pts.push(spot ? [spot.x, spot.y, spot.z] : spawnFor(mgr.activeId).spawn);
    }
    const f = frameAround(pts, walkerCfg.unitScale || 1);
    if (!f) return; // nothing finite to circle: keep the camera where it is
    const c = new THREE.Vector3(...f.target);
    walkerCfg.orbitDist = f.dist;
    walkerCfg.orbitTarget = f.target;
    camera.quaternion.setFromEuler(new THREE.Euler(-0.15, walkerRef.current?.yaw?.() ?? 0, 0, 'YXZ'));
    camera.position.copy(c).addScaledVector(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion), -walkerCfg.orbitDist);
    camera.updateMatrixWorld();
    walkerRef.current?.adoptCameraOrientation();
  }, [camera, mgr.activeId, mgr.renderer]);

  // The studio's Orbit tool (Scene pane → Movement mode) circles the space
  // it's in, framed like the visitor's Orbit: when Orbit is chosen and when
  // another space opens (walkerConfig.ts studioOrbitStep).
  const studioOrbitFramed = useRef<string | null>(null);
  useFrame(() => {
    const s = studioOrbitStep(studioOrbitFramed.current, {
      studio: !viewerMode, mode: walkerCfg.mode, ready: mgr.ready && !mgr.loading && !!mgr.renderer, sceneId: mgr.activeId
    });
    studioOrbitFramed.current = s.framed;
    if (s.frame) frameAerial();
  });

  // Enter Fly or Orbit: remember where the visitor was. Orbit then frames the
  // room; Fly takes off from right here, like an Unreal viewport. Leave both:
  // put them back exactly where they were (or at the start view, if they
  // changed space meanwhile).
  const nav = useNavMode();
  const aerialKind = viewerMode ? (nav.flyEnabled ? 'fly' : nav.orbitEnabled ? 'orbit' : null) : null;
  const preFly = useRef<{ p: THREE.Vector3; q: THREE.Quaternion } | null>(null);
  const wasAerial = useRef<'fly' | 'orbit' | null>(null);
  useEffect(() => {
    if (aerialKind === wasAerial.current) return;
    const from = wasAerial.current;
    wasAerial.current = aerialKind;
    if (aerialKind) {
      tourRef.current?.cancel();
      stop();
      setFlying(false);
      if (!from) preFly.current = { p: camera.position.clone(), q: camera.quaternion.clone() };
      if (aerialKind === 'orbit') frameAerial();
      else walkerRef.current?.adoptCameraOrientation();
    } else if (preFly.current) {
      camera.position.copy(preFly.current.p);
      camera.quaternion.copy(preFly.current.q);
      camera.updateMatrixWorld();
      walkerRef.current?.adoptCameraOrientation();
      preFly.current = null;
    } else {
      const { spawn, yaw } = spawnFor(mgr.activeId);
      walkerRef.current?.reset(spawn, yaw);
    }
  }, [aerialKind, camera, frameAerial, stop, mgr.activeId]);
  // Saved tracks, hotspots and placement for whichever space is open.
  // The public tour reads the published copy; the studio (and its Preview) the draft.
  useEffect(() => { loadSceneDoc(mgr.activeId, isPublicTour() ? 'published' : 'draft'); }, [mgr.activeId]);
  useVisitBeacon(mgr.activeId);
  useSceneTransform(mgr.renderer, mgr.activeId, mgr.unitScale, mgr.baseMatrix);

  // A view with narration plays it as the camera sets off (lib/audio: silent but captioned while muted).
  const narrate = (vp: Viewpoint) => { const url = vp.audio ? resolveAsset(vp.audio) : null; if (url) playClip(url, vp.transcript || null); };
  const playViewport = useCallback(
    (vp: Viewpoint) => { setFlying(true); narrate(vp); play(vp, { onDone: () => setFlying(false) }); },
    [play]
  );
  // One tour runner for the Stage's lifetime: play and stop are stable callbacks.
  tourRef.current ??= createTour({
    play: (vp, onDone) => { narrate(vp); play(vp, { onDone }); },
    stop,
    setFlying
  });
  const stopFly = useCallback(() => {
    tourRef.current?.cancel(); stop(); setFlying(false);
  }, [stop]);

  const playSequence = useCallback(
    (list: Viewpoint[], on: { onIndex?: (i: number) => void; onEnd?: () => void } = {}) => tourRef.current?.start(list, on),
    []
  );

  // A day/night switch: the same place in another scan, so the view carries over.
  const carry = useRef<{ p: THREE.Vector3; q: THREE.Quaternion } | null>(null);

  /**
   * The tour's arrival (Viewer.tsx): each space is first seen from a step
   * back and up from its start view, looking at the same spot. That's what
   * streams in behind the start screen. arrive() then glides into the start
   * view. The step back stops at the first wall behind (collision.ts), so it
   * never looks at the room from outside. A 360 video has one point of view
   * and reduced motion means no glide: those just start where they start.
   */
  const arrival = useRef<Viewpoint | null>(null);
  const standBack = () => {
    const u = walkerCfg.unitScale || 1;
    const yaw = walkerRef.current?.yaw() ?? 0;
    const at = camera.position.clone();
    const fwd = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    const look = at.clone().addScaledVector(fwd, 3 * u);
    arrival.current = { id: 'arrive', label: '', seconds: 2.6, path: [{ pos: at.toArray(), look: look.toArray() }] };
    if (isPanoFormat(SCENE_BY_ID[mgr.activeId]?.format) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      arrival.current = null;
      // No glide to set the view: face the start view, level, now. (It kept the camera's
      // first lookAt, tilted 30° down, until the visitor's first drag: 2026-12-08.)
      camera.rotation.set(0, 0, 0);
      camera.rotateY(yaw);
      camera.updateMatrixWorld();
      walkerRef.current?.adoptCameraOrientation();
      return;
    }
    // Mostly back, barely up: a splat looks its best near where the scanner
    // walked, and streaky from well above it.
    const back = fwd.clone().negate().add(new THREE.Vector3(0, 0.18, 0)).normalize();
    const r = mgr.renderer;
    const room = r?.hasCollision?.() ? clearOrbitDistance(r, at, back.clone().negate(), 2.4 * u, walkerCfg.radius, 0) : 2.4 * u;
    camera.position.addScaledVector(back, room * 0.85);
    camera.lookAt(look);
    camera.updateMatrixWorld();
    walkerRef.current?.adoptCameraOrientation();
  };

  // New scene -> cancel flight, drop the walker at its spawn, and reopen in
  // viewpoints mode (CLAUDE.md §6.1 — walk must never carry over from the
  // space before it, or become the default by accident). Fly is the one
  // exception: browsing floors from above (the layers rail) stays aerial.
  // The space it last settled in: loading that same space again is not a
  // visit, so the visitor keeps their place, their mode and any flight
  // (quality changes no longer reload a space at all, 2026-12-01).
  const settledIn = useRef<string | null>(null);
  useEffect(() => {
    if (settledIn.current === mgr.activeId) return;
    if (mgr.ready) settledIn.current = mgr.activeId;
    tourRef.current?.cancel(); // the views were the last space's
    stop();
    setFlying(false);
    const stayAerial = viewerMode && (navMode.flyEnabled || navMode.orbitEnabled);
    const kept = carry.current;
    if (!stayAerial && !kept) resetNavMode();
    preFly.current = null; // the old space's pose means nothing here
    arrival.current = null;
    if (mgr.ready && kept) {
      carry.current = null;
      walkerRef.current?.reset([kept.p.x, kept.p.y, kept.p.z]);
      camera.quaternion.copy(kept.q);
      camera.updateMatrixWorld();
      walkerRef.current?.adoptCameraOrientation();
    } else if (mgr.ready) {
      const { spawn, yaw } = spawnFor(mgr.activeId);
      walkerRef.current?.reset(spawn, yaw);
      if (stayAerial && navMode.orbitEnabled) frameAerial();
      else if (viewerMode && !stayAerial) standBack();
    }
  }, [mgr.activeId, mgr.ready, stop]); // eslint-disable-line react-hooks/exhaustive-deps -- frameAerial follows activeId

  const editor = useMemo((): EditorApi => {
    const yaw = () => walkerRef.current?.yaw?.() ?? 0;
    // a view's picture, with the space's colour on it as visitors see it. At most 640 px wide
    // (2026-12-03): the whole canvas made ~300 KB pictures that ride in every save of the space.
    const snapshot = (maxWidth = 640) => {
      try {
        const src = gl.domElement, k = Math.min(1, maxWidth / src.width);
        const c = document.createElement('canvas');
        c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
        const g = c.getContext('2d')!;
        g.filter = src.style.filter || 'none';
        g.drawImage(src, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', 0.7);
      } catch { return undefined; }
    };
    return {
      snapshot,
      getPose: () => ({
        x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw: yaw()
      }),
      copySpawn: () => {
        const p = camera.position;
        const line = `spawn: [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}], yaw: ${yaw().toFixed(2)},`;
        navigator.clipboard?.writeText(line);
        console.log('[scene] ' + line);
      },
      setSceneSpawn: () => {
        const p = camera.position;
        setSessionSpawn(mgr.activeId, [p.x, p.y, p.z], yaw());
      },
      setBackground: (hex: string) => {
        try { gl.setClearColor(hex); scene.background = new THREE.Color(hex); } catch { /* mid-type */ }
      },
      // --- camera tracks (the Views filmstrip) ---
      newViewFromPose: (label) =>
        newSessionViewpoint(mgr.activeId, {
          label, seconds: 3.5, path: [poseWaypoint(camera)], thumb: snapshot()
        }),
      updateViewToCurrent: (id) =>
        updateSessionViewpoint(mgr.activeId, id, { path: [poseWaypoint(camera)], thumb: snapshot() }),
      appendWpTo: (id) => appendWaypoint(mgr.activeId, id, camera),
      removeWpFrom: (id, i) => removeWaypointFrom(mgr.activeId, id, i),
      insertWpAfter: (id, i) => insertWaypointAfter(mgr.activeId, id, i, camera),
      previewTrack: (vp, from, onTick, onDone) => {
        tourRef.current?.cancel();
        setFlying(true); // the walker steps aside, as for a flight
        preview(vp, { from, onTick, onDone: (arrived) => { setFlying(false); onDone(arrived); } });
      },
      pauseTrack: () => { stop(); setFlying(false); },
      seekTrack: (vp, u) => { tourRef.current?.cancel(); seek(vp, u); setFlying(false); },
      setWpTo: (id, i) => {
        setWaypointAt(mgr.activeId, id, i, camera);
        // the last waypoint is where the view arrives: its thumbnail follows it
        if (i === (liveViewpoints(mgr.activeId).find((v) => v.id === id)?.path.length ?? 0) - 1) {
          updateSessionViewpoint(mgr.activeId, id, { thumb: snapshot() });
        }
      },
      goToWp: (id, i) => {
        const w = liveViewpoints(mgr.activeId).find((v) => v.id === id)?.path[i];
        if (!w) return;
        stop();
        camera.position.set(...w.pos);
        camera.lookAt(...w.look);
        camera.updateMatrixWorld();
        walkerRef.current?.adoptCameraOrientation();
      },
      renameView: (id, label) => updateSessionViewpoint(mgr.activeId, id, { label }),
      setViewSeconds: (id, s) => updateSessionViewpoint(mgr.activeId, id, { seconds: Number(s) || 3 }),
      removeViewpoint: (id) => removeSessionViewpoint(mgr.activeId, id),
      play: (vp) => playViewport(vp),
      playSequence,
      stopSequence: () => { tourRef.current?.cancel(); stop(); setFlying(false); },
      exportAll: () => exportViewpoints(),
      // --- hotspots ---
      addHotspot: (type) => addHotspot(mgr.activeId, camera, type, mgr.renderer),
      updateHotspot: (id, patch) => updateHotspot(mgr.activeId, id, patch),
      removeHotspot: (id) => removeHotspot(mgr.activeId, id),
      placeHotspotAtCamera: (id) => placeHotspotAtCamera(mgr.activeId, id, camera, mgr.renderer),
      lookAtHotspot: (id) => {
        const h = hotspotsFor(mgr.activeId).find((x) => x.id === id);
        if (!h) return;
        camera.lookAt(h.position[0], h.position[1], h.position[2]);
        camera.updateMatrixWorld();
        walkerRef.current?.adoptCameraOrientation();
      },
      addCollider: () => addCollider(mgr.activeId, camera, mgr.renderer),
      placeColliderAtCamera: (id) => placeColliderAtCamera(mgr.activeId, id, camera, mgr.renderer),
      exportScene: () => exportSceneJSON(mgr.activeId),
      // --- model placement (§7.2) ---
      resetTransform: () => setTransform(mgr.activeId, IDENTITY),
      dropToFloor: () => {
        if (!mgr.renderer) return 'The model is still loading.';
        const shape = { eyeHeight: walkerCfg.eyeHeight, radius: walkerCfg.radius };
        const p = camera.position;
        const at = findFloorBelow(mgr.renderer, p.x, p.z, p.y, p.y - 40 * (walkerCfg.unitScale || 1), shape);
        if (!at) return 'No floor under this view. Move over the floor and try again.';
        const floorY = at.y - shape.eyeHeight;
        const t = transformFor(mgr.activeId);
        setTransform(mgr.activeId, { position: [t.position[0], t.position[1] - floorY, t.position[2]] });
        camera.position.y -= floorY; // keep the same view of the model
        return `Floor moved to 0 m (it was at ${floorY.toFixed(2)} m).`;
      },
      // --- measuring and "take me there" (2026-10-13) ---
      surfaceAt: (x, y) => {
        const r = scanOf(mgr.renderer);
        if (!r) return null;
        const rect = gl.domElement.getBoundingClientRect();
        const dir = new THREE.Vector3(((x / rect.width) * 2) - 1, 1 - ((y / rect.height) * 2), 0.5).unproject(camera).sub(camera.position).normalize();
        const u = walkerCfg.unitScale || 1;
        const rad = 0.004 * u;
        const hit = surfaceDistance(r, camera.position, dir, 60 * u, rad);
        if (hit === null) return null;
        const d = hit + rad; // the probe ball touches one radius short of the surface
        const p = camera.position;
        return [p.x + dir.x * d, p.y + dir.y * d, p.z + dir.z * d];
      },
      toScreen: (p) => {
        const rect = gl.domElement.getBoundingClientRect();
        const v = new THREE.Vector3(...p).project(camera);
        return { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height, front: v.z < 1 };
      },
      // the same bridge as the tour's floor map (mapPose): the scan root's own frame
      toScan: (p) => {
        const root: THREE.Object3D | undefined = mgr.renderer?.root;
        return root ? root.worldToLocal(new THREE.Vector3(...p)).toArray() : null;
      },
      fromScan: (p) => {
        const root: THREE.Object3D | undefined = mgr.renderer?.root;
        return root ? root.localToWorld(new THREE.Vector3(...p)).toArray() : null;
      },
      goToHotspot: (id) => {
        const h = hotspotsFor(mgr.activeId).find((x) => x.id === id);
        const r = scanOf(mgr.renderer);
        if (!h) return;
        const u = walkerCfg.unitScale || 1;
        const at = new THREE.Vector3(...h.position);
        // stand back from it towards where the camera is now, short of any wall in between
        const back = new THREE.Vector3(camera.position.x - at.x, 0, camera.position.z - at.z);
        if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
        back.normalize();
        const room = r ? surfaceDistance(r, at, back, 1.8 * u, 0.25 * u) : null;
        const step = room === null ? 1.8 * u : Math.max(0.4 * u, room - 0.3 * u);
        const stand = at.clone().addScaledVector(back, step);
        const floor = r ? findFloorBelow(r, stand.x, stand.z, at.y + 1.5 * u, at.y - 6 * u, { eyeHeight: walkerCfg.eyeHeight, radius: walkerCfg.radius }) : null;
        stand.y = floor ? floor.y : at.y;
        playViewport({ id: `go-${id}`, label: h.label, seconds: 2, path: [{ pos: [stand.x, stand.y, stand.z], look: [at.x, at.y, at.z] }] });
      }
    };
  }, [camera, gl, scene, mgr.activeId, mgr.renderer, playViewport, playSequence, stop, preview, seek]);

  useEffect(() => {
    onState({
      activeId: mgr.activeId,
      activeName: mgr.activeName,
      tagline: mgr.tagline,
      loading: mgr.loading,
      progress: mgr.progress,
      decoding: mgr.decoding,
      ready: mgr.ready,
      failed: mgr.failed,
      failReason: mgr.failReason,
      retry: mgr.retry,
      unitScale: mgr.unitScale,
      flying,
      viewpoints: liveViewpoints(mgr.activeId),
      select: mgr.select,
      selectKeepingView: (id) => {
        carry.current = { p: camera.position.clone(), q: camera.quaternion.clone() };
        mgr.select(id);
      },
      playViewport,
      arrive: () => { const a = arrival.current; arrival.current = null; if (a) playViewport(a); },
      stopFly,
      flyReset: () => {
        if (navMode.orbitEnabled) { frameAerial(); return; }
        const home = preFly.current;
        if (home) {
          camera.position.copy(home.p);
          camera.quaternion.copy(home.q);
        } else {
          const { spawn, yaw } = spawnFor(mgr.activeId);
          camera.position.set(...spawn);
          camera.quaternion.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
        }
        camera.updateMatrixWorld();
        walkerRef.current?.adoptCameraOrientation();
      },
      editor
    });
  }, [
    mgr.activeId, mgr.activeName, mgr.tagline, mgr.loading, mgr.progress, mgr.decoding,
    mgr.ready, mgr.failed, mgr.failReason, mgr.retry, mgr.unitScale, mgr.select, flying, vpTick, playViewport, stopFly, frameAerial, editor, onState
  ]);

  return (
    <>
      <RenderPacer busy={!mgr.ready || mgr.loading || flying || SCENE_BY_ID[mgr.activeId]?.format === 'video360'} />
      <HotspotProjector sceneId={mgr.activeId} ready={mgr.ready} />
      {!viewerMode && <Gizmo sceneId={mgr.activeId} />}
      {!viewerMode && <ColliderBoxes sceneId={mgr.activeId} renderer={mgr.renderer} />}
      {!viewerMode && mgr.ready && !mgr.loading && !flying && <HotspotGizmo sceneId={mgr.activeId} />}
    </>
  );
}

/** Projects the active scene's hotspots to screen pixels each frame for the
 *  DOM markers. Runs after the walker (child component -> later useFrame). */
function HotspotProjector({ sceneId, ready }: { sceneId: string; ready: boolean }) {
  const { camera, size } = useThree();
  const idRef = useRef(sceneId);
  idRef.current = sceneId;
  const p = useRef(new THREE.Vector3()).current;

  useFrame(() => {
    const list: ProjectedHotspot[] = [];
    for (const h of ready ? hotspotsFor(idRef.current) : []) {
      p.set(h.position[0], h.position[1], h.position[2]);
      const dist = p.distanceTo(camera.position) / (walkerCfg.unitScale || 1);
      p.project(camera);
      list.push({
        id: h.id, type: h.type, label: h.label, dist,
        x: (p.x * 0.5 + 0.5) * size.width,
        y: (-p.y * 0.5 + 0.5) * size.height,
        onScreen: p.z >= -1 && p.z < 1 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1
      });
    }
    list.sort((a, b) => b.dist - a.dist); // far ones drawn first
    projected.sceneId = idRef.current;
    projected.list = list;
  });
  return null;
}

/* ================================================================== */
/* Root                                                                */
/* ================================================================== */

/** `property` is set on /studio/<property>: the editor works inside that
 *  client's spaces only (scenes.ts scopeToProperty, called before mount). */
export default function App({ property, previewOnly = false }: { property?: Property; previewOnly?: boolean } = {}) {
  const [state, setState] = useState<ViewerState | null>(null);
  const [isTouch] = useState(() => isTouchDevice());
  const editing = editorActive();
  // ?preview=phone: the studio's phone-size window opens straight into Preview (EditorShell openPhonePreview)
  const [previewing, setPreviewing] = useState(() => editing && new URLSearchParams(location.search).get('preview') === 'phone');
  // CLAUDE.md §3 constraint 5 / §8.1 rule 1: no WebGL2, no splat attempt at
  // all — checked once, synchronously, before the SDK gets anywhere near it.
  const [webgl2] = useState(() => hasWebGL2());
  // Tier decides dpr (deviceTier canvasDpr: the §8 table on desktop, a pixel
  // budget on phones and tablets), starting from the same cached tier
  // useSceneManager loads with. A measured downgrade lowers it in place, once,
  // with no reload. Never above the screen's own ratio.
  const [quality, setQuality] = useState(() => ({ tier: detectTier(), dropped: false }));
  const onDowngrade = useCallback((tier: Tier) => setQuality({ tier, dropped: true }), []);
  const tierDpr = useMemo(() => typeof window === 'undefined' ? 1 : canvasDpr({
    ...quality, tierDpr: tierProfile(quality.tier).dpr, deviceDpr: window.devicePixelRatio || 1, cssWidth: window.innerWidth, cssHeight: window.innerHeight, touch: isTouch
  }), [quality, isTouch]);
  // The visitor's HD toggle drops to 1× for weak devices or a hot laptop.
  const dpr = useUiConfig().hd === false ? 1 : tierDpr;
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => { touch.enabled = isTouch; }, [isTouch]);

  // Best-effort metadata refresh from the Node API — never blocks the first
  // frame (the SDK is already loading off the static list by the time this
  // resolves), and quietly no-ops if the API is down or unreachable.
  useEffect(() => {
    // The public tour was already hydrated from published docs by /tour —
    // draft metadata here would leak unpublished edits to visitors.
    if (!isPublicTour()) getScenes().then(hydrateScenes).catch(() => {});
  }, []);

  const onState = useMemo(() => (s: ViewerState) => setState(s), []);
  const viewerMode = !editing || previewing;

  // No renderer, no problem: constraint 5 says the enquiry path must still
  // work. Skip the Canvas entirely rather than let it fail deep inside the
  // SDK — this stays a plain, fast, indexable page.
  if (!webgl2) {
    const conf = SCENE_BY_ID[firstScene()];
    return (
      <div className="app-root">
        <div className="vw" data-gate="">
        <div className="vw-enter">
          <div className="vw-enter-in">
            <p className="vw-enter-brand">Virtual tour</p>
            <h1 className="vw-enter-mark">{conf?.name ?? 'This space'}</h1>
            <p className="vw-fallback-note">
              Your browser can&apos;t run the 3D tour, but you can still ask about
              this space below.
            </p>
          </div>
        </div>
        <EnquiryPanel sceneId={firstScene()} sceneName={conf?.name} whatsapp={uiConfig.whatsapp} enquiries={uiConfig.enquiries !== false} preview={editing || previewOnly} />
        </div>
      </div>
    );
  }

  return (
    <div className="app-root" data-preview={editing && previewing ? '' : undefined}>
      <Canvas
        // renderLoop.tsx RenderPacer draws every frame while anything moves, fewer when idle
        frameloop="demand"
        onCreated={({ gl }) => setCanvasEl(gl.domElement)}
        gl={{
          antialias: false,
          // SDK assumes plain WebGLRenderer defaults; ACES washes the splats out.
          toneMapping: THREE.NoToneMapping,
          // So the editor can grab view thumbnails off the canvas.
          preserveDrawingBuffer: editing
        }}
        dpr={dpr}
        camera={{ fov: 60, near: 0.25, far: 300, position: [0, 1.7, 3] }}
      >
        <Stage onState={onState} viewerMode={viewerMode} onDowngrade={onDowngrade} />
      </Canvas>
      <GlLostNotice canvas={canvasEl} studio={editing && !previewing} />

      {viewerMode && (
        <Viewer
          state={state}
          isTouch={isTouch}
          autoStart={previewing}
          tour={previewing}
          previewOnly={previewOnly}
        />
      )}

      {editing && !previewing && (
        <EditorShell state={state} property={property} onPreview={() => {
          unlockAudio(); // the Preview click is this path's gesture — there is no enter gate
          resetNavMode(); // Preview opens as the tour does, in Viewpoints
          setPreviewing(true);
        }} />
      )}

      {editing && previewing && (
        <button className="pv-exit" onClick={() => { resetNavMode(); setPreviewing(false); }}>✕ Exit preview</button>
      )}
    </div>
  );
}
