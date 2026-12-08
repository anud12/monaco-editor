/** The desktop title bar uses native window controls without an application menu. */
import { test, expect, desktopMenuIsRemoved, type Page } from '../../fixtures';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

test.skip(process.env.TEST_MODE !== 'desktop', 'The native title bar exists only in desktop mode.');

test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});

test('hides the menu and retains native window controls beside the search', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  expect(await desktopMenuIsRemoved(page)).toBe(true);
  await expect(page.getByRole('searchbox', { name: 'Search commands' })).toBeVisible();
  expect(await page.evaluate((): boolean => (navigator as Navigator & { windowControlsOverlay: { visible: boolean } }).windowControlsOverlay.visible)).toBe(true);
  await expect(page.locator('.toolbar')).toHaveCSS('-webkit-app-region', 'drag');
  await expect(page.locator('.command-search')).toHaveCSS('-webkit-app-region', 'no-drag');
});
