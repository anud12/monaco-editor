/**
 * Splitting one editor group changes only that group's layout. Nested vertical
 * and horizontal splits coexist, and removing a nested group collapses its
 * container without disturbing other groups.
 */
import { test, expect, type Page, type Locator } from '../../fixtures';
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

test('splits the middle of three columns without stacking its neighbors', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.getByRole('button', { name: 'Split right' }).click();
  const left: Locator = page.getByRole('region', { name: 'Editor group 1' });
  const middle: Locator = page.getByRole('region', { name: 'Editor group 2' });
  const right: Locator = page.getByRole('region', { name: 'Editor group 3' });
  await middle.locator('.tabs').click();
  await page.getByRole('button', { name: 'Split down' }).click();
  const bottom: Locator = page.getByRole('region', { name: 'Editor group 4' });
  const a = await left.boundingBox();
  const b = await middle.boundingBox();
  const c = await right.boundingBox();
  const d = await bottom.boundingBox();
  if (!a || !b || !c || !d) throw new Error('Groups not visible');
  expect(a.x).toBeLessThan(b.x);
  expect(b.x).toBeLessThan(c.x);
  expect(d.x).toBe(b.x);
  expect(d.y).toBeGreaterThan(b.y);
  expect(a.height).toBeGreaterThan(b.height);
  expect(c.height).toBeGreaterThan(b.height);
  await page.getByRole('button', { name: 'Close group' }).click();
  await expect(bottom).toHaveCount(0);
  const restored = await middle.boundingBox();
  if (!restored) throw new Error('Middle group not visible');
  expect(Math.abs(restored.height - a.height)).toBeLessThan(3);
});
