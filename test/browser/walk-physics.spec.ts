import { test, expect, type Page } from '@playwright/test';

// Walk physics regression (2026-12-18), after collision.ts groundPush. The real walker
// (useLccWalker) in the viewer fixture over SYNTHETIC collision: a flat slab at y = 0,
// tilted planes for slopes, and boxes (collision.ts capsuleBoxPush) for walls, steps,
// platforms and passages. These are deterministic stand-ins, not Gaussian splat scans:
// they check the walker's logic, not a real scan's collision mesh or the XGRIDS SDK.
test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Viewer fixture is available only in the isolated test checkout');

type V3 = [number, number, number];
interface Box { position: number[]; size: number[]; yaw: number }
interface Plane { n: V3; d: number; x: [number, number]; z: [number, number] }
const EYE = 1.65, R = 0.4;
const fx = <T,>(page: Page, expr: string) => page.evaluate(`window.__fx.${expr}`) as Promise<T>;
const pos = async (page: Page) => {
  const p = await fx<V3>(page, 'pos()');
  expect(p.every(Number.isFinite), `camera position is finite: ${p}`).toBe(true);
  return p;
};
const flat = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const box = (x: number, y: number, z: number, w: number, h: number, d: number): Box => ({ position: [x, y, z], size: [w, h, d], yaw: 0 });
/** A slope rising towards -z at `deg` degrees from z = 0 to z = zEnd (unit normal, plane through the origin). */
const slope = (deg: number, zEnd = -8): Plane => {
  const a = (deg * Math.PI) / 180;
  return { n: [0, Math.cos(a), Math.sin(a)], d: 0, x: [-6, 6], z: [zEnd, 0] };
};
const slopeY = (deg: number, z: number) => -z * Math.tan((deg * Math.PI) / 180);

/** The fixture with this world, the walker placed (reset snaps it to the floor) facing yaw (0 = -z). */
async function world(page: Page, w: { slabs?: number[]; planes?: Plane[]; boxes?: Box[] }, at: V3, yaw = 0) {
  await page.goto('./browser-fixtures/viewer');
  await expect.poll(() => page.evaluate('!!(window.__fx && window.__fx.ready)'), { timeout: 60000 }).toBe(true);
  await page.evaluate(`(() => {
    const f = window.__fx, w = ${JSON.stringify(w)};
    f.world.ready = true; f.world.slabs = w.slabs ?? [0]; f.world.planes = w.planes ?? []; f.world.boxes = w.boxes ?? [];
    f.walkerCfg.mode = 'walk'; f.touch.enabled = false; f.touch.move.x = 0; f.touch.move.y = 0;
    f.setVisitorMode('walk'); f.setControls(true); f.setPose(${at.join(',')}, ${yaw});
  })()`);
  await page.waitForTimeout(700); // land and settle
}

/** Samples of the camera every 100 ms, each checked finite. */
async function sample(page: Page, ms: number) {
  const out: V3[] = [];
  for (let t = 0; t <= ms; t += 100) { out.push(await pos(page)); await page.waitForTimeout(100); }
  return out;
}
const drift = (s: V3[]) => ({
  flat: Math.max(...s.map((p) => flat(p, s[0]))),
  y: Math.max(...s.map((p) => Math.abs(p[1] - s[0][1]))),
});
async function hold(page: Page, keys: string[], ms: number) {
  for (const k of keys) await page.keyboard.down(k);
  const seen: V3[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) { seen.push(await pos(page)); await page.waitForTimeout(80); }
  for (const k of keys) await page.keyboard.up(k);
  seen.push(await pos(page));
  return seen;
}

test.describe('standing still', () => {
  test('on flat ground: no drift, standing at eye height', async ({ page }) => {
    await world(page, {}, [0, EYE, 2]);
    const s = await sample(page, 2000);
    expect(drift(s).flat).toBeLessThan(0.005);
    expect(drift(s).y).toBeLessThan(0.005);
    expect(Math.abs(s[0][1] - EYE)).toBeLessThan(0.02);
    // High-refresh displays have sub-millimetre contact corrections. The
    // walker should remain grounded so a jump isn't lost between frames.
    for (let i = 0; i < 12; i++) {
      expect(await fx<boolean>(page, 'grounded()')).toBe(true);
      await page.waitForTimeout(17);
    }
  });

  for (const deg of [5, 20, 30, 40, 44]) {
    test(`on a ${deg}° slope (walkable): no slide down it`, async ({ page }) => {
      await world(page, { planes: [slope(deg)] }, [0, slopeY(deg, -2) + EYE, -2]);
      const s = await sample(page, 2000);
      expect(drift(s).flat).toBeLessThan(0.01);
      expect(drift(s).y).toBeLessThan(0.01);
      // on the surface, not in it or floating: the body's sphere rests on the plane
      const above = s[0][1] - slopeY(deg, s[0][2]);
      expect(above).toBeGreaterThan(EYE - 0.05);
      expect(above).toBeLessThan(EYE - R + R / Math.cos((deg * Math.PI) / 180) + 0.05);
    });
  }

  test('on a 55° slope (too steep to stand on): it slides down, never into the surface', async ({ page }) => {
    const deg = 55;
    await world(page, { planes: [slope(deg)] }, [0, slopeY(deg, -2) + EYE, -2]);
    const s = await sample(page, 1500);
    expect(s.at(-1)![2] - s[0][2]).toBeGreaterThan(0.1); // downhill is +z
    for (const p of s) expect(p[1] - slopeY(deg, Math.min(0, p[2]))).toBeGreaterThan(EYE - R - 0.05);
  });
});

test.describe('moving', () => {
  test('forward, backward and sideways move by the expected amount and stop when let go', async ({ page }) => {
    await world(page, {}, [0, EYE, 0]);
    const fwd = await hold(page, ['w'], 500);
    expect(fwd[0][2] - fwd.at(-1)![2]).toBeGreaterThan(0.8); // -z is forward
    const back = await hold(page, ['s'], 500);
    expect(back.at(-1)![2] - back[0][2]).toBeGreaterThan(0.8);
    const side = await hold(page, ['d'], 500);
    expect(side.at(-1)![0] - side[0][0]).toBeGreaterThan(0.8);
    const after = await sample(page, 1000);
    expect(drift(after.slice(2)).flat).toBeLessThan(0.005); // stopped (a frame or two of key-up lag allowed)
    for (const p of [...fwd, ...back, ...side, ...after]) expect(Math.abs(p[1] - EYE)).toBeLessThan(0.03); // no bob, no sink
  });

  test('walks up a 20° ramp onto a platform and stands still there', async ({ page }) => {
    const deg = 20, top = slopeY(deg, -4);
    await world(page, { planes: [slope(deg, -4)], boxes: [box(0, top / 2, -6, 12, top, 4)] }, [0, EYE, 2]);
    const walked = await hold(page, ['w'], 2000);
    const end = walked.at(-1)!;
    expect(end[2]).toBeLessThan(-4.1);
    expect(Math.abs(end[1] - (top + EYE))).toBeLessThan(0.06);
    for (let i = 1; i < walked.length; i++) expect(Math.abs(walked[i][1] - walked[i - 1][1])).toBeLessThan(0.6); // no sudden jumps
    const s = await sample(page, 1500);
    expect(drift(s.slice(2)).flat).toBeLessThan(0.005);
  });

  // KNOWN, PRE-EXISTING (measured 2026-12-18): walking into a 60° slope climbs it, with or
  // without groundPush (y 3.16 with it, 3.18 with it switched off). The capsule's push off a
  // steep contact has an upward part, and that same push is what lifts the walker onto a
  // 15 cm step (contact about 51° from vertical), so removing it would need a separate
  // step-up rule, which can't be checked without real stairs. test.fail keeps the wanted
  // behaviour on record: this starts failing (and must be flipped) once steep slopes stop.
  test.fail('a slope steeper than 45° can’t be walked up (known: it can, as steps are climbed)', async ({ page }) => {
    const deg = 60;
    await world(page, { planes: [slope(deg, -6)] }, [0, EYE, 1.5]);
    const walked = await hold(page, ['w'], 1500);
    expect(walked.at(-1)![1]).toBeLessThan(EYE + 0.6); // rode up the foot of it at most
  });

  test('walking into a slope steeper than 45° never goes into it or jumps', async ({ page }) => {
    const deg = 60;
    await world(page, { planes: [slope(deg, -6)] }, [0, EYE, 1.5]);
    const walked = await hold(page, ['w'], 1500);
    for (const p of walked) expect(p[1] - slopeY(deg, Math.min(0, p[2]))).toBeGreaterThan(EYE - R - 0.05);
    for (let i = 1; i < walked.length; i++) expect(Math.abs(walked[i][1] - walked[i - 1][1])).toBeLessThan(0.6);
  });

  test('climbs 15 cm steps and stands on the landing', async ({ page }) => {
    const steps = Array.from({ length: 6 }, (_, i) => box(0, (0.15 * (i + 1)) / 2, -(i + 0.5) * 0.3, 4, 0.15 * (i + 1), 0.3));
    await world(page, { boxes: [...steps, box(0, 0.45, -3.4, 4, 0.9, 3.2)] }, [0, EYE, 1.5]);
    const walked = await hold(page, ['w'], 1800);
    const end = walked.at(-1)!;
    expect(end[2]).toBeLessThan(-2);
    expect(Math.abs(end[1] - (0.9 + EYE))).toBeLessThan(0.08);
    for (let i = 1; i < walked.length; i++) expect(walked[i][1] - walked[i - 1][1]).toBeLessThan(0.5);
  });

  test('a 1 m ledge stops the walker; it does not climb it', async ({ page }) => {
    await world(page, { boxes: [box(0, 0.5, -3, 6, 1, 2)] }, [0, EYE, 0]);
    const walked = await hold(page, ['w'], 1500);
    expect(walked.at(-1)![2]).toBeGreaterThan(-2 + R - 0.03);
    expect(Math.abs(walked.at(-1)![1] - EYE)).toBeLessThan(0.05);
  });

  test('walks off a ledge, falls and lands standing on the floor below', async ({ page }) => {
    await world(page, { boxes: [box(0, 0.5, -2, 6, 1, 4)] }, [0, 1 + EYE, -2], Math.PI); // facing +z, off the edge at z = 0
    expect(Math.abs((await pos(page))[1] - (1 + EYE))).toBeLessThan(0.05);
    await hold(page, ['w'], 900);
    await page.waitForTimeout(900);
    const s = await sample(page, 800);
    expect(Math.abs(s.at(-1)![1] - EYE)).toBeLessThan(0.03);
    for (const p of s) expect(p[1]).toBeGreaterThan(EYE - 0.03); // never through the floor
  });
});

test.describe('walls, corners and passages', () => {
  const wallAt = (z: number) => box(0, 1.5, z - 0.1, 12, 3, 0.2); // face at z

  test('pressing into a wall never passes it, and sliding along it works', async ({ page }) => {
    await world(page, { boxes: [wallAt(-2)] }, [0, EYE, 0]);
    const into = await hold(page, ['w'], 1500);
    for (const p of into) { expect(p[2]).toBeGreaterThan(-2 + R - 0.03); expect(Math.abs(p[1] - EYE)).toBeLessThan(0.03); }
    const along = await hold(page, ['w', 'd'], 800);
    expect(along.at(-1)![0] - along[0][0]).toBeGreaterThan(0.6);
    for (const p of along) expect(p[2]).toBeGreaterThan(-2 + R - 0.03);
  });

  test('a corner holds the walker on both walls', async ({ page }) => {
    await world(page, { boxes: [wallAt(-2), box(2.1, 1.5, 0, 0.2, 3, 12)] }, [0, EYE, 0]);
    const s = await hold(page, ['w', 'd'], 1800);
    for (const p of s) { expect(p[2]).toBeGreaterThan(-2 + R - 0.03); expect(p[0]).toBeLessThan(2 - R + 0.03); expect(Math.abs(p[1] - EYE)).toBeLessThan(0.03); }
    const still = await sample(page, 1000);
    expect(drift(still.slice(2)).flat).toBeLessThan(0.005);
  });

  for (const [width, passes] of [[1.0, true], [0.6, false]] as const) {
    test(`a ${width} m passage ${passes ? 'lets the body through' : 'is too narrow for the 0.8 m body'}`, async ({ page }) => {
      const half = width / 2 + 0.1;
      await world(page, { boxes: [box(-half, 1.5, -2.5, 0.2, 3, 3), box(half, 1.5, -2.5, 0.2, 3, 3)] }, [0, EYE, 1]);
      const s = await hold(page, ['w'], 1500);
      const end = s.at(-1)!;
      if (passes) expect(end[2]).toBeLessThan(-3);
      else expect(end[2]).toBeGreaterThan(-1.2);
      for (const p of s) expect(Math.abs(p[1] - EYE)).toBeLessThan(0.03);
    });
  }
});

test.describe('modes, scene changes and input release', () => {
  test('Walk → Fly → Orbit → Viewpoints → Walk keeps the camera valid and lands it on the floor again', async ({ page }) => {
    await world(page, {}, [0, EYE, 0]);
    for (const mode of ['fly', 'orbit', 'viewpoints'] as const) {
      await page.evaluate(`(() => { const f = window.__fx; f.walkerCfg.mode = '${mode === 'viewpoints' ? 'walk' : mode}'; f.setVisitorMode('${mode}'); })()`);
      await sample(page, 500);
    }
    await page.evaluate(`(() => { const f = window.__fx; f.walkerCfg.mode = 'walk'; f.setVisitorMode('walk'); })()`);
    await page.waitForTimeout(2500);
    const s = await sample(page, 600);
    expect(Math.abs(s.at(-1)![1] - EYE)).toBeLessThan(0.05);
    expect(drift(s).flat).toBeLessThan(0.005);
  });

  test('moving to a new layout (another space) stands the walker on its floor', async ({ page }) => {
    await world(page, {}, [0, EYE, 0]);
    await page.evaluate(`(() => { const f = window.__fx; f.world.slabs = []; f.world.boxes = [${JSON.stringify(box(0, 1, 0, 20, 2, 20))}]; f.setPose(3, 2 + ${EYE}, 3, 0); })()`);
    await page.waitForTimeout(900);
    const s = await sample(page, 800);
    expect(Math.abs(s.at(-1)![1] - (2 + EYE))).toBeLessThan(0.05);
    expect(drift(s).flat).toBeLessThan(0.005);
  });

  test('losing window focus lets go of a held key: the walker stops', async ({ page }) => {
    await world(page, {}, [0, EYE, 0]);
    await page.keyboard.down('w');
    await page.waitForTimeout(300);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(150);
    const a = await pos(page);
    await page.waitForTimeout(800);
    const b = await pos(page);
    await page.keyboard.up('w');
    expect(flat(a, b)).toBeLessThan(0.01);
  });

  test('the joystick walks, and once released leaves no drift', async ({ page }) => {
    await world(page, {}, [0, EYE, 0]);
    await page.evaluate(`(() => { const f = window.__fx; f.touch.enabled = true; f.touch.move.y = 1; })()`);
    await page.waitForTimeout(600);
    await page.evaluate(`(() => { const f = window.__fx; f.touch.move.y = 0; })()`);
    const moved = await pos(page);
    expect(moved[2]).toBeLessThan(-0.6);
    await page.waitForTimeout(200);
    const s = await sample(page, 1500);
    expect(drift(s).flat).toBeLessThan(0.005);
    expect(Math.abs(s.at(-1)![1] - EYE)).toBeLessThan(0.02);
  });
});
