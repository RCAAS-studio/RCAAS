import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
const synthetic = JSON.parse(readFileSync(new URL('./fixtures/client-site.json', import.meta.url), 'utf8')) as typeof import('./fixtures/client-site.json');

test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Synthetic API fixture only');
const id = synthetic.project.id;
const editor = `/studio/${id}/site`;
const date = '2026-12-19';
const calendar = { today: '2026-12-18', first: date, last: '2027-03-18', taken: {} };
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJb4AAAAASUVORK5CYII=', 'base64');

test('public showcase finds a space by name and keeps pending spaces non-interactive', async ({ page }) => {
  await page.goto('/t');
  await expect(page.getByRole('heading', { name: 'Synthetic hotel' })).toBeVisible();
  await expect(page.getByText('Future hall')).toBeVisible();
  await expect(page.getByRole('link', { name: /Synthetic pending/ })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a project or space' }).fill('Science lab');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('1 project matching')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Synthetic campus' })).toBeVisible();
  await expect(page.locator('#tours').getByText('Synthetic hotel')).toHaveCount(0);
  await page.getByRole('link', { name: 'Clear search' }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic hotel' })).toBeVisible();
});

test('the tours pages wear rcaas.tech\'s own nav, which links back to its pages (2026-12-18)', async ({ page, isMobile }) => {
  await page.goto('/t');
  const bar = page.locator('header.snav');
  await expect(bar.getByRole('link', { name: 'RCAAS Technology, home' })).toHaveAttribute('href', '/');
  if (isMobile) {
    // the phone's Menu card, opened and shut with Escape, Live tours marked as here
    await bar.getByRole('button', { name: /menu/i }).click();
    const live = page.getByRole('link', { name: /Live tours/ }).last();
    await expect(live).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(live).toBeHidden();
  } else {
    const main = bar.getByRole('navigation', { name: 'Main' });
    await expect(main.getByRole('link', { name: 'Live tours' })).toHaveAttribute('aria-current', 'page');
    // one tours host here (no NEXT_PUBLIC_TOURS_URL), so rcaas.tech's paths as they are
    await expect(main.getByRole('link', { name: 'Platform' })).toHaveAttribute('href', '/platform/');
    await expect(main.getByRole('link', { name: 'What we create' })).toHaveAttribute('href', '/services/');
  }
  // the page scrolls the window, as rcaas.tech does, so the nav folds on the way down and stays in view
  await page.mouse.wheel(0, 1600);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  if (!isMobile) await expect(bar).toHaveAttribute('data-collapsed', '');
  await expect(bar).toBeInViewport();
  // a project's page: the same nav, its own name in the row under it
  await page.goto('/t/synthetic-hotel');
  await expect(page.locator('header.snav').getByRole('link', { name: 'RCAAS Technology, home' })).toBeVisible();
  await expect(page.locator('.hub-top').getByText('Synthetic hotel')).toBeVisible();
  // and following it leaves the tours for rcaas.tech's own page
  await page.locator('header.snav').getByRole('link', { name: 'RCAAS Technology, home' }).click();
  await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/real places/i);
});

test('marketing showcase filters and opens and closes a keyboard-accessible preview', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ json: [] }));
  await page.goto('/work');
  await page.getByRole('button', { name: 'Heritage', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Heritage', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const open = page.getByRole('button', { name: 'Explore in 3D' });
  await expect(open).toHaveCount(1);
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Chilancho Stupa' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close modal' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('website editor retains draft on failed preview, saves before preview and publishes explicitly', async ({ page, context }) => {
  test.setTimeout(60000);
  let draft = structuredClone(synthetic.site);
  let fail = true;
  let saves = 0;
  let publishes = 0;
  let imageUploads = 0;
  const live = () => ({ ...synthetic, site: { ...draft, booking: null, stays: null }, tour: { space: 'synthetic-lobby', title: 'Synthetic lobby', key: 'fixture' }, preview: true });
  await context.route('**/tour?**', route => route.fulfill({ body: 'Synthetic tour frame' }));
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path.endsWith('/auth/session')) return route.fulfill({ json: { authenticated: true, user: { name: 'Synthetic editor', role: 'editor' } } });
    if (path === `/api/properties/${id}`) return route.fulfill({ json: { ...synthetic.project, access: 'owner' } });
    if (path.endsWith('/draft')) {
      if (method === 'PUT') {
        saves++;
        if (fail) return route.fulfill({ status: 503, json: { error: 'Synthetic save failure' } });
        draft = route.request().postDataJSON();
      }
      return route.fulfill({ json: { draft, publishedAt: synthetic.publishedAt, spaces: [] } });
    }
    if (path.endsWith('/images')) {
      imageUploads++;
      await new Promise(resolve => setTimeout(resolve, 900));
      return route.fulfill({ json: { path: `site_${id}/img-1.png` } });
    }
    if (path.includes('/api/assets/')) return route.fulfill({ body: pixel, contentType: 'image/png' });
    if (path.endsWith('/preview')) return route.fulfill({ json: live() });
    if (path.endsWith('/preview/events/availability')) return route.fulfill({ json: calendar });
    if (path.endsWith('/publish')) { publishes++; return route.fulfill({ json: { publishedAt: synthetic.publishedAt } }); }
    return route.fulfill({ json: {}, status: 404 });
  });
  await page.goto(editor);
  const title = page.locator('#se-opening').getByLabel('Title', { exact: true });
  await expect(title).toHaveValue(synthetic.site.hero.title);
  await page.getByRole('radio', { name: 'Inter', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Inter', exact: true })).toHaveAttribute('aria-checked', 'true');
  await title.fill('Edited synthetic draft');
  await page.getByRole('button', { name: 'Preview ↗' }).click();
  await expect(page.getByText('Synthetic save failure')).toBeVisible();
  await expect(title).toHaveValue('Edited synthetic draft');
  expect(publishes).toBe(0);
  fail = false;
  await page.locator('#se-opening input[type="file"]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: pixel });
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
  await expect(title).toHaveValue('Edited synthetic draft');
  const previewPromise = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Preview ↗' }).click();
  const preview = await previewPromise;
  await expect(preview.getByRole('heading', { level: 1 })).toHaveText('Edited synthetic draft', { timeout: 20000 });
  await expect(preview.locator('iframe#ws-tour')).toHaveAttribute('src', /preview=site/);
  await expect(preview.getByRole('group', { name: 'Pick the day' })).toBeVisible();
  await preview.close();
  expect(saves).toBeGreaterThanOrEqual(2);
  const publicPage = await context.newPage();
  await publicPage.goto(`/s/${id}`);
  await expect(publicPage.getByRole('heading', { level: 1 })).toHaveText(synthetic.site.hero.title);
  await publicPage.close();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Published.');
  expect(publishes).toBe(1);
  expect(imageUploads).toBe(1);
  expect(draft.hero.image).toBe(`site_${id}/img-1.png`);
  expect(draft).toMatchObject({ font: 'inter' });
});

async function chooseEvent(page: Page) {
  await page.getByRole('button', { name: /Synthetic hall/ }).click();
  await page.getByRole('group', { name: 'Pick the day' }).getByRole('button', { name: /19 December: free/ }).click();
  await page.getByRole('button', { name: 'Daytime', exact: true }).click();
  await page.getByLabel(/How many guests/).fill('10');
  await page.getByLabel('What kind of event').selectOption('Meeting');
}

test('public client event form validates and sends one request with retry fingerprint', async ({ page }) => {
  let sent = 0;
  await page.route('**/api/**', async route => {
    if (route.request().url().endsWith('/events/availability')) return route.fulfill({ json: calendar });
    if (route.request().method() === 'POST' && route.request().url().endsWith('/events')) {
      sent++;
      expect(route.request().postDataJSON()).toMatchObject({ hall: 'hall', guests: 10, date, submissionId: expect.stringMatching(/^[a-f0-9]{32}$/) });
      return route.fulfill({ json: { ok: true, id: 'synthetic-request' } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(`/s/${id}`);
  await chooseEvent(page);
  const send = page.getByRole('button', { name: /Request Synthetic hall/ });
  await send.click();
  await expect(page.getByText('Add your name and phone, so we can confirm.')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic guest');
  await page.getByLabel('Phone', { exact: true }).fill('9800000000');
  await send.click();
  await expect(page.getByText(/Nothing is booked until we confirm/)).toBeVisible();
  expect(sent).toBe(1);
});

test('reservation inbox filters guests, updates status and keeps venue dates', async ({ page }) => {
  let status = 'requested';
  const reservation = () => ({ id: 'synthetic-reservation', kind: 'event', hall: 'hall', hallLabel: 'Synthetic hall', occasion: 'Meeting', date, time: '', session: 'day', name: 'Synthetic guest', phone: '9800000000', email: 'guest@example.test', party: 10, status });
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/session')) return route.fulfill({ json: { authenticated: true, user: { name: 'Synthetic staff', role: 'staff' } } });
    if (path === `/api/properties/${id}`) return route.fulfill({ json: { ...synthetic.project, access: 'staff' } });
    if (route.request().method() === 'PATCH') {
      status = route.request().postDataJSON().status;
      return route.fulfill({ json: reservation() });
    }
    if (path.endsWith('/reservations')) return route.fulfill({ json: { reservations: [reservation()], booking: null, stays: null, events: synthetic.site.events, today: date, datesByZone: { 'Asia/Kathmandu': '2026-12-18' } } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`/studio/${id}/reservations`);
  await expect(page.getByText('Synthetic guest', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Tomorrow/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Booking setup' })).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: 'Search reservations' });
  await search.fill('missing');
  await expect(page.getByText('No reservations match your search.')).toBeVisible();
  await search.fill('Synthetic guest');
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Reservation updated: Confirmed.')).toBeVisible();
  await page.getByRole('tab', { name: 'Upcoming' }).click();
  await expect(page.getByText('Synthetic guest', { exact: true })).toBeVisible();
  await expect(page.locator('.rs-status')).toHaveText('Confirmed');
});
