import { test, expect, type Page } from '@playwright/test';

// Viewer P0 fixes (audit 2026-12-01), driven with real key, mouse and touch
// events through the real walker, director, tour runner and joystick
// (fixtures/ViewerFixture.tsx). The floor is a stand-in for a scan, so this
// checks input and camera logic, not splat rendering or GPU behaviour.
test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Viewer fixture is available only in the isolated test checkout');

type V3 = [number, number, number];
const fx = <T,>(page: Page, expr: string) => page.evaluate(`window.__fx.${expr}`) as Promise<T>;
const pos = (page: Page) => fx<V3>(page, 'pos()');

async function open(page: Page) {
  await page.goto('./browser-fixtures/viewer');
  await expect.poll(() => page.evaluate('!!(window.__fx && window.__fx.ready)'), { timeout: 60000 }).toBe(true);
  await page.evaluate(`(() => {
    const f = window.__fx;
    f.world.ready = true; f.world.slabs = [0];
    f.walkerCfg.mode = 'walk'; f.touch.enabled = false; f.touch.move.x = 0; f.touch.move.y = 0;
    f.setVisitorMode('walk'); f.setControls(true); f.setPos(0, 1.65, 3);
  })()`);
}

/** A spot on the 3D view clear of the joystick zone (bottom-left) and the dropdowns (top-right). */
async function onView(page: Page) {
  const box = (await page.locator('canvas').boundingBox())!;
  return { x: box.x + box.width * 0.62, y: box.y + box.height * 0.3 };
}

async function holdKey(page: Page, key: string, ms: number) {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}

test.describe('guided tour interruption', () => {
  test('plays on, view after view, when the visitor does nothing', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await open(page);
    await fx(page, 'startTour()');
    await expect.poll(() => fx<number[]>(page, 'indexes()'), { timeout: 8000 }).toEqual([0, 1, 0]);
    expect(await fx<number>(page, 'ends()')).toBe(0);
    expect(await fx<boolean>(page, 'running()')).toBe(true);
    expect(errors).toEqual([]);
  });

  test('a key during a camera flight ends the tour and walking works at once', async ({ page }) => {
    await open(page);
    await fx(page, 'startTour()');
    expect(await fx<string>(page, 'phase()')).toBe('flight');
    await page.keyboard.down('w');
    await expect.poll(() => fx<number>(page, 'ends()')).toBe(1);
    const at = await pos(page);
    await page.waitForTimeout(400);
    await page.keyboard.up('w');
    expect((await pos(page))[2]).toBeLessThan(at[2] - 0.3); // walked forward (-z)
    await page.waitForTimeout(1500);
    expect(await fx<number[]>(page, 'indexes()')).toEqual([0]); // nothing resumed
    expect(await fx<boolean>(page, 'running()')).toBe(false);
  });

  test('a key in the 700 ms pause between views ends the tour', async ({ page }) => {
    await open(page);
    await fx(page, 'startTour()');
    await expect.poll(() => fx<string>(page, 'phase()'), { intervals: [10] }).toBe('pause');
    await page.keyboard.down('w');
    await expect.poll(() => fx<number>(page, 'ends()')).toBe(1);
    const at = await pos(page);
    await page.waitForTimeout(400);
    await page.keyboard.up('w');
    expect((await pos(page))[2]).toBeLessThan(at[2] - 0.3);
    await page.waitForTimeout(1500);
    expect(await fx<number[]>(page, 'indexes()')).toEqual([0]); // the next view never set off
  });

  test('a drag on the 3D view in the pause ends the tour and turns the view', async ({ page }) => {
    await open(page);
    await fx(page, 'startTour()');
    await expect.poll(() => fx<string>(page, 'phase()'), { intervals: [10] }).toBe('pause');
    const p = await onView(page);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await expect.poll(() => fx<number>(page, 'ends()')).toBe(1);
    const q0 = await fx<number[]>(page, 'quat()');
    await page.mouse.move(p.x + 120, p.y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => fx<number[]>(page, 'quat()')).not.toEqual(q0);
    await page.waitForTimeout(1500);
    expect(await fx<number[]>(page, 'indexes()')).toEqual([0]);
  });

  test('a touch on the 3D view in the pause ends the tour', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', 'touch needs the phone project');
    await open(page);
    await fx(page, 'startTour()');
    await expect.poll(() => fx<string>(page, 'phase()'), { intervals: [10] }).toBe('pause');
    const p = await onView(page);
    await page.touchscreen.tap(p.x, p.y);
    await expect.poll(() => fx<number>(page, 'ends()')).toBe(1);
    await page.waitForTimeout(1500);
    expect(await fx<number[]>(page, 'indexes()')).toEqual([0]);
  });
});

test.describe('joystick', () => {
  const zone = async (page: Page) => {
    const b = (await page.locator('.tc-zone').boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const move = (page: Page) => fx<{ x: number; y: number }>(page, 'touch.move');

  test('pushes while held, centres on release and on pointer cancel', async ({ page }) => {
    await open(page);
    const z = await zone(page);
    await page.mouse.move(z.x, z.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y - 40, { steps: 4 });
    expect((await move(page)).y).toBeGreaterThan(0.5);
    await page.mouse.up();
    expect(await move(page)).toEqual({ x: 0, y: 0 });

    await page.mouse.move(z.x, z.y);
    await page.mouse.down();
    await page.mouse.move(z.x + 40, z.y, { steps: 4 });
    expect((await move(page)).x).toBeGreaterThan(0.5);
    await page.locator('.tc-zone').dispatchEvent('pointercancel', { pointerId: 1, bubbles: true });
    expect(await move(page)).toEqual({ x: 0, y: 0 });
    await page.mouse.up();
  });

  test('hidden while held: centres, ignores the old pointer, and works again with a new touch', async ({ page }) => {
    await open(page);
    const z = await zone(page);
    await page.mouse.move(z.x, z.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y - 40, { steps: 4 });
    expect((await move(page)).y).toBeGreaterThan(0.5);
    await fx(page, 'setControls(false)');
    await expect.poll(() => move(page)).toEqual({ x: 0, y: 0 });
    await fx(page, 'setControls(true)');
    await page.mouse.move(z.x, z.y - 60, { steps: 4 }); // the old pointer, still down
    expect(await move(page)).toEqual({ x: 0, y: 0 });
    await page.mouse.up();
    await page.mouse.move(z.x, z.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y - 40, { steps: 4 });
    expect((await move(page)).y).toBeGreaterThan(0.5); // a fresh touch takes the stick
    await page.mouse.up();
  });

  test('hidden by a camera flight while held: the camera does not walk on afterwards', async ({ page }) => {
    await open(page);
    await page.evaluate('window.__fx.touch.enabled = true');
    const z = await zone(page);
    await page.mouse.move(z.x, z.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y - 40, { steps: 4 });
    const before = await pos(page);
    await page.waitForTimeout(300);
    expect((await pos(page))[2]).toBeLessThan(before[2] - 0.2); // the stick walks
    await fx(page, 'flyOnce(0.6)');
    await expect.poll(() => fx<boolean>(page, 'flying()')).toBe(true);
    await expect.poll(() => fx<boolean>(page, 'flying()'), { timeout: 5000 }).toBe(false);
    expect(await move(page)).toEqual({ x: 0, y: 0 });
    const after = await pos(page);
    await page.waitForTimeout(600);
    const still = await pos(page);
    expect(Math.hypot(still[0] - after[0], still[2] - after[2])).toBeLessThan(0.01);
    await page.mouse.up();
  });
});

test.describe('visitor movement and keyboard focus', () => {
  // The fixture camera is the visitor's (Preview and the tour); walkerCfg.mode
  // is the studio's Movement setting, which used to leak into it.
  for (const studioMode of ['orbit', 'fly', 'walk']) {
    test(`Preview Walk walks forward with gravity, studio Movement on ${studioMode}`, async ({ page }) => {
      await open(page);
      await page.evaluate(`window.__fx.walkerCfg.mode = '${studioMode}'; window.__fx.walkerCfg.orbitTarget = [0, 1, 0]`);
      await fx(page, 'lift(2.65)'); // a metre up in the air
      const start = await pos(page);
      await holdKey(page, 'w', 600);
      await page.waitForTimeout(300);
      const end = await pos(page);
      expect(end[2]).toBeLessThan(start[2] - 0.5); // walked forward, not swung onto an orbit
      expect(Math.abs(end[0])).toBeLessThan(0.05);
      expect(Math.abs(end[1] - 1.65)).toBeLessThan(0.05); // gravity brought it down to eye height
    });
  }

  test('W A S D walk after picking a dropdown option with the pointer', async ({ page }) => {
    await open(page);
    const select = page.getByLabel('Language');
    // a pointer pick: the press that opens it, focus, the choice
    await select.dispatchEvent('pointerdown');
    await select.focus();
    await select.selectOption('ne');
    await expect(page.getByTestId('lang')).toHaveText('ne');
    expect(await fx<string | null>(page, 'active()')).not.toBe('Language');
    const start = await pos(page);
    await holdKey(page, 'w', 400);
    expect((await pos(page))[2]).toBeLessThan(start[2] - 0.3);
    await expect(page.getByTestId('lang')).toHaveText('ne'); // W did not change the language
  });

  test('a dropdown used with the keyboard keeps its arrows, and the camera stays', async ({ page }) => {
    await open(page);
    const select = page.getByLabel('Language');
    await select.focus();
    const start = await pos(page);
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('lang')).toHaveText('ne');
    expect(await fx<string | null>(page, 'active()')).toBe('Language');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('lang')).toHaveText('zh');
    await page.waitForTimeout(200);
    const end = await pos(page);
    expect(Math.hypot(end[0] - start[0], end[2] - start[2])).toBeLessThan(0.01);
  });

  test('typing W A S D into a text field types and does not walk', async ({ page }) => {
    await open(page);
    const field = page.getByLabel('Name');
    await field.click();
    const start = await pos(page);
    await page.keyboard.type('wasd wasd');
    await expect(field).toHaveValue('wasd wasd');
    const end = await pos(page);
    expect(Math.hypot(end[0] - start[0], end[2] - start[2])).toBeLessThan(0.01);
  });
});

// Phase 2 (2026-12-01): floor snapping, idle drawing, context loss.
test.describe('floor, idle drawing and context loss', () => {
  test('placed under an upper storey and a roof, the visitor stands on the ground floor', async ({ page }) => {
    await open(page);
    await page.evaluate('window.__fx.world.slabs = [0, 3, 6]');
    await fx(page, 'setPos(0, 1.65, 3)');
    expect((await pos(page))[1]).toBeCloseTo(1.65, 2); // the old 8 m search stood it on the roof, 7.65
  });

  test('Walk holds still until the collision streams in, then stands on it', async ({ page }) => {
    await open(page);
    await page.evaluate('window.__fx.world.ready = false');
    await fx(page, 'setPos(0, 1.65, 3)');
    await fx(page, 'lift(2.2)');
    await holdKey(page, 'w', 500);
    await page.waitForTimeout(300);
    const held = await pos(page);
    expect(held[1]).toBeCloseTo(2.2, 2); // no fall through a floor that isn't there yet
    expect(held[2]).toBeCloseTo(3, 2); // and no walking on nothing
    await page.evaluate('window.__fx.world.ready = true');
    await page.keyboard.press('Shift'); // any input draws the next frame
    await expect.poll(async () => (await pos(page))[1], { timeout: 3000 }).toBeCloseTo(1.65, 2);
    await holdKey(page, 'w', 400);
    expect((await pos(page))[2]).toBeLessThan(3 - 0.3);
  });

  test('idle for 3 s it draws about 30 frames a second; any input brings back every frame', async ({ page }) => {
    await open(page);
    const rate = async (ms: number) => {
      const a = await fx<number>(page, 'frames()');
      await page.waitForTimeout(ms);
      return ((await fx<number>(page, 'frames()')) - a) * 1000 / ms;
    };
    await page.waitForTimeout(500);
    const busy = await rate(1000);
    await expect.poll(() => fx<boolean>(page, 'idle()'), { timeout: 6000 }).toBe(true);
    const idle = await rate(1500);
    await page.keyboard.down('w');
    const walking = await rate(800);
    await page.keyboard.up('w');
    console.log(`frames/s: active ${busy.toFixed(1)}, idle ${idle.toFixed(1)}, walking ${walking.toFixed(1)}`);
    expect(idle).toBeLessThanOrEqual(32);
    expect(idle).toBeGreaterThan(10); // still drawing: the SDK's update runs on every drawn frame
    expect(walking).toBeGreaterThan(idle * 1.4);
    expect(await fx<boolean>(page, 'idle()')).toBe(false);
  });

  test('a lost WebGL context says so and offers a reload, never a silent black screen', async ({ page }) => {
    await open(page);
    await fx(page, 'loseContext()');
    const alert = page.getByRole('alert').filter({ hasText: 'The 3D view stopped' });
    await expect(alert).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Reload' })).toBeVisible();
  });
});
