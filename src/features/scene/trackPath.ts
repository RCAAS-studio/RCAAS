import * as THREE from 'three';
import type { TrackEase, Viewpoint } from '../../@types/viewpoint.types';

/**
 * A camera track's own path in time (2026-12-18), for the studio's timeline: where the camera
 * is at a moment of the track (scrubbing, pausable preview) and when it reaches each keyframe.
 * The same curve and easing as a visitor's flight (useCameraDirector), minus the stretch the
 * flight adds from wherever the camera was: centripetal Catmull-Rom through the positions,
 * piecewise slerp of the look directions, both on the eased fraction of the track's seconds.
 */
// Floating-point roundoff near 1 can exceed 1 by a few ulps, which makes
// Three's arc-length lookup return an undefined point.
const smootherstep = (t: number) => Math.min(1, Math.max(0, t * t * t * (t * (t * 6 - 15) + 10)));
/** 'smooth' (the default, absent in older docs): eases in and out. 'linear': an even pace. */
export const easeFn = (ease: TrackEase | undefined) => (ease === 'linear' ? (t: number) => t : smootherstep);

const UP = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();
const look = (w: Viewpoint['path'][number], out: THREE.Quaternion) => {
  const t = w.look ?? [w.pos[0], w.pos[1], w.pos[2] - 1];
  _m.lookAt(new THREE.Vector3(...w.pos), new THREE.Vector3(t[0], t[1], t[2]), UP);
  return out.setFromRotationMatrix(_m);
};

export interface BuiltTrack { curve: THREE.Curve<THREE.Vector3>; quats: THREE.Quaternion[]; ease: (t: number) => number; seconds: number }

/** The track's curve, once; null when it has no keyframes. */
export function buildTrack(vp: Pick<Viewpoint, 'path' | 'seconds' | 'ease'>): BuiltTrack | null {
  if (!vp.path?.length) return null;
  const raw = vp.path.map((w) => new THREE.Vector3(...w.pos));
  // repeated points give zero-length stretches, which make getPointAt NaN (as in the director)
  const pts = raw.filter((p, i) => i === 0 || p.distanceTo(raw[i - 1]) > 1e-4);
  const curve = pts.length < 2 ? new THREE.LineCurve3(pts[0], pts[0].clone()) : new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  return { curve, quats: vp.path.map((w) => look(w, new THREE.Quaternion())), ease: easeFn(vp.ease), seconds: Math.max(0.4, vp.seconds || 4) };
}

/** The camera at fraction u (0–1) of the track's time, into pos and quat. */
export function poseOn(t: BuiltTrack, u: number, pos: THREE.Vector3, quat: THREE.Quaternion) {
  const te = t.ease(Math.min(1, Math.max(0, Number.isFinite(u) ? u : 0)));
  const p = t.curve.getPointAt(te);
  if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) pos.copy(p);
  const segs = t.quats.length - 1;
  if (segs < 1) { quat.copy(t.quats[0]); return; }
  const f = te * segs, i = Math.min(Math.floor(f), segs - 1);
  quat.copy(t.quats[i]).slerp(t.quats[i + 1], f - i);
}

/** When (0–1 of the track's time) the camera faces each keyframe: where the timeline marks them. */
export function keyTimes(vp: Pick<Viewpoint, 'path' | 'ease'>): number[] {
  const n = vp.path?.length ?? 0;
  if (n < 2) return n ? [1] : [];
  const ease = easeFn(vp.ease);
  return vp.path.map((_, i) => {
    const target = i / (n - 1);
    let lo = 0, hi = 1; // ease is increasing: bisect for the time it reaches the keyframe
    for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (ease(mid) < target) lo = mid; else hi = mid; }
    return Math.round(((lo + hi) / 2) * 10000) / 10000;
  });
}
