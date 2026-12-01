// Viewer P0 fixes (audit 2026-12-01): the guided tour, camera input, dropdown
// focus, visitor movement mode and the studio's Orbit centre. Pure logic here;
// the real hooks and DOM events are in test/browser/viewer.spec.ts.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const { createTour } = await import('../src/features/scene/tourSequence.ts');
const { isCameraInput, isTypingTarget, pointerPick, letGoAfterPick } = await import('../src/features/scene/cameraInput.ts');
const { movementMode, frameAround, studioOrbitStep } = await import('../src/features/scene/walkerConfig.ts');

const view = (id) => ({ id, label: id, seconds: 1, path: [{ pos: [0, 1.6, 0], look: [0, 1.6, -1] }] });

/** A tour whose flights are finished by hand: `arrive()` lands the current one. */
function harness() {
  const log = { plays: [], flying: [], stops: 0, ends: 0, indexes: [] };
  let pending = null;
  const tour = createTour({
    play: (vp, onDone) => { log.plays.push(vp.id); pending = onDone; },
    // the director's stop(): a running flight ends with arrived = false
    stop: () => { log.stops++; const d = pending; pending = null; d?.(false); },
    setFlying: (on) => log.flying.push(on),
  });
  const arrive = () => { const d = pending; pending = null; d?.(true); };
  const start = (ids) => tour.start(ids.map(view), { onIndex: (i) => log.indexes.push(i), onEnd: () => log.ends++ });
  return { tour, log, arrive, start, flightRunning: () => pending !== null };
}

test('guided tour: without input it plays every view in turn, pausing 700 ms, and loops', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { log, arrive, start, tour } = harness();
    start(['a', 'b']);
    assert.deepEqual(log.plays, ['a']);
    arrive();
    mock.timers.tick(699);
    assert.deepEqual(log.plays, ['a'], 'still in the pause');
    assert.equal(log.flying.at(-1), true, 'flying stays on through the pause, so the walker does not take over between views');
    mock.timers.tick(1);
    assert.deepEqual(log.plays, ['a', 'b']);
    arrive(); mock.timers.tick(700);
    assert.deepEqual(log.plays, ['a', 'b', 'a'], 'round again');
    assert.deepEqual(log.indexes, [0, 1, 0]);
    assert.equal(log.ends, 0);
    assert.equal(tour.running(), true);
  } finally { mock.timers.reset(); }
});

test('guided tour: input during a flight ends it, and nothing resumes', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { log, start, tour, flightRunning } = harness();
    start(['a', 'b']);
    assert.equal(flightRunning(), true);
    tour.cancel(); // what the director's input listener calls
    assert.equal(flightRunning(), false, 'the flight was stopped');
    assert.equal(log.ends, 1);
    assert.equal(log.flying.at(-1), false, 'the walker gets the camera back at once');
    mock.timers.tick(10_000);
    assert.deepEqual(log.plays, ['a'], 'no next view');
    assert.equal(tour.running(), false);
  } finally { mock.timers.reset(); }
});

test('guided tour: input in the 700 ms pause between views ends it (the 2026-12-01 bug)', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const { log, arrive, start, tour } = harness();
    start(['a', 'b']);
    arrive();
    mock.timers.tick(300); // in the pause: no flight is running
    tour.cancel();
    assert.equal(log.ends, 1);
    assert.equal(log.flying.at(-1), false);
    mock.timers.tick(10_000);
    assert.deepEqual(log.plays, ['a'], 'the next view must not set off');
    tour.cancel();
    assert.equal(log.ends, 1, 'onEnd only once');
  } finally { mock.timers.reset(); }
});

test('guided tour: a flight cut short by the director ends the tour once; a new tour replaces the old without onEnd', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const h = harness();
    h.start(['a', 'b']);
    // the director aborts the flight itself (its own listener calls stop first)
    h.tour.cancel();
    assert.equal(h.log.ends, 1);
    const g = harness();
    g.start(['a', 'b']); g.arrive();
    g.start(['c']);
    assert.equal(g.log.ends, 0, 'replaced, not ended');
    mock.timers.tick(10_000);
    assert.deepEqual(g.log.plays, ['a', 'c'], 'the old pause timer is dropped');
    g.tour.start([]);
    assert.deepEqual(g.log.plays, ['a', 'c'], 'an empty list does nothing');
  } finally { mock.timers.reset(); }
});

const el = (tagName, extra = {}) => ({ tagName, ...extra });

test('camera input: keys anywhere but a field, presses only on the 3D view', () => {
  assert.equal(isCameraInput({ type: 'keydown', target: el('BODY') }), true);
  assert.equal(isCameraInput({ type: 'keydown', target: el('BUTTON') }), true);
  assert.equal(isCameraInput({ type: 'keydown', target: el('INPUT') }), false, 'typing a name');
  assert.equal(isCameraInput({ type: 'keydown', target: el('TEXTAREA') }), false);
  assert.equal(isCameraInput({ type: 'keydown', target: el('SELECT') }), false);
  assert.equal(isCameraInput({ type: 'keydown', target: el('DIV', { isContentEditable: true }) }), false);
  for (const type of ['pointerdown', 'wheel', 'touchstart']) {
    assert.equal(isCameraInput({ type, target: el('CANVAS') }), true, type);
    assert.equal(isCameraInput({ type, target: el('BUTTON') }), false, `${type} on Pause is not camera input`);
  }
  assert.equal(isCameraInput({ type: 'pointerdown', target: null }), false);
  assert.equal(isTypingTarget(null), false);
});

test('dropdowns: a pointer pick lets go of the keyboard, a keyboard pick keeps it', () => {
  const select = () => { const s = { blurred: 0, blur() { this.blurred++; } }; return s; };
  const mouse = select();
  pointerPick.onPointerDown({ currentTarget: mouse });
  letGoAfterPick(mouse);
  assert.equal(mouse.blurred, 1, 'picked with the mouse: focus goes, W A S D walk');
  letGoAfterPick(mouse);
  assert.equal(mouse.blurred, 1, 'only that one pick');

  const keys = select();
  pointerPick.onKeyDown({ currentTarget: keys });
  letGoAfterPick(keys);
  assert.equal(keys.blurred, 0, 'arrows keep stepping through the options');

  const mixed = select(); // opened with the mouse, then chosen with the keyboard
  pointerPick.onPointerDown({ currentTarget: mixed });
  pointerPick.onKeyDown({ currentTarget: mixed });
  letGoAfterPick(mixed);
  assert.equal(mixed.blurred, 0);
});

test('movement mode: Preview and the tour walk whatever the studio Movement setting is', () => {
  for (const studioMode of ['walk', 'fly', 'orbit']) {
    assert.equal(movementMode({ studio: false, orbit: false, fly: false, studioMode, hasCollision: true }), 'walk', `studio on ${studioMode}`);
  }
  assert.equal(movementMode({ studio: false, orbit: false, fly: false, studioMode: 'orbit', hasCollision: false }), 'fly', 'nothing to stand on');
  assert.equal(movementMode({ studio: false, orbit: true, fly: false, studioMode: 'walk', hasCollision: true }), 'orbit');
  assert.equal(movementMode({ studio: false, orbit: false, fly: true, studioMode: 'orbit', hasCollision: true }), 'fly');
  // the studio camera keeps its own setting, and ignores a mode left by Preview
  assert.equal(movementMode({ studio: true, orbit: true, fly: false, studioMode: 'walk', hasCollision: true }), 'walk');
  assert.equal(movementMode({ studio: true, orbit: false, fly: true, studioMode: 'orbit', hasCollision: true }), 'orbit');
  assert.equal(movementMode({ studio: true, orbit: false, fly: false, studioMode: 'walk', hasCollision: false }), 'fly');
});

test('studio Orbit: frames the space when chosen and on each new space, never a stale target', () => {
  const run = (framed, s) => studioOrbitStep(framed, { studio: true, mode: 'orbit', ready: true, sceneId: 'lobby', ...s });
  let r = run(null, {});
  assert.deepEqual(r, { framed: 'lobby', frame: true }, 'Orbit chosen: frame the open space');
  r = run(r.framed, {});
  assert.equal(r.frame, false, 'once, not every frame');
  r = run(r.framed, { sceneId: 'hall', ready: false });
  assert.equal(r.frame, false, 'not while the next space loads');
  r = run(r.framed, { sceneId: 'hall' });
  assert.deepEqual(r, { framed: 'hall', frame: true }, 'the new space is framed');
  r = run(r.framed, {});
  assert.deepEqual(r, { framed: 'lobby', frame: true });
  r = run(r.framed, {}); // a quality reload of the same space
  assert.equal(r.frame, false);
  // Preview (not the studio), or another mode, forgets it: Orbit again frames afresh
  assert.deepEqual(studioOrbitStep('lobby', { studio: false, mode: 'orbit', ready: true, sceneId: 'lobby' }), { framed: null, frame: false });
  assert.deepEqual(studioOrbitStep('lobby', { studio: true, mode: 'walk', ready: true, sceneId: 'lobby' }), { framed: null, frame: false });
  assert.equal(run(null, {}).frame, true);
});

test('orbit framing: the middle of the space, far enough to see it, safe without data', () => {
  const f = frameAround([[0, 1, 0], [10, 1, 0]], 1);
  assert.deepEqual(f.target, [5, 1, 0]);
  assert.equal(f.dist, 5.5);
  assert.equal(frameAround([[2, 1, 3]], 1).dist, 4, 'never closer than 4 m');
  assert.equal(frameAround([[2, 1, 3]], 2).dist, 8, 'in scan units');
  assert.equal(frameAround([[2, 1, 3]], NaN).dist, 4);
  assert.deepEqual(frameAround([[NaN, 1, 0], [4, 1, 0]], 1).target, [4, 1, 0], 'non-finite points skipped');
  assert.equal(frameAround([], 1), null);
  assert.equal(frameAround([[Infinity, 0, 0]], 1), null);
});
