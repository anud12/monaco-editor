/**
 * The top bar offers an accessible command search at wide and narrow widths.
 * Clicking it or focusing it with the keyboard opens Monaco's command palette.
 */
import { test, expect, type Page } from '../../fixtures';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});

test('opens the command palette from a responsive search field', async ({ page }: { page: Page }): Promise<void> => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const toolbar = page.locator('.toolbar');
  const search = page.getByRole('searchbox', { name: 'Search commands' });
  await expect(search).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'New', exact: true })).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'Open' })).toBeVisible();
  const overflow: boolean = await toolbar.evaluate((node: HTMLElement): boolean => node.scrollWidth > node.clientWidth);
  expect(overflow).toBe(false);
  await search.focus();
  const input = page.locator('.quick-input-widget:visible input');
  await expect(input).toBeVisible();
  await input.fill('>View: Split Right');
  await expect(page.locator('.quick-input-widget:visible .quick-input-list')).toContainText('View: Split Right');
  await input.press('Enter');
  await expect(page.getByRole('region', { name: 'Editor group 2' })).toBeVisible();
});

test('fills the available top bar and leaves space for window controls', async ({ page }: { page: Page }): Promise<void> => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('/');
  const search = page.locator('.command-search');
  const box = await search.boundingBox();
  if (!box) throw new Error('Search field not visible');
  const openBox = await page.getByRole('button', { name: 'Open' }).boundingBox();
  if (!openBox) throw new Error('Open button not visible');
  expect(box.x).toBeGreaterThan(openBox.x + openBox.width - 1);
  const viewportWidth: number = await page.evaluate((): number => window.innerWidth);
  if (process.env.TEST_MODE === 'desktop') {
    const overlay = await page.evaluate((): { visible: boolean; x: number; width: number } => {
      const controls = (navigator as Navigator & { windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
      const rect: DOMRect = controls.getTitlebarAreaRect();
      return { visible: controls.visible, x: rect.x, width: rect.width };
    });
    expect(overlay.visible).toBe(true);
    expect(box.x + box.width).toBeLessThanOrEqual(overlay.x + overlay.width);
    expect(viewportWidth - box.x - box.width).toBeGreaterThanOrEqual(100);
  } else {
    expect(viewportWidth - box.x - box.width).toBeCloseTo(100, 0);
  }
});
