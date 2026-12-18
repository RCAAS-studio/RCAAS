import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('.') && context.parentURL?.includes('/src/')) {
    const ts = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(ts)) return next(ts.href, context);
  }
  return next(specifier, context);
} });
globalThis.window = new EventTarget();
const THREE = await import('three');
const { buildTrack, poseOn, keyTimes, easeFn } = await import('../src/features/scene/trackPath.ts');
const vps = await import('../src/features/scene/viewpoints.ts');
const { isTypingTarget } = await import('../src/features/scene/cameraInput.ts');

const path = [
  { pos: [0, 1.6, 0], look: [0, 1.6, -1] },
  { pos: [2, 1.6, -2], look: [3, 1.6, -2] },
  { pos: [4, 1.6, 0], look: [4, 1.6, 1] }
];

test('the timeline marks keyframes where the camera faces each, for both paces (2026-12-18)', () => {
  assert.deepEqual(keyTimes({ path, ease: 'linear' }), [0, 0.5, 1]);
  const smooth = keyTimes({ path });
  assert.equal(smooth[0], 0); assert.equal(smooth[2], 1);
  assert.ok(Math.abs(smooth[1] - 0.5) < 1e-3, 'symmetric easing faces the middle keyframe half way');
  const four = keyTimes({ path: [...path, path[0]] });
  assert.ok(four[1] > 1 / 3 && four[1] < 0.5, 'smooth easing starts slow: the second of four comes later than a third');
  for (const t of four) assert.ok(Math.abs(easeFn(undefined)(t) - four.indexOf(t) / 3) < 1e-3);
  assert.deepEqual(keyTimes({ path: [path[0]] }), [1]);
  assert.deepEqual(keyTimes({ path: [] }), []);
});

test('scrubbing puts the camera on the track’s own path, finite everywhere, ends exact (2026-12-18)', () => {
  const t = buildTrack({ path, seconds: 4 });
  const p = new THREE.Vector3(), q = new THREE.Quaternion();
  poseOn(t, 0, p, q); assert.deepEqual(p.toArray().map((n) => +n.toFixed(4)), [0, 1.6, 0]);
  poseOn(t, 1, p, q); assert.deepEqual(p.toArray().map((n) => +n.toFixed(4)), [4, 1.6, 0]);
  const facing = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  assert.ok(facing.z > 0.99, 'at the end it looks where the last keyframe looks (+z)');
  for (const u of [-1, 0.25, 0.5, 0.75, 0.999999997, 2, NaN]) {
    poseOn(t, u, p, q);
    assert.ok([...p.toArray(), ...q.toArray()].every(Number.isFinite), `finite at u=${u}`);
  }
  assert.ok(easeFn(undefined)(0.999999997) <= 1, 'roundoff cannot overshoot the curve endpoint');
  // repeated keyframes (the same view twice) and a lone keyframe never give NaN
  const same = buildTrack({ path: [path[0], path[0]], seconds: 2 });
  poseOn(same, 0.5, p, q); assert.ok(p.toArray().every(Number.isFinite));
  const one = buildTrack({ path: [path[1]], seconds: 2 });
  poseOn(one, 0.7, p, q); assert.deepEqual(p.toArray(), [2, 1.6, -2]);
  assert.equal(buildTrack({ path: [], seconds: 2 }), null);
  assert.equal(buildTrack({ path, seconds: 0 }).seconds, 4, 'a missing length is 4 s, as in playback');
});

test('keyframes reorder and insert in the track store, and refuse what cannot be done (2026-12-18)', () => {
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(9, 1.6, 9); cam.lookAt(9, 1.6, 8);
  const v = vps.newSessionViewpoint('tl-scene', { label: 'T', seconds: 4, path: structuredClone(path) });
  assert.equal(vps.moveWaypoint('tl-scene', v.id, 0, -1), false, 'the first can’t move earlier');
  assert.equal(vps.moveWaypoint('tl-scene', v.id, 0, 1), true);
  let now = vps.liveViewpoints('tl-scene').find((x) => x.id === v.id);
  assert.deepEqual(now.path.map((w) => w.pos[0]), [2, 0, 4]);
  vps.insertWaypointAfter('tl-scene', v.id, 0, cam);
  now = vps.liveViewpoints('tl-scene').find((x) => x.id === v.id);
  assert.deepEqual(now.path.map((w) => w.pos[0]), [2, 9, 0, 4]);
  vps.insertWaypointAfter('tl-scene', v.id, 7, cam); // out of range: nothing
  assert.equal(vps.liveViewpoints('tl-scene').find((x) => x.id === v.id).path.length, 4);
});

test('keys pressed in the timeline work its controls, not the camera (2026-12-18)', () => {
  const inside = { tagName: 'BUTTON', closest: (sel) => (sel === '[data-own-keys]' ? {} : null) };
  const outside = { tagName: 'BUTTON', closest: () => null };
  assert.equal(isTypingTarget(inside), true);
  assert.equal(isTypingTarget(outside), false);
  assert.equal(isTypingTarget({ tagName: 'INPUT', closest: () => null }), true);
});
