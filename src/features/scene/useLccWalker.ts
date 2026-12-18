import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { LCCRender } from '../../vendor/sdk/lcc-web-sdk.js';
import { touch } from './mobileInput';
import { walkerCfg, zoomOrbit, scaleFlySpeed, movementMode } from './walkerConfig';
import { isTypingTarget } from './cameraInput';
import { navMode } from './navMode';
import { dropWaypoint, closeViewpoint, exportViewpoints } from './viewpoints';
import { addHotspot } from './sceneDoc';
import { findFloorBelow, findStandingSpot, clearOrbitDistance, groundPush } from './collision';
import { gizmo } from './transform';
import { hotspotMove } from '../studio/hotspotMove';

// Angular only — these do NOT scale with the scene, unlike everything in
// walkerConfig.js (which is in world units and set from the scan's size).
const LOOK = 0.0022; // mouse: rad per px
const TOUCH_LOOK = 0.005; // touch drag: rad per px

// Lives in cameraInput.ts (no SDK import, so tests can load it); kept here
// for the studio files that import it from the walker.
export { isTypingTarget };

/**
 * Camera controller. `walkerCfg.mode` picks one:
 *
 *   walk   — 1st person, gravity + capsule collision, WASD / joystick, Shift
 *            or Run to sprint. Falls back to `fly` if the scan has no collision.
 *   fly    — no gravity, free 6-dof, Space / C for up / down  (key N toggles it)
 *   orbit  — camera swings around walkerCfg.orbitTarget. The studio's Orbit
 *            tool, and the tour's Orbit mode (navMode.orbitEnabled).
 *
 * The tour's Fly mode (navMode.flyEnabled) is `fly` above, driven like an
 * Unreal viewport: WASD along the view, E up, Q down, Shift faster, drag with
 * either button to look, scroll for speed. Keys work without holding the mouse.
 *
 * Third-person/avatar mode is removed (CLAUDE.md §6.1 [remove]) — there is no
 * character mesh, camera boom, or feet-anchored capsule sim any more.
 *
 * All speeds / heights / the near plane come from `walkerConfig.js`, which the
 * scene manager fills in from the scan's measured size — LCC exports are not
 * reliably 1 unit = 1 metre, and a wrong scale is what makes you fall through
 * the floor AND makes near-surface splats explode into rotating lines.
 *
 * COLLISION: renderer.intersectsCapsule({ start, end, radius }) -> { hit, delta }
 * where `delta` is a push-out. Resolve horizontal and vertical in SEPARATE
 * passes or a scuffed wall flings you sideways. Clamp dt or a backgrounded tab
 * tunnels you through the floor.
 */
interface UseLccWalkerOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor SDK per-scene renderer handle, see @types/vendor.d.ts
  renderer: any;
  enabled?: boolean;
  sceneId: string;
  pointerLock?: boolean; // visitor (the tour): right-drag looks in Orbit/Fly. editor: false. (Named for the mouse capture the tour had until 2026-10-14.)
  alwaysControl?: boolean; // editor: WASD works without holding the mouse
}

export function useLccWalker({
  renderer, enabled = true, sceneId,
  pointerLock = true,
  alwaysControl = false
}: UseLccWalkerOptions) {
  const { camera, gl } = useThree() as { camera: THREE.PerspectiveCamera; gl: THREE.WebGLRenderer };

  const keys = useRef(new Set<string>());
  const look = useRef({ yaw: 0, pitch: 0 });
  const vel = useRef(new THREE.Vector3());
  const grounded = useRef(false);
  const locked = useRef(false);
  const dragging = useRef(false); // left-drag look (no pointer lock)
  const touchLook = useRef<{ id: number; x: number; y: number } | null>(null);
  const wheel = useRef(0); // accumulated wheel delta, consumed each frame
  // Last place the walker was actually standing — where a fall out of the
  // world gets undone to. A scan with gaps in its collision mesh is normal.
  const safeGround = useRef<THREE.Vector3 | null>(null);
  // Walk mode's ground is unconfirmed: a new space (or a reload of one) whose
  // collision mesh is still streaming in answers every probe with nothing, so
  // gravity would drop the visitor through the floor and catchFall would then
  // teleport them back, again and again. Until a probe finds ground under the
  // camera, Walk holds still (2026-12-01).
  const floor = useRef({ known: false, since: 0, next: 0, renderer: null as unknown });

  const pointerLockRef = useRef(pointerLock);
  pointerLockRef.current = pointerLock;
  const alwaysRef = useRef(alwaysControl);
  alwaysRef.current = alwaysControl;

  const rendererRef = useRef(renderer);
  rendererRef.current = renderer;
  const sceneRef = useRef(sceneId);
  sceneRef.current = sceneId;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const v = useRef({
    fwd: new THREE.Vector3(),
    right: new THREE.Vector3(),
    wish: new THREE.Vector3(),
    tgt: new THREE.Vector3(),
    euler: new THREE.Euler(0, 0, 0, 'YXZ')
  }).current;

  /* ---------------------------------------------------------------- */
  /* Input                                                            */
  /* ---------------------------------------------------------------- */

  useEffect(() => {
    const el = gl.domElement;
    const clampPitch = () => {
      const lim = Math.PI / 2 - 0.05;
      look.current.pitch = Math.max(-lim, Math.min(lim, look.current.pitch));
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return; // typing a name must not walk the camera
      if (e.code === 'Space' && (e.target as Element | null)?.closest?.('button, a[href], [role="button"]')) return;
      if (hotspotMove.dragging) return;
      keys.current.add(e.code);
      if (e.code === 'Space') e.preventDefault();

      // The studio's authoring keys (2026-10-14: they worked in the public tour
      // too, so a visitor pressing H got a "New hotspot" on screen). Not with
      // Ctrl/Cmd/Alt, so Ctrl+V and friends don't make a track.
      if (pointerLockRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyB') dropWaypoint(camera);
      if (e.code === 'KeyH') addHotspot(sceneRef.current, camera, 'text', rendererRef.current);
      if (e.code === 'KeyV') {
        if (e.shiftKey) exportViewpoints();
        else closeViewpoint(sceneRef.current, camera);
      }
      if (e.code === 'KeyP') {
        const p = camera.position;
        console.log(
          `[pose] spawn: [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}]`,
          `yaw: ${look.current.yaw.toFixed(2)}`
        );
      }
      // N toggles walk <-> fly (fly = the old "noclip").
      if (e.code === 'KeyN') {
        walkerCfg.mode = walkerCfg.mode === 'fly' ? 'walk' : 'fly';
        vel.current.set(0, 0, 0);
        console.log(`[walker] mode = ${walkerCfg.mode}`);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keys.current.delete(e.code);

    let dragX = 0, dragY = 0;
    const onMouseMove = (e: MouseEvent) => {
      if (hotspotMove.dragging) return;
      if (locked.current) {
        look.current.yaw -= e.movementX * LOOK;
        look.current.pitch -= e.movementY * LOOK;
        clampPitch();
      } else if (dragging.current) {
        look.current.yaw -= (e.clientX - dragX) * LOOK * 1.6;
        look.current.pitch -= (e.clientY - dragY) * LOOK * 1.6;
        dragX = e.clientX; dragY = e.clientY;
        clampPitch();
      }
    };
    const onWheel = (e: WheelEvent) => { if (!hotspotMove.dragging) wheel.current += e.deltaY; };
    // Right-drag looks around in Fly/Orbit; the browser menu would get in the way.
    const onContextMenu = (e: MouseEvent) => {
      if (!pointerLockRef.current) return; // the studio keeps its own behaviour
      if (navMode.flyEnabled || navMode.orbitEnabled) e.preventDefault();
    };

    // Press-drag to look, like an orbit tool — no capture, panels stay clickable.
    // A device that CAN touch still has a mouse (touchscreen laptops, and many
    // Windows PCs report touch support anyway), so the mouse always works; only
    // the mouse events a browser makes up right after a finger tap are ignored,
    // since the touch handlers below already turned the view (2026-10-14: the
    // studio's mouse look was dead on such machines).
    let lastTouchAt = 0;
    const onMouseDown = (e: MouseEvent) => {
      const aerialOrFly = navMode.flyEnabled || navMode.orbitEnabled;
      // Left drags to look everywhere; right drags too in Orbit/Fly, like Unreal.
      if ((e.button !== 0 && !(e.button === 2 && aerialOrFly)) || performance.now() - lastTouchAt < 800) return;
      // The gizmo's pointerdown runs first and has already claimed this drag.
      if (gizmo.dragging) return;
      // Drag to look, in the tour as in the studio (2026-10-14; the tour's help
      // always said "Drag"). It used to capture the mouse on a click, so the
      // pointer vanished and every move on the way to a button turned the view
      // until Esc. Walk and Fly keys work without the mouse held (canControl).
      dragging.current = true;
      dragX = e.clientX; dragY = e.clientY;
      el.style.cursor = 'grabbing';
    };
    const onMouseUp = () => {
      dragging.current = false;
      el.style.cursor = '';
    };
    const onLock = () => {
      locked.current = document.pointerLockElement === el;
      if (!locked.current) keys.current.clear();
    };

    const onTouchStart = (e: TouchEvent) => {
      lastTouchAt = performance.now();
      if (hotspotMove.dragging) return;
      if (touchLook.current) return;
      const t = e.changedTouches[0];
      touchLook.current = { id: t.identifier, x: t.clientX, y: t.clientY };
    };
    let pinch = 0; // two fingers apart, px: a 360 space's zoom
    const onTouchMove = (e: TouchEvent) => {
      if (hotspotMove.dragging) return;
      if (walkerCfg.pano && e.touches.length === 2) {
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        if (pinch) wheel.current += (pinch - d) * 4; // apart = zoom in, like the wheel rolled forward
        pinch = d;
        return;
      }
      pinch = 0;
      const tl = touchLook.current;
      if (!tl) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier !== tl.id) continue;
        look.current.yaw -= (t.clientX - tl.x) * TOUCH_LOOK;
        look.current.pitch -= (t.clientY - tl.y) * TOUCH_LOOK;
        clampPitch();
        tl.x = t.clientX;
        tl.y = t.clientY;
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      lastTouchAt = performance.now();
      const tl = touchLook.current;
      if (pinch && e.touches.length < 2) {
        pinch = 0;
        const remaining = e.touches[0];
        touchLook.current = remaining ? { id: remaining.identifier, x: remaining.clientX, y: remaining.clientY } : null;
        return;
      }
      if (tl && Array.from(e.changedTouches).some((t) => t.identifier === tl.id)) {
        touchLook.current = null;
      }
    };

    // A key held as the page loses focus (a confirm box, another window, another
    // app) never sends its key-up: let go of everything, or the camera keeps moving.
    const letGo = () => {
      keys.current.clear();
      onMouseUp();
      touchLook.current = null;
      pinch = 0;
      wheel.current = 0;
      touch.move.x = touch.move.y = touch.look.dx = touch.look.dy = 0;
      touch.jump = false;
    };
    const onHidden = () => { if (document.visibilityState === 'hidden') letGo(); };
    const onFocusIn = (e: FocusEvent) => { if (isTypingTarget(e.target)) letGo(); };
    window.addEventListener('blur', letGo);
    document.addEventListener('visibilitychange', onHidden);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('pointerlockchange', onLock);
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      letGo();
      window.removeEventListener('blur', letGo);
      document.removeEventListener('visibilitychange', onHidden);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousemove', onMouseMove);
      el.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('pointerlockchange', onLock);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [gl, camera]);

  /* ---------------------------------------------------------------- */
  /* Depenetration                                                    */
  /* ---------------------------------------------------------------- */

  /**
   * Put the camera on solid ground near `spawn`. A scan's collision mesh only
   * covers where the operator walked, so an authored (or, for a fresh upload,
   * a guessed) spawn can sit over nothing at all — and gravity then drops the
   * visitor out of the world with nothing to stop them.
   *
   * Uses capsule stepping rather than `LCCRender.raycastFromOrigin`, which
   * this used to call: that returns nothing usable on these scans, so the
   * floor-snap never actually ran.
   *
   * The search starts one eye height above the spawn, not 8 m (until
   * 2026-12-01), which began above the ceiling and stood a ground-floor
   * visitor on the floor above or on the roof. `anywhere`: with nothing under
   * the spawn, the lowest floor near the middle of the scan. Returns whether
   * it found ground.
   */
  function dropToFloor(spawn: [number, number, number], anywhere = true): boolean {
    const r = rendererRef.current;
    if (!r?.intersectsCapsule) return false;
    const shape = { eyeHeight: walkerCfg.eyeHeight, radius: walkerCfg.radius };
    const reach = 8 * walkerCfg.unitScale;

    // Near the spawn first, so an authored start view keeps its framing.
    const near = findFloorBelow(r, spawn[0], spawn[2], spawn[1] + shape.eyeHeight, spawn[1] - reach * 6, shape);
    if (near) {
      camera.position.set(near.x, near.y, near.z);
      return true;
    }
    if (!anywhere) return false;

    // Nothing under the spawn at all — find ground anywhere in the scan
    // rather than leaving the visitor in free fall.
    const bounds = r.getBounds?.();
    const spot = bounds ? findStandingSpot(r, bounds, shape) : null;
    if (spot) {
      camera.position.set(spot.x, spot.y, spot.z);
      console.warn(
        `[walker] nothing to stand on at the spawn — moved to ${spot.x.toFixed(1)}, ${spot.y.toFixed(1)}, ${spot.z.toFixed(1)}. Set a start view (§15).`
      );
    }
    return !!spot;
  }

  /**
   * Walk mode, ground not yet confirmed: look for it under the camera five
   * times a second. Found: stand there. After FLOOR_WAIT_MS with nothing
   * (a real gap under the spawn, or a scan with no collision there), the
   * lowest floor near the middle of the scan, then normal gravity and
   * catchFall. Returns whether the walker may move this frame.
   */
  const FLOOR_WAIT_MS = 8000;
  function floorReady(now: number): boolean {
    const f = floor.current;
    if (f.known) return true;
    if (now < f.next) return false;
    f.next = now + 200;
    const p = camera.position;
    const late = now - f.since > FLOOR_WAIT_MS;
    if (dropToFloor([p.x, p.y, p.z], late) || late) {
      f.known = true;
      vel.current.set(0, 0, 0);
      safeGround.current = camera.position.clone();
    }
    return f.known;
  }

  /**
   * A scan's collision mesh stops where the operator stopped walking, so
   * stepping off its edge means falling with nothing below to catch you —
   * which reads to a visitor as the tour breaking. Put them back on the last
   * ground they actually stood on once they've fallen clear of the scan.
   */
  function catchFall() {
    const r = rendererRef.current;
    const safe = safeGround.current;
    const scanFloor = r?.getBounds?.()?.min?.y;

    // Trigger on whichever comes first on the way down: a drop further than
    // any real interior step, or falling clear out of the scan. Waiting for
    // the scan floor alone means a 100 m plunge before anything happens.
    const limits: number[] = [];
    if (safe) limits.push(safe.y - 6 * walkerCfg.unitScale);
    if (typeof scanFloor === 'number') limits.push(scanFloor - 2 * walkerCfg.unitScale);
    if (!limits.length || camera.position.y > Math.max(...limits)) return;

    vel.current.set(0, 0, 0);
    if (safe) {
      camera.position.copy(safe);
    } else if (r) {
      const spot = findStandingSpot(r, r.getBounds?.(), {
        eyeHeight: walkerCfg.eyeHeight, radius: walkerCfg.radius
      });
      if (spot) camera.position.set(spot.x, spot.y, spot.z);
    }
  }

  function resolve(pos: THREE.Vector3) {
    const r = rendererRef.current;
    if (!r?.intersectsCapsule) return;
    const { eyeHeight, radius } = walkerCfg;

    const sx = pos.x, sz = pos.z;
    const hit = r.intersectsCapsule({
      start: { x: sx, y: pos.y - eyeHeight + radius, z: sz },
      end: { x: sx, y: pos.y - radius, z: sz },
      radius
    });
    if (!hit?.hit || !hit.delta) return;

    const d = groundPush(hit.delta);
    pos.x += d.x;
    pos.y += d.y;
    pos.z += d.z;
    // At a high frame rate gravity's per-frame floor correction is often
    // under a millimetre. A walkable upward contact still supports the body.
    // Keep the larger-contact rule for the existing step and steep-wall pushes.
    const supported = d.y > 0 && d.x === 0 && d.z === 0 && vel.current.y <= 0;
    if (supported || d.y > 0.001) {
      grounded.current = true;
      if (vel.current.y < 0) vel.current.y = 0;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Frame                                                            */
  /* ---------------------------------------------------------------- */

  /** Fly looks down on the space (never level, never from below); Orbit
   *  stays near eye level, a little up or down. */
  const aimOrbit = () => {
    const [lo, hi] = navMode.orbitEnabled ? [-0.55, 0.2] : [-1.35, -0.12];
    look.current.pitch = Math.max(lo, Math.min(hi, look.current.pitch));
    camera.rotation.set(0, 0, 0);
    camera.rotateY(look.current.yaw);
    camera.rotateX(look.current.pitch);
  };

  /** Put the camera on its orbit. In Fly mode, pull it in to the first wall
   *  or ceiling between it and the middle of the space (collision.ts). The
   *  probe only re-runs when the view changes — a still camera costs nothing. */
  const orbitCache = useRef({ key: '', d: 0 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- vendor SDK renderer handle
  const placeOrbit = (r: any, clamp: boolean) => {
    v.tgt.set(walkerCfg.orbitTarget[0], walkerCfg.orbitTarget[1], walkerCfg.orbitTarget[2]);
    v.fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    let d = walkerCfg.orbitDist;
    if (clamp) {
      const q = camera.quaternion;
      const key = [v.tgt.x, v.tgt.y, v.tgt.z, q.x, q.y, q.z, q.w, d].map((n) => n.toFixed(3)).join(',');
      if (key !== orbitCache.current.key) {
        orbitCache.current = { key, d: clearOrbitDistance(r, v.tgt, v.fwd, d, walkerCfg.radius * 0.5, walkerCfg.radius) };
      }
      d = orbitCache.current.d;
    }
    walkerCfg.orbitActual = d;
    camera.position.copy(v.tgt).addScaledVector(v.fwd, -d);
  };

  useFrame((_, raw) => {
    const dt = Math.min(raw, 0.05);
    // Freeze camera motion (including gravity/inertia) while an axis owns the pointer.
    if (hotspotMove.dragging) {
      keys.current.clear();
      wheel.current = 0;
      vel.current.set(0, 0, 0);
      dragging.current = false;
      touchLook.current = null;
      camera.updateMatrixWorld();
      LCCRender.update();
      return;
    }

    // A 360 photo or video has nowhere to walk: the wheel and a pinch zoom instead.
    if (walkerCfg.pano && wheel.current) {
      camera.fov = Math.min(90, Math.max(30, camera.fov * (1 + wheel.current * 0.001)));
      camera.updateProjectionMatrix();
      wheel.current = 0;
    }

    // Keep the camera clip range in step with the editor sliders / scene scale.
    if (camera.near !== walkerCfg.near || camera.far !== walkerCfg.far) {
      camera.near = walkerCfg.near;
      camera.far = walkerCfg.far;
      camera.updateProjectionMatrix();
    }

    // Fly takes the keys at any time — like Unreal, WASD needs no mouse held.
    const canControl =
      enabledRef.current &&
      (alwaysRef.current || locked.current || dragging.current || touch.enabled || (!alwaysRef.current && (navMode.flyEnabled || navMode.walkEnabled)));

    const r = rendererRef.current;
    const hasColl = !!r?.hasCollision?.();
    // Another space, or the same one loaded again: its ground is unconfirmed.
    if (floor.current.renderer !== r) floor.current = { known: false, since: performance.now(), next: 0, renderer: r };
    // Visitor Orbit is the walker's orbit and visitor Fly is free flight, and
    // visitor Walk walks: the studio's own Movement mode never reaches the tour
    // or Preview (walkerConfig.ts movementMode).
    const aerial = !alwaysRef.current && navMode.orbitEnabled;
    const freeFly = !alwaysRef.current && navMode.flyEnabled;
    const mode = movementMode({
      studio: alwaysRef.current, orbit: navMode.orbitEnabled, fly: navMode.flyEnabled,
      studioMode: walkerCfg.mode, hasCollision: hasColl
    });

    // Fly mode between drags: keep the camera on its orbit so the zoom and
    // reset buttons (which only change walkerCfg) show up straight away.
    if (aerial && enabledRef.current && !canControl) {
      if (wheel.current) zoomOrbit(1 + wheel.current * 0.001);
      wheel.current = 0;
      aimOrbit();
      placeOrbit(r, aerial && hasColl);
    }

    if (canControl) {
      const k = keys.current;
      const w = wheel.current;
      wheel.current = 0;

      const base = walkerCfg.speed * (walkerCfg.speedMul || 1);
      const running = k.has('ShiftLeft') || k.has('ShiftRight') || touch.run;
      const speed = running ? base * 2 : base;

      camera.rotation.set(0, 0, 0);
      camera.rotateY(look.current.yaw);
      camera.rotateX(look.current.pitch);

      // CLAUDE.md §6.1: a space always OPENS in viewpoints — free look always
      // works (above), but WASD/joystick MOVEMENT is gated on the visitor
      // having explicitly switched to Walk mode (Viewer.jsx's toggle writes
      // navMode.walkEnabled). The studio (alwaysControl=true) always moves —
      // authoring needs it, and the studio has no viewpoints/walk split.
      const moveAllowed = alwaysRef.current || navMode.walkEnabled || aerial || freeFly;

      if (!moveAllowed) {
        // Nothing else to do this frame — looking around is all a viewpoints
        // visitor gets, and LCCRender.update() below still has to run.
      } else if (mode === 'orbit') {
        // Dolly with W/S, wheel, or the joystick's Y.
        if (w) zoomOrbit(1 + w * 0.001);
        let d = walkerCfg.orbitDist;
        // Moving in starts from where the camera really is (see zoomOrbit).
        if (k.has('KeyW') || k.has('ArrowUp')) d = Math.min(d, walkerCfg.orbitActual || d) - speed * dt;
        if (k.has('KeyS') || k.has('ArrowDown')) d += speed * dt;
        if (touch.enabled) d -= touch.move.y * speed * dt;
        d = Math.max(walkerCfg.radius * 2, d);
        walkerCfg.orbitDist = d;
        if (aerial) aimOrbit();
        placeOrbit(r, aerial && hasColl);
      } else {
        const fly = mode === 'fly';
        v.fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
        v.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
        if (!fly) { v.fwd.y = 0; v.right.y = 0; }
        v.fwd.normalize();
        v.right.normalize();

        v.wish.set(0, 0, 0);
        if (k.has('KeyW') || k.has('ArrowUp')) v.wish.add(v.fwd);
        if (k.has('KeyS') || k.has('ArrowDown')) v.wish.sub(v.fwd);
        if (k.has('KeyD') || k.has('ArrowRight')) v.wish.add(v.right);
        if (k.has('KeyA') || k.has('ArrowLeft')) v.wish.sub(v.right);
        if (touch.enabled) {
          v.wish.addScaledVector(v.fwd, touch.move.y);
          v.wish.addScaledVector(v.right, touch.move.x);
        }
        if (v.wish.lengthSq() > 1) v.wish.normalize();

        const jump = k.has('Space') || touch.jump;
        touch.jump = false;

        if (fly) {
          // Visitor Fly: scroll sets the speed, E/Space up, Q/C/Ctrl down.
          if (freeFly && w) scaleFlySpeed(w < 0 ? 1.15 : 1 / 1.15);
          const s = speed * (freeFly ? walkerCfg.flyBoost : 1);
          camera.position.addScaledVector(v.wish, s * dt);
          if (jump || (freeFly && k.has('KeyE'))) camera.position.y += s * dt;
          if (k.has('KeyC') || k.has('ControlLeft') || (freeFly && k.has('KeyQ'))) camera.position.y -= s * dt;
        } else if (!floorReady(performance.now())) {
          vel.current.set(0, 0, 0); // ground still streaming in: hold still, don't fall
        } else {
          if (grounded.current && jump) {
            vel.current.y = 6.2 * walkerCfg.unitScale;
            grounded.current = false;
          }
          vel.current.y = Math.max(
            vel.current.y - 18 * walkerCfg.unitScale * dt,
            -55 * walkerCfg.unitScale
          );
          grounded.current = false;

          camera.position.addScaledVector(v.wish, speed * dt);
          resolve(camera.position);
          camera.position.y += vel.current.y * dt;
          resolve(camera.position);

          if (grounded.current) {
            safeGround.current ??= camera.position.clone();
            safeGround.current.copy(camera.position);
          } else {
            catchFall();
          }
        }
      }
    }

    // The SDK's camera wrapper calls threeCamera.updateMatrixWorld() itself
    // inside LCCRender.update(); doing it here too is cheap and keeps our
    // intent explicit (and covers the director path).
    camera.updateMatrixWorld();

    // Render-loop order, matching the SDK's own three.html example:
    //   controls.update()  ->  LCCRender.update()  ->  renderer.render()
    // Ours is the walker frame  ->  this call  ->  R3F's auto gl.render().
    // MANDATORY every frame: culling, LOD, fetch priority, depth sort. Kept as
    // the last line so it runs after the walker AND the director move the
    // camera; default useFrame priority so R3F still auto-renders after.
    LCCRender.update();
  });

  return {
    locked,
    grounded: () => grounded.current,
    yaw: () => look.current.yaw,
    setYaw: (y: number) => { look.current.yaw = y; },
    adoptCameraOrientation: () => {
      v.euler.setFromQuaternion(camera.quaternion, 'YXZ');
      look.current.yaw = v.euler.y;
      look.current.pitch = v.euler.x;
    },
    reset: (spawn: [number, number, number], yaw = 0) => {
      camera.position.set(...spawn);
      look.current.yaw = yaw;
      look.current.pitch = 0;
      vel.current.set(0, 0, 0);
      grounded.current = false;
      // Visitors (tour and Preview) always stand on the floor; the studio
      // camera only in its Walk mode. If the collision mesh hasn't streamed
      // in yet, Walk waits for it (floorReady) instead of falling.
      const placed = (!alwaysRef.current || walkerCfg.mode === 'walk') && dropToFloor(spawn, false);
      floor.current = { known: placed, since: performance.now(), next: 0, renderer: rendererRef.current };
      safeGround.current = camera.position.clone();
    }
  };
}
