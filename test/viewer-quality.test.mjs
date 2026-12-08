// Viewer stability and mobile quality (Phase 2, 2026-12-01): the FPS
// monitor's lifecycle, the Canvas pixel ratio, and the floor search on a
// stand-in multi-storey "scan". Pure logic; the real walker, pacer and
// context-loss notice are driven in test/browser/viewer.spec.ts.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const { createQualityWatch, createFpsMonitor, canvasDpr, gpuClass } = await import('../src/features/scene/deviceTier.ts');

const { findFloorBelow, findStandingSpot, standsOn } = await import('../src/features/scene/collision.ts');

/* ---------------------------------------------------------------- */
/* FPS monitor and quality watch                                     */
/* ---------------------------------------------------------------- */

/** Feed `seconds` of frames at `fps`, moving performance.now() along with them. */
function frames(clock, sink, fps, seconds) {
  for (let i = 0; i < fps * seconds; i++) { clock.t += 1000 / fps; sink.sample(1 / fps); }
}
function withClock(fn) {
  const clock = { t: 0 };
  const m = mock.method(performance, 'now', () => clock.t);
  try { return fn(clock); } finally { m.mock.restore(); }
}

test('FPS monitor: three slow 5 s windows downgrade once; the lowest tier falls to itself', () => withClock((clock) => {
  const calls = [];
  const mon = createFpsMonitor({ tier: 'low', onDowngrade: (next) => calls.push(next) });
  frames(clock, mon, 15, 16);
  assert.deepEqual(calls, ['low'], 'low can still give up the phone pixel budget');
  frames(clock, mon, 15, 16);
  assert.equal(calls.length, 1, 'never twice');
}));

test('quality watch: a monitor from the last space can never downgrade the next one', () => withClock((clock) => {
  const calls = [];
  const w = createQualityWatch((next) => calls.push(next));
  w.arm('high', true);
  frames(clock, w, 15, 11); // two slow windows on space A
  w.reset(); // space B starts loading: A's monitor is gone
  assert.equal(w.armed(), false);
  frames(clock, w, 10, 20); // B streaming in: heavy frames, nobody listening
  assert.deepEqual(calls, []);
  w.arm('high', true); // B ready: measured from scratch
  frames(clock, w, 60, 20);
  assert.deepEqual(calls, []);
}));

test('quality watch: one downgrade per visit, no matter how many spaces follow', () => withClock((clock) => {
  const calls = [];
  const w = createQualityWatch((next) => calls.push(next));
  w.arm('high', true);
  frames(clock, w, 15, 16);
  assert.deepEqual(calls, ['medium']);
  assert.equal(w.downgraded(), true);
  w.reset();
  w.arm('medium', true); // the next space, still slow
  assert.equal(w.armed(), false);
  frames(clock, w, 10, 20);
  assert.deepEqual(calls, ['medium']);
}));

test('quality watch: nothing lower to show, nothing measured', () => {
  const w = createQualityWatch(() => assert.fail('no downgrade'));
  w.arm('low', false);
  assert.equal(w.armed(), false);
});

/* ---------------------------------------------------------------- */
/* Canvas pixel ratio                                                */
/* ---------------------------------------------------------------- */

test('pixel ratio: desktop is exactly the old tier table, capped by the screen', () => {
  const old = { low: 1, medium: 1.25, high: 1.5 };
  for (const tier of ['low', 'medium', 'high']) {
    for (const deviceDpr of [0.9, 1, 1.25, 1.5, 2, 3]) {
      for (const [w, h] of [[1280, 720], [1920, 1080], [2560, 1440], [390, 844]]) {
        assert.equal(canvasDpr({ tier, tierDpr: old[tier], deviceDpr, cssWidth: w, cssHeight: h, touch: false }), Math.min(old[tier], deviceDpr), `${tier} ${deviceDpr} ${w}`);
      }
    }
  }
});

const TABLE = { low: 1, medium: 1.25, high: 1.5 }; // lccConfig's tier table

test('pixel ratio: phones get a pixel budget, tablets no more than before, a measured slow phone 1×', () => {
  const at = (tier, w, h, deviceDpr, dropped = false) => canvasDpr({ tier, tierDpr: TABLE[tier], dropped, deviceDpr, cssWidth: w, cssHeight: h, touch: true });
  // iPhone 13 class (390×844 @3): medium was 1.25 (0.51 MP)
  assert.ok(Math.abs(at('medium', 390, 844, 3) - 1.56) < 0.01);
  assert.ok(Math.abs(at('medium', 844, 390, 3) - 1.56) < 0.01, 'the same in landscape');
  // a 4 GB Android (412×915 @2.625): low was 1 (0.38 MP)
  assert.ok(Math.abs(at('low', 412, 915, 2.625) - 1.15) < 0.01);
  // a big tablet already has its pixels: unchanged
  assert.equal(at('medium', 1024, 1366, 2), 1.25);
  assert.equal(at('low', 1024, 1366, 2), 1);
  // never above the screen's own ratio
  assert.equal(at('medium', 320, 568, 1), 1);
  // the FPS monitor found it too slow at the lowest tier: plain 1×
  assert.equal(at('low', 412, 915, 2.625, true), 1);
  // stepping down always lowers it
  assert.ok(at('low', 390, 844, 3) < at('medium', 390, 844, 3));
});

/* ---------------------------------------------------------------- */
/* Floor search on a stand-in building                               */
/* ---------------------------------------------------------------- */

/**
 * Collision as a scan's mesh behaves for the walker's capsule: horizontal
 * slabs (floors, ceilings, a roof: thin surfaces) and optional walls at x =
 * const. A capsule wholly above a slab is pushed up onto it, wholly below
 * pushed down; one whose segment crosses it is pushed DOWN, the worst case a
 * real mesh can give, so a search that sinks too far into a floor misses it.
 */
function building({ slabs = [], walls = [], ready = true } = {}) {
  return {
    hasCollision: () => true,
    intersectsCapsule({ start, end, radius }) {
      if (!ready) return { hit: false };
      const a = Math.min(start.y, end.y), b = Math.max(start.y, end.y);
      let dy = 0, dx = 0;
      for (const h of slabs) {
        if (!(h > a - radius && h < b + radius)) continue;
        const push = a > h ? h - (a - radius) + 1e-6 : h - (b + radius) - 1e-6;
        if (Math.abs(push) > Math.abs(dy)) dy = push;
      }
      for (const wx of walls) {
        const d = start.x - wx;
        if (Math.abs(d) < radius) dx = (d < 0 ? -radius : radius) - d;
      }
      return dx || dy ? { hit: true, delta: { x: dx, y: dy, z: 0 } } : { hit: false };
    },
  };
}
const shape = { eyeHeight: 1.65, radius: 0.4 };
const near = (a, b) => Math.abs(a - b) < 0.02;
// Ground floor at 0, its ceiling and the upper floor at 3, the roof at 6.
const threeLevels = { slabs: [0, 3, 6] };

test('floor search from a ground-floor spawn stays on the ground floor, under a ceiling and an upper storey', () => {
  const r = building(threeLevels);
  const spawn = 1.65;
  // as the walker's dropToFloor searches now: one eye height above the spawn
  const at = findFloorBelow(r, 0, 0, spawn + shape.eyeHeight, spawn - 48, shape);
  assert.ok(at && near(at.y, 1.65), `stood at ${at?.y}`);
  // the old start, 8 m up, began above the roof and stood the visitor on it
  const old = findFloorBelow(r, 0, 0, spawn + 8, spawn - 48, shape);
  assert.ok(old && near(old.y, 7.65), 'the first floor down from 8 m up is the roof: why the search starts low');
  assert.ok(near(findFloorBelow(r, 0, 0, spawn + 8, spawn - 48, shape, { lowest: true }).y, 1.65));
});

test('floor search: an upstairs spawn stays upstairs', () => {
  const at = findFloorBelow(building(threeLevels), 0, 0, 4.65 + 1.65, 4.65 - 48, shape);
  assert.ok(at && near(at.y, 4.65), `stood at ${at?.y}`);
});

test('floor search: a spawn saved a little too low is lifted onto its own floor', () => {
  const at = findFloorBelow(building(threeLevels), 0, 0, 1.0 + 1.65, 1.0 - 48, shape);
  assert.ok(at && near(at.y, 1.65), `stood at ${at?.y}`);
});

test('floor search: beside a wall it finds the floor, never a spot in mid-air', () => {
  const r = building({ slabs: [0, 3], walls: [0.2] }); // the column is 20 cm from a wall
  const at = findFloorBelow(r, 0, 0, 3.3, -40, shape);
  assert.ok(at && near(at.y, 1.65), `stood at ${at?.y}`);
  assert.ok(at.x <= 0.2 - 0.4 + 1e-3, 'pushed clear of the wall');
  assert.equal(standsOn(r, at.x, 2.5, at.z, shape), false, 'a pushed-clear spot in mid-air is not ground');
});

test('floor search: collision not streamed in yet finds nothing (the walker then waits)', () => {
  assert.equal(findFloorBelow(building({ ...threeLevels, ready: false }), 0, 0, 3.3, -40, shape), null);
});

test('standing spot with no usable spawn: the lowest floor, not the roof', () => {
  const bounds = { min: { x: -10, y: -0.2, z: -10 }, max: { x: 10, y: 6.2, z: 10 } };
  const spot = findStandingSpot(building(threeLevels), bounds, shape);
  assert.ok(spot && near(spot.y, 1.65), `stood at ${spot?.y}`);
});

test('GPU class from the WebGL renderer: integrated and software start low, discrete may go high', () => {
  const cases = {
    'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)': 'integrated',
    'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)': 'integrated',
    'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)': 'integrated',
    'Mali-G78': 'integrated',
    'Adreno (TM) 650': 'integrated',
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Ti SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)': 'discrete',
    'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)': 'discrete',
    'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)': 'discrete',
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)': 'software',
    'llvmpipe (LLVM 15.0.7, 256 bits)': 'software',
    'Apple M2': 'unknown',
    '': 'unknown'
  };
  for (const [r, want] of Object.entries(cases)) assert.equal(gpuClass(r), want, r);
});

test('a desktop measured too slow at low draws at 0.75×; phones keep their own rule', () => {
  const at = (touch, dropped) => canvasDpr({ tier: 'low', tierDpr: 1, dropped, deviceDpr: 1.5, cssWidth: 1536, cssHeight: 864, touch });
  assert.equal(at(false, false), 1);
  assert.equal(at(false, true), 0.75);
  assert.equal(canvasDpr({ tier: 'medium', tierDpr: 1.25, dropped: true, deviceDpr: 1.5, cssWidth: 1536, cssHeight: 864, touch: false }), 1.25, 'only the lowest tier drops');
});
