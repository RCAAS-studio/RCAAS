import { test, expect, type Page } from '@playwright/test';

// These fixtures do not ship to either Node production or the static export.
test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Studio fixture is available only in the isolated test checkout');

const scene = {
  id: 'fixture', version: 2, title: 'Fixture lobby', propertyId: 'fixture-project', unitScale: 1,
  splat: { format: 'glb', variants: { high: { assetId: 'ast_fixture', meta: 'fixture.glb' } } },
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
  spawn: { position: [0, 1.65, 0], yaw: 0, eyeHeight: 1.65 },
  camera: { fov: 60, near: 0.25, far: 300, mode: 'viewpoint' },
  viewpoints: [], hotspots: [], colliders: [{ id: 'box_fixture', label: 'Boundary wall', position: [0, 1, 0], size: [1, 2, 0.2], yaw: 0, color: '#22c55e' }], tracks: [], neighbours: [],
  audio: null, cta: null, theme: null, booking: null, status: 'draft', night: null, building: 'Main', floor: 'Ground',
};

async function fixture(page: Page, options: { blocked?: boolean; conflict?: boolean } = {}) {
  const writes: { method: string; path: string; body: Record<string, unknown> | null; revision: string | undefined }[] = [];
  let live = false;
  let revision = 'fixture-v1';
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method(), path = url.pathname;
    const reply = (body: unknown, status = 200) => route.fulfill({ status, headers: { 'X-Draft-Revision': revision }, contentType: 'application/json', body: JSON.stringify(body) });
    if (method !== 'GET') writes.push({ method, path, body: request.postDataJSON(), revision: request.headers()['x-expected-revision'] });
    if (path === '/api/scenes/fixture' && method === 'GET') return reply(scene);
    if (path.endsWith('/embed') && method === 'GET') return reply({ key: 'fixture-embed-key', sites: [] });
    if (path.endsWith('/versions') && method === 'GET') return reply([]);
    if (path.endsWith('/publish') && method === 'GET') return reply({ status: live ? 'published' : 'draft', publishedVersion: live ? 1 : null, publishedAt: live ? '2026-11-15T00:00:00Z' : null, blockers: options.blocked ? ['Start view is missing.'] : [], warnings: [], ready: [] });
    if (path === '/api/scenes/fixture' && method === 'PUT') { revision = 'fixture-v2'; return reply({ ok: true }); }
    if (path.endsWith('/publish') && method === 'POST') {
      if (options.conflict) return reply({ error: 'Draft changed elsewhere. Reload before publishing.' }, 409);
      live = true; revision = 'fixture-v3'; return reply({ published: true, version: 1 });
    }
    if (path.endsWith('/unpublish') && method === 'POST') { live = false; return reply({ ok: true }); }
    // Unhandled calls never reach a running API or provider.
    return reply({ error: `Unexpected fixture request: ${method} ${path}` }, 501);
  });
  await page.goto('./browser-fixtures/studio');
  await expect(page.getByTestId('fixture-ready')).toBeVisible();
  return writes;
}

test('editor controls keep typed commit, cancel, clamping and selection behavior', async ({ page }) => {
  await fixture(page);
  const input = page.getByRole('spinbutton', { name: 'Eye level (m)' });
  await input.fill('4.2'); await input.press('Enter');
  await expect(page.getByTestId('height')).toHaveText('4.2');
  await input.fill('2.0'); await input.press('Escape');
  await expect(input).toHaveValue('4.2');
  await expect(page.getByTestId('height')).toHaveText('4.2');
  await input.fill('99'); await input.press('Enter');
  await expect(page.getByTestId('height')).toHaveText('6');
  await page.getByRole('button', { name: 'fly', exact: true }).click();
  await expect(page.getByTestId('mode')).toHaveText('fly');
  await page.getByRole('button', { name: 'Audio', exact: true }).click();
  await expect(page.getByTestId('audio')).toHaveText('true');
});

test('project cover upload and crop are independent from the space thumbnail picker', async ({ page }) => {
  await fixture(page);
  const coverWrites: Record<string, unknown>[] = [];
  const image = '/api/assets/ast_cover_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/cover.jpg';
  await page.route('**/api/properties/fixture-project/**', async route => {
    if (route.request().url().endsWith('/cover-image')) {
      expect(route.request().headers()['content-type']).toBe('image/jpeg');
      return route.fulfill({ json: { image } });
    }
    coverWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: { id: 'fixture-project' } });
  });
  const picture = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 400;
    canvas.getContext('2d')!.fillRect(0, 0, 800, 400);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByRole('button', { name: 'Inspect independent pictures' }).click();
  const panel = page.getByTestId('imagery');
  await panel.getByRole('button', { name: 'Choose project cover' }).click();
  const dialog = page.getByRole('dialog', { name: 'Cover for Synthetic project' });
  await dialog.getByLabel('Upload a cover picture').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') });
  await expect(dialog.getByRole('radio', { name: /Your picture/ })).toBeChecked();
  await dialog.getByRole('slider', { name: 'Across' }).press('End');
  await dialog.getByRole('slider', { name: 'Down' }).press('Home');
  await dialog.getByRole('button', { name: 'Save cover' }).click();
  await expect(panel.getByTestId('cover-saves')).toHaveText('1');
  expect(coverWrites).toEqual([{ image, x: 1, y: 0 }]);
  await expect(panel.getByTestId('picture-mode')).toHaveText('Automatic picture');
  await panel.getByRole('button', { name: 'Use this view' }).click();
  await expect(panel.getByTestId('picture-mode')).toHaveText('Independent picture');
  await expect(panel.getByTestId('track-intact')).toHaveText('true');
  await panel.getByRole('button', { name: 'Automatic', exact: true }).click();
  await expect(panel.getByTestId('picture-mode')).toHaveText('Automatic picture');
  await expect(panel.getByTestId('track-intact')).toHaveText('true');
  expect(coverWrites).toHaveLength(1);
});

test('a standalone panorama project stores its first photo under the new project', async ({ page }) => {
  await fixture(page);
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2048;
    canvas.height = 1024;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#64748b';
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const finalized: Record<string, unknown>[] = [];
  let saved: typeof scene | undefined;
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path === '/api/assets') return reply({ assetId: 'ast_pano_fixture' });
    if (path.endsWith('/files')) return reply({ bytesReceived: 0 });
    if (path.endsWith('/files/chunk')) return reply({ bytesReceived: request.postDataBuffer()!.length });
    if (path.endsWith('/finalize')) {
      expect(new URL(request.url()).searchParams.get('kind')).toBe('image360');
      finalized.push(request.postDataJSON());
      const result = { assetId: 'ast_pano_fixture', meta: 'lobby.png', format: 'image360', bytes: Buffer.from(image, 'base64').length, fileCount: 1, splatCount: null };
      return reply({ status: request.postDataJSON().hold ? 'validated' : 'ready', result });
    }
    if (path === '/api/properties') return reply({ id: 'pano-fixture' });
    if (path === '/api/scenes/pano-fixture-lobby') { saved = request.postDataJSON(); return reply(saved); }
    if (path === '/api/scenes') return reply([saved]);
    return reply({ ok: true });
  });
  await page.route('**/studio/pano-fixture/edit', (route) => route.fulfill({ body: 'Project editor' }));
  await page.getByRole('button', { name: 'Open new project' }).click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByPlaceholder('Basera Boutique Hotel').fill('Panorama Test');
  await dialog.getByRole('radio', { name: /360 photo/ }).click();
  await dialog.locator('input[accept="image/jpeg,image/png,image/webp"]').setInputFiles({
    name: 'lobby.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64')
  });
  await expect(dialog.getByText('360 photo uploaded')).toBeVisible();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/pano-fixture\/edit$/);
  expect(finalized).toEqual([{ hold: true }, { property: 'pano-fixture' }]);
  expect(saved?.splat.format).toBe('image360');
  expect(saved?.propertyId).toBe('pano-fixture');
  expect(saved?.spawn.position).toEqual([0, 1.65, 0]);
});

test('publishing saves unsaved edits first and keeps asset references', async ({ page }) => {
  const writes = await fixture(page);
  await page.getByRole('button', { name: 'Make unsaved change' }).click();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Publish', exact: true });
  await dialog.getByRole('button', { name: 'Publish space', exact: true }).click();
  await expect(dialog).toContainText('Published version 1.');
  expect(writes.map(write => `${write.method} ${write.path}`)).toEqual(['PUT /api/scenes/fixture', 'POST /api/scenes/fixture/publish']);
  expect(writes[0].body?.splat).toEqual(scene.splat);
  expect(writes[0].body?.look).toMatchObject({ brightness: 1.2 });
  expect(writes[1].revision).toBe('fixture-v2');
  await dialog.getByRole('button', { name: 'Unpublish', exact: true }).click();
  await expect(dialog).toContainText('Not published.');
});

test('publish blockers prevent writes and stale drafts expose recovery', async ({ page }) => {
  let writes = await fixture(page, { blocked: true });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Publish space', exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Publish', exact: true })).toContainText('Start view is missing.');
  expect(writes).toHaveLength(0);
  writes = await fixture(page, { conflict: true });
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByRole('button', { name: 'Publish space', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Publish', exact: true })).toContainText('Draft changed elsewhere.');
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe('/api/scenes/fixture/publish');
});

test('hierarchy keeps search, selection and rename commit/cancel behavior', async ({ page }) => {
  await fixture(page);
  const hierarchy = page.getByTestId('hierarchy');
  const search = hierarchy.getByRole('searchbox');
  await search.fill('welcome');
  await expect(hierarchy.getByRole('button', { name: /Welcome hotspot/ })).toBeVisible();
  await expect(hierarchy.getByRole('button', { name: /Lobby track/ })).toHaveCount(0);
  await hierarchy.getByRole('button', { name: /Welcome hotspot/ }).click();
  await expect(page.getByTestId('selection')).toHaveText('{"type":"hotspot","id":"hs_fixture"}');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  const scene = hierarchy.getByRole('button').filter({ hasText: 'Fixture lobby' });
  await scene.dblclick();
  await hierarchy.getByRole('textbox', { name: 'Rename Fixture lobby' }).fill('Discard this');
  await hierarchy.getByRole('textbox', { name: 'Rename Fixture lobby' }).press('Escape');
  await expect(scene).toBeVisible();
  await scene.focus(); await scene.press('F2');
  await hierarchy.getByRole('textbox', { name: 'Rename Fixture lobby' }).fill('Renamed lobby');
  await hierarchy.getByRole('textbox', { name: 'Rename Fixture lobby' }).press('Enter');
  await expect(hierarchy.getByRole('button').filter({ hasText: 'Renamed lobby' })).toBeVisible();
});

test('hotspot and collision inspectors preserve coordinates, payload and minimum wall size', async ({ page }) => {
  await fixture(page);
  const inspector = page.getByTestId('inspector');
  const x = inspector.locator('.ed2-step-x input');
  await x.fill('2.5'); await x.press('Enter');
  const hotspot = JSON.parse(await page.getByTestId('hotspot-doc').innerText());
  expect(hotspot.position).toEqual([2.5, 2, 3]);
  expect(hotspot.payload).toEqual({ text: 'Original welcome', url: 'https://example.test/preserved' });
  await inspector.getByRole('button', { name: 'Look at', exact: true }).click();
  await expect(page.getByTestId('commands')).toContainText('["lookAtHotspot","hs_fixture"]');
  await page.getByRole('button', { name: 'Inspect collider', exact: true }).click();
  const sizeX = inspector.locator('.ed2-step-x input').nth(1);
  await sizeX.fill('-4'); await sizeX.press('Enter');
  const collider = JSON.parse(await page.getByTestId('collider-doc').innerText());
  expect(collider.size).toEqual([0.05, 2, 0.2]);
  expect(collider.position).toEqual([0, 1, 0]);
});

test('track inspector keeps editable commands and baked-track restrictions', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: 'Inspect track', exact: true }).click();
  const inspector = page.getByTestId('inspector');
  const duration = inspector.getByRole('spinbutton', { name: 'Length (s)' });
  await duration.fill('18'); await duration.press('Enter');
  expect(JSON.parse(await page.getByTestId('track-doc').innerText()).seconds).toBe(18);
  await inspector.getByRole('button', { name: /Keyframe/ }).click();
  await expect(page.getByTestId('commands')).toContainText('["appendWpTo","track_fixture"]');
  await page.getByRole('button', { name: 'Use baked track', exact: true }).click();
  await expect(inspector.locator('input.ed2-name')).toBeDisabled();
  await expect(inspector.getByRole('button', { name: /Keyframe/ })).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: /Delete/ })).toHaveCount(0);
  await duration.fill('20'); await duration.press('Enter');
  expect(JSON.parse(await page.getByTestId('track-doc').innerText()).seconds).toBe(18);
});

/** Undo listens on the window and leaves typing in a box to the browser, so press it with nothing focused. */
async function undoKey(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+z');
}

test('multi-select: modifier clicks build a group, shared edits and delete are one undo step each (2026-12-18)', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: 'Inspect group and timeline', exact: true }).click();
  const group = page.getByTestId('group');
  const row = (name: string) => group.getByRole('button', { name: new RegExp(name) }).first();
  const doc = async () => JSON.parse(await page.getByTestId('group-hotspots').innerText()) as { id: string; label: string; radius: number; position: number[]; payload: Record<string, unknown> }[];
  // the fixture seeds its three hotspots in an effect: read them once they are there (on a slow
  // phone run the first read came back empty, and every later comparison was against nothing)
  await expect.poll(async () => (await doc()).map(h => h.id)).toEqual(['hs_a', 'hs_b', 'hs_c']);
  const before = await doc();

  await row('Reception').click();
  await row('To the garden').click({ modifiers: ['ControlOrMeta'] });
  await row('Menu').click({ modifiers: ['Shift'] });
  await expect(group.getByText('3 hotspots selected', { exact: true })).toBeVisible();
  for (const name of ['Reception', 'To the garden', 'Menu']) await expect(row(name)).toHaveAttribute('aria-pressed', 'true');
  await row('Menu').click({ modifiers: ['ControlOrMeta'] }); // takes one out again
  await expect(group.getByText('2 hotspots selected', { exact: true })).toBeVisible();
  await expect(row('Menu')).toHaveAttribute('aria-pressed', 'false');

  await group.getByRole('combobox', { name: 'Name label for visitors' }).selectOption('always');
  let now = await doc();
  expect(now.filter(h => h.payload.reveal === 'always').map(h => h.id)).toEqual(['hs_a', 'hs_b']);
  // destinations, content and positions are untouched
  expect(now.map(h => ({ ...h, payload: { ...h.payload, reveal: undefined } }))).toEqual(before.map(h => ({ ...h, payload: { ...h.payload, reveal: undefined } })));
  await undoKey(page);
  expect(await doc()).toEqual(before);

  await group.getByRole('button', { name: 'Delete 2', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete 2 hotspots?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await doc()).toEqual(before);
  await group.getByRole('button', { name: 'Delete 2', exact: true }).click();
  await confirm.getByRole('button', { name: 'Delete 2 hotspots' }).click();
  now = await doc();
  expect(now.map(h => h.id)).toEqual(['hs_c']);
  await expect(page.getByTestId('group-picked')).toHaveText('[]');
  await undoKey(page);
  expect(await doc()).toEqual(before);

  await row('Reception').click();
  await row('Menu').click({ modifiers: ['ControlOrMeta'] });
  await group.getByRole('button', { name: 'Duplicate', exact: true }).click();
  now = await doc();
  expect(now).toHaveLength(5);
  const copy = now.find(h => h.label === 'Menu (copy)')!;
  expect(copy.payload).toEqual(before[2].payload);
  expect(copy.position).toEqual([4.25, 1.5, 2]);
  await undoKey(page);
  expect(await doc()).toEqual(before);
  await page.keyboard.press('Escape'); // Esc is EditorShell's; the fixture keeps the group
});

test('track timeline: keyframes by keyboard, reorder, guarded delete, length and play, with undo (2026-12-18)', async ({ page }) => {
  await fixture(page);
  await page.getByRole('button', { name: 'Inspect group and timeline', exact: true }).click();
  const timeline = page.getByRole('region', { name: 'Timeline of Timeline track' });
  const path = async () => (JSON.parse(await page.getByTestId('timeline-track').innerText()) as { path: { pos: number[] }[]; seconds: number }).path.map(w => w.pos[0]);
  const marks = timeline.getByRole('listbox', { name: 'Keyframes' }).getByRole('option');
  await expect(marks).toHaveCount(3);
  await expect(marks.nth(2)).toHaveAccessibleName(/Keyframe 3 of 3, the arrival, at 6\.0 s/);

  await marks.nth(0).click();
  await expect(marks.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('commands')).toContainText(/"goToWp","[^"]+",0/);
  await page.keyboard.press('ArrowRight');
  await expect(marks.nth(1)).toBeFocused();
  await expect(marks.nth(1)).toHaveAttribute('aria-selected', 'true');
  // arrow keys inside the timeline are its own, not the walker's
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-own-keys]'))).toBe(true);

  await timeline.getByRole('button', { name: 'Move later' }).click();
  expect(await path()).toEqual([0, 2, 1]);
  await expect(timeline.getByText('The arrival keyframe changed.')).toBeVisible();
  await undoKey(page);
  expect(await path()).toEqual([0, 1, 2]);

  await marks.nth(1).click();
  await marks.nth(1).press('Delete');
  const confirm = page.getByRole('alertdialog', { name: 'Delete keyframe 2?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await path()).toEqual([0, 1, 2]);
  await timeline.getByRole('button', { name: 'Delete', exact: true }).click();
  await confirm.getByRole('button', { name: 'Delete keyframe' }).click();
  expect(await path()).toEqual([0, 2]);
  await undoKey(page);
  expect(await path()).toEqual([0, 1, 2]);

  const length = timeline.getByRole('spinbutton');
  await length.fill('12');
  expect(JSON.parse(await page.getByTestId('timeline-track').innerText()).seconds).toBe(12);
  await length.fill('600'); // out of range is ignored, not clamped into a surprise
  expect(JSON.parse(await page.getByTestId('timeline-track').innerText()).seconds).toBe(12);

  await timeline.getByRole('button', { name: 'Play from the playhead' }).click();
  await expect(page.getByTestId('commands')).toContainText('"previewTrack"');
  await timeline.getByRole('button', { name: 'Timeline', exact: false }).first().click();
  await expect(marks).toHaveCount(0);
});

test('the editor under 1024 px explains itself and never starts the renderer (2026-12-18)', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  const user = { id: 'u_fixture', name: 'Fixture Owner', email: 'owner@example.test', role: 'admin' };
  const property = { id: 'fixture-project', title: 'Fixture Hotel', access: 'owner', features: { reservations: true, website: true } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/session') return route.fulfill({ json: { authenticated: true, user } });
    if (path === '/api/properties/fixture-project') return route.fulfill({ json: property });
    if (path === '/api/scenes') return route.fulfill({ json: [{ ...scene, propertyId: 'fixture-project' }] });
    return route.fulfill({ status: 501, json: { error: `Unexpected fixture request: ${path}` } });
  });
  await page.goto('./studio/fixture-project/edit');
  await expect(page.getByRole('heading', { name: 'The editor needs a wider screen' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Fixture Hotel' })).toHaveAttribute('href', '/studio/fixture-project');
  await expect(page.getByRole('link', { name: 'Reservations' })).toHaveAttribute('href', '/studio/fixture-project/reservations');
  await expect(page.getByRole('link', { name: /Its live tours/ })).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
