/**
 * Viewpoints — the clickable "camera shots" for each scene.
 *
 * A viewpoint is a short authored camera move. When the visitor clicks it, the
 * camera flies along `path` (a Catmull-Rom spline through the waypoint
 * positions, orientation slerped between them), eases to a stop on the LAST
 * waypoint, and then hands control back for free-look / walking.
 *
 *   path:     [{ pos:[x,y,z], look:[x,y,z] }, ...]   1+ waypoints, metric, Y-up
 *   seconds:  total flight time (ease-in-out is applied on top)
 *   fov:      optional camera FOV to settle on (default: leave unchanged)
 *
 * A 1-waypoint path is fine — it just glides from wherever the camera is to
 * that single pose.
 */

import * as THREE from 'three';
import type { PathWaypoint, Viewpoint } from '../../@types/viewpoint.types';
import type { Track } from '../../@types/scene.types';

// Hand-written fallbacks for spaces with no saved tracks (the two demo scans
// that had some were removed on 2026-11-03).
export const VIEWPOINTS: Record<string, Viewpoint[]> = {};

/* ------------------------------------------------------------------ */
/* In-app recorder                                                    */
/* ------------------------------------------------------------------ */
/* Deliberately crude. It exists so you can build the list above by
 * walking the space, not by guessing coordinates. */

let waypointBuf: PathWaypoint[] = []; // the keyboard (B/V) fly-through buffer
const sessionVPs: Record<string, Viewpoint[]> = {}; // sceneId -> [viewpoint] (saved this session, live in the dock)
let vpSeq = 0;
// A counter alone restarts at 0 on every page load and collides with ids
// already saved to the server, so the id carries the time as well.
const newVpId = (sceneId: string) => `vp-${sceneId}-${Date.now().toString(36)}${(++vpSeq).toString(36)}`;

// Scenes whose saved tracks have been read from the server. For those, the
// saved list IS the list — the hand-written VIEWPOINTS above were only ever
// the starting point, and a saved doc already contains whatever survived.
const loadedScenes = new Set<string>();

const r2 = (n: number) => Math.round(n * 100) / 100;
const _fwd = new THREE.Vector3();

/* --- change notification, so the rail + editor panel stay in sync --- */
const listeners = new Set<() => void>();
export function subscribeViewpoints(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const emit = () => listeners.forEach((fn) => fn());

/** Authored config + everything saved this session, for one scene. Session
 *  entries carry `session:true` so the editor knows which are editable. */
export function liveViewpoints(sceneId: string): Viewpoint[] {
  return [
    ...(loadedScenes.has(sceneId) ? [] : VIEWPOINTS[sceneId] ?? []),
    ...(sessionVPs[sceneId] ?? []).map((v) => ({ ...v, session: true }))
  ];
}

/** A path waypoint at the current camera pose — NOT added to the buffer. */
export function poseWaypoint(camera: THREE.Camera): PathWaypoint {
  const p = camera.position;
  camera.getWorldDirection(_fwd);
  return {
    pos: [r2(p.x), r2(p.y), r2(p.z)],
    // A point 3 units ahead of the camera is a stable look target.
    look: [r2(p.x + _fwd.x * 3), r2(p.y + _fwd.y * 3), r2(p.z + _fwd.z * 3)]
  };
}

/** Drop one path waypoint at the current camera pose (key B / panel button). */
export function dropWaypoint(camera: THREE.Camera): PathWaypoint {
  const wp = poseWaypoint(camera);
  waypointBuf.push(wp);
  emit();
  return wp;
}

/** Turn the buffer into a saved viewpoint (key V / panel Save). It goes live in
 *  the rail immediately and into the JSON export. */
export function closeViewpoint(
  sceneId: string,
  camera: THREE.Camera,
  { label, seconds = 4 }: { label?: string; seconds?: number } = {}
): Viewpoint {
  if (!waypointBuf.length) dropWaypoint(camera);
  const n = (sessionVPs[sceneId]?.length ?? 0) + 1;
  const entry: Viewpoint = {
    id: newVpId(sceneId),
    label: label?.trim() || `Viewpoint ${n}`,
    seconds: Number(seconds) || 4,
    path: waypointBuf.slice()
  };
  (sessionVPs[sceneId] ??= []).push(entry);
  waypointBuf = [];
  emit();
  console.log(
    `%c[viewpoint] saved "${entry.label}" (${entry.path.length} waypoints) — export from the panel or Shift+V`,
    'color:#2f6f4f;font-weight:bold'
  );
  return entry;
}

export function removeSessionViewpoint(sceneId: string, id: string) {
  const arr = sessionVPs[sceneId];
  if (!arr) return;
  const i = arr.findIndex((v) => v.id === id);
  if (i >= 0) {
    arr.splice(i, 1);
    emit();
  }
}

/** Create a session viewpoint from an explicit object (not the buffer). */
export function newSessionViewpoint(
  sceneId: string,
  { label, seconds = 4, path, thumb }: { label?: string; seconds?: number; path?: PathWaypoint[]; thumb?: string }
): Viewpoint {
  const n = (sessionVPs[sceneId]?.length ?? 0) + 1;
  const entry: Viewpoint = {
    id: newVpId(sceneId),
    label: label?.trim() || `View ${n}`,
    seconds: Number(seconds) || 4,
    path: path?.length ? path.map((w) => ({ pos: [...w.pos], look: [...w.look] })) : [],
    thumb
  };
  (sessionVPs[sceneId] ??= []).push(entry);
  emit();
  return entry;
}

/** Merge a patch into a session viewpoint (label / seconds / path / thumb). */
export function updateSessionViewpoint(sceneId: string, id: string, patch: Partial<Viewpoint>) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  if (!vp) return;
  Object.assign(vp, patch);
  emit();
}

/** Append one waypoint at the given pose to a session viewpoint's path. */
export function appendWaypoint(sceneId: string, id: string, camera: THREE.Camera) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  if (!vp) return;
  vp.path.push(poseWaypoint(camera));
  emit();
}

/** Move one waypoint to where the camera is now, keeping the rest of the path. */
export function setWaypointAt(sceneId: string, id: string, i: number, camera: THREE.Camera) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  if (!vp || !vp.path[i]) return;
  vp.path[i] = poseWaypoint(camera);
  emit();
}

/** A new waypoint at the camera, right after waypoint i (the timeline's Insert). */
export function insertWaypointAfter(sceneId: string, id: string, i: number, camera: THREE.Camera) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  if (!vp || i < -1 || i >= vp.path.length) return;
  vp.path.splice(i + 1, 0, poseWaypoint(camera));
  emit();
}

/** Swap waypoint i with its neighbour (dir -1 earlier, +1 later). False when it can't move. */
export function moveWaypoint(sceneId: string, id: string, i: number, dir: -1 | 1) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  const j = i + dir;
  if (!vp || !vp.path[i] || !vp.path[j]) return false;
  [vp.path[i], vp.path[j]] = [vp.path[j], vp.path[i]];
  emit();
  return true;
}

export function removeWaypointFrom(sceneId: string, id: string, i: number) {
  const vp = sessionVPs[sceneId]?.find((v) => v.id === id);
  if (!vp || !vp.path[i]) return;
  vp.path.splice(i, 1);
  emit();
}

/** Paste-ready JSON of every session viewpoint, grouped by scene (also copied
 *  to the clipboard). Paste into VIEWPOINTS in this file. */
export function exportViewpoints(): string {
  const grouped: Record<string, Pick<Viewpoint, 'id' | 'label' | 'seconds' | 'path'>[]> = {};
  for (const [sceneId, arr] of Object.entries(sessionVPs)) {
    if (!arr.length) continue;
    grouped[sceneId] = arr.map(({ id, label, seconds, path }) => ({ id, label, seconds, path }));
  }
  const json = JSON.stringify(grouped, null, 2);
  console.log(json);
  navigator.clipboard?.writeText(json).then(
    () => console.log('[viewpoint] copied to clipboard'),
    () => {}
  );
  return json;
}

/**
 * Adopt the tracks saved in a scene document. They become ordinary editable
 * tracks. Anything created locally before the load finished is kept.
 */
export function loadTracks(sceneId: string, tracks: Track[], { replace = false }: { replace?: boolean } = {}) {
  const loaded: Viewpoint[] = tracks.map((t) => ({
    id: t.id,
    label: t.label,
    seconds: typeof t.seconds === 'number' && t.seconds > 0 ? t.seconds : 4,
    path: t.keyframes.map((k) => ({
      pos: k.position as [number, number, number],
      look: k.target as [number, number, number]
    })),
    thumb: t.thumb ?? undefined,
    ...(t.ease === 'linear' ? { ease: 'linear' as const } : {}),
    ...(t.audio ? { audio: t.audio } : {}),
    ...(t.transcript ? { transcript: t.transcript } : {})
  }));
  const ids = new Set(loaded.map((v) => v.id));
  const localOnly = replace ? [] : (sessionVPs[sceneId] ?? []).filter((v) => !ids.has(v.id));
  sessionVPs[sceneId] = [...loaded, ...localOnly];
  loadedScenes.add(sceneId);
  emit();
}
