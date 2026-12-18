import { test, expect } from '@playwright/test';

test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Synthetic fixture only');

test('enquiry remains usable through initial loading, failure and subsequent scene loads', async ({ page }, info) => {
  let submissions = 0;
  await page.route('**/api/**', async route => {
    if (route.request().url().endsWith('/api/synthetic-cover.png')) {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="800" height="450" fill="#8b735d"/><path d="M0 450 400 40 800 450" fill="#c0af99"/></svg>' });
    }
    if (route.request().url().endsWith('/api/leads')) {
      submissions++;
      expect(route.request().postDataJSON()).toMatchObject({ name: 'Synthetic guest', sceneId: 'synthetic-lobby' });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/browser-fixtures/tour-gate');
  const ask = page.getByRole('button', { name: 'Ask about this space' });
  const dialog = page.getByRole('dialog', { name: 'Ask about this space' });
  const stage = (value: string) => page.evaluate(value => (window as unknown as { setTourStage: (v: string) => void }).setTourStage(value), value);
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
  await expect(page.locator('.vw-cover')).toBeVisible();
  if (process.env.RCAAS_CAPTURE_REFINEMENT) {
    // Reproduce the original stacking rule for the synthetic before image.
    const style = await page.addStyleTag({ content: '.vw[data-gate] .vw-cta-btn { z-index: 11 !important; } .vw[data-gate] .vw-enter { bottom: 0 !important; }' });
    await page.screenshot({ path: `docs/studio/screenshots/advanced-2026-12-18/before-enquiry-${info.project.name}.png`, animations: 'disabled', style: 'nextjs-portal { display: none !important; }' });
    await style.evaluate(el => el.parentNode?.removeChild(el));
    await page.screenshot({ path: `docs/studio/screenshots/advanced-2026-12-18/after-loading-${info.project.name}.png`, animations: 'disabled', style: 'nextjs-portal { display: none !important; }' });
  }
  await ask.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Send enquiry' }).click();
  await expect(dialog.locator('.vw-sheet-err')).toBeVisible();
  await dialog.getByLabel('Name', { exact: true }).fill('Synthetic guest');
  await dialog.getByLabel('Phone', { exact: true }).fill('+9779800000000');
  if (process.env.RCAAS_CAPTURE_REFINEMENT) await page.screenshot({ path: `docs/studio/screenshots/advanced-2026-12-18/after-enquiry-${info.project.name}.png`, animations: 'disabled', style: 'nextjs-portal { display: none !important; }' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await stage('missing');
  await expect(page.locator('.vw-enter-state')).toContainText('still being prepared');
  await ask.click();
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Synthetic guest');
  await page.locator('.vw-sheet-scrim').click({ position: { x: 5, y: 5 } });
  await expect(dialog).toHaveCount(0);
  await stage('error');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await ask.click();
  await dialog.getByRole('button', { name: 'Send enquiry' }).click();
  await expect(dialog.getByRole('heading')).toContainText('Thanks');
  expect(submissions).toBe(1);
  await dialog.getByRole('button', { name: 'Keep exploring' }).click();
  await page.getByRole('button', { name: 'Try again' }).click();
  await stage('ready');
  await page.getByRole('button', { name: 'Start virtual tour' }).click();
  await expect(page.getByRole('radiogroup', { name: 'How to move' })).toBeVisible();
  await page.getByRole('radio', { name: /Walk/ }).click();
  await expect(page.getByRole('radio', { name: /Walk/ })).toHaveAttribute('aria-checked', 'true');
  await stage('loading');
  await expect(page.locator('.vw-load')).toContainText('42%');
  await ask.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await stage('ready');
  await expect(page.locator('.vw-cover')).toBeHidden();
  await page.getByRole('radio', { name: /Fly/ }).click();
  await expect(page.getByRole('radio', { name: /Fly/ })).toHaveAttribute('aria-checked', 'true');
});

test('website tour preview displays the enquiry form without sending enquiries or metrics', async ({ page }) => {
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().url());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/browser-fixtures/tour-gate?preview=site');
  await page.getByRole('button', { name: 'Ask about this space' }).click();
  const dialog = page.getByRole('dialog', { name: 'Ask about this space' });
  await dialog.getByLabel('Name', { exact: true }).fill('Synthetic guest');
  await dialog.getByLabel('Phone', { exact: true }).fill('9800000000');
  await expect(dialog.getByRole('button', { name: /Preview: enquiries/ })).toBeDisabled();
  await dialog.locator('form').evaluate(form => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })));
  expect(writes).toEqual([]);
});
