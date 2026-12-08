/**
 * The toolbar presents related actions as accessible button groups that remain
 * visible and usable at both wide and narrow browser widths.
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

test('uses responsive button groups with accessible action buttons', async ({ page }: { page: Page }): Promise<void> => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const toolbar = page.locator('.toolbar');
  await expect(page.getByRole('group', { name: 'File actions' })).toHaveCSS('display', 'flex');
  await expect(page.getByRole('group', { name: 'Layout actions' }).getByRole('button')).toHaveCount(3);
  await expect(page.getByRole('group', { name: 'Diagnostics' }).getByRole('button', { name: 'Export state' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Split right' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open files' })).toBeVisible();
  const overflow: boolean = await toolbar.evaluate((node: HTMLElement): boolean => node.scrollWidth > node.clientWidth);
  expect(overflow).toBe(false);
  await page.getByRole('button', { name: 'Split right' }).click();
  await expect(page.getByRole('region', { name: 'Editor group 2' })).toBeVisible();
});
