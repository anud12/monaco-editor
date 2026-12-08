/**
 * Split dividers resize neighboring editor groups with pointer dragging or
 * keyboard arrows, without altering unrelated groups or losing their files.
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

test('resizes side-by-side groups by dragging and using the keyboard', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Split right' }).click();
  const first: Locator = page.getByRole('region', { name: 'Editor group 1' });
  const divider: Locator = page.getByRole('separator', { name: 'Resize left and right groups' });
  const before = await first.boundingBox();
  const handle = await divider.boundingBox();
  if (!before || !handle) throw new Error('Split is not visible');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 100, handle.y + handle.height / 2, { steps: 5 });
  await page.mouse.up();
  const after = await first.boundingBox();
  if (!after) throw new Error('Group is not visible');
  expect(after.width).toBeGreaterThan(before.width + 50);
  await divider.focus();
  await page.keyboard.press('ArrowLeft');
  const keyboard = await first.boundingBox();
  if (!keyboard) throw new Error('Group is not visible');
  expect(keyboard.width).toBeLessThan(after.width);
});

test('resizes nested stacked groups without changing the outside group width', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.getByRole('button', { name: 'Split down' }).click();
  const outside: Locator = page.getByRole('region', { name: 'Editor group 1' });
  const top: Locator = page.getByRole('region', { name: 'Editor group 2' });
  const divider: Locator = page.getByRole('separator', { name: 'Resize top and bottom groups' });
  const outsideBefore = await outside.boundingBox();
  const topBefore = await top.boundingBox();
  if (!outsideBefore || !topBefore) throw new Error('Groups are not visible');
  await divider.focus();
  await page.keyboard.press('ArrowDown');
  const outsideAfter = await outside.boundingBox();
  const topAfter = await top.boundingBox();
  if (!outsideAfter || !topAfter) throw new Error('Groups are not visible');
  expect(topAfter.height).toBeGreaterThan(topBefore.height);
  expect(Math.abs(outsideAfter.width - outsideBefore.width)).toBeLessThan(2);
});

test('resizes an outer divider after its left group is split vertically', async ({ page }: { page: Page }): Promise<void> => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Split right' }).click();
  const left: Locator = page.getByRole('region', { name: 'Editor group 1' });
  const right: Locator = page.getByRole('region', { name: 'Editor group 2' });
  await left.locator('.tabs').click();
  await page.getByRole('button', { name: 'Split down' }).click();
  const bottom: Locator = page.getByRole('region', { name: 'Editor group 3' });
  const outer: Locator = page.getByRole('separator', { name: 'Resize left and right groups' });
  const before = await left.boundingBox();
  const bottomBefore = await bottom.boundingBox();
  const handle = await outer.boundingBox();
  if (!before || !bottomBefore || !handle) throw new Error('Layout is not visible');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(120, handle.y + handle.height / 2, { steps: 6 });
  await page.mouse.up();
  const after = await left.boundingBox();
  const bottomAfter = await bottom.boundingBox();
  const rightAfter = await right.boundingBox();
  const handleAfter = await outer.boundingBox();
  if (!after || !bottomAfter || !rightAfter || !handleAfter) throw new Error('Layout is not visible');
  expect(after.width).toBeLessThan(before.width / 2);
  expect(Math.abs(after.width - bottomAfter.width)).toBeLessThan(2);
  expect(Math.abs(after.height - before.height)).toBeLessThan(2);
  expect(Math.abs(bottomAfter.height - bottomBefore.height)).toBeLessThan(2);
  expect(Math.abs(handleAfter.x - 120)).toBeLessThan(10);
  expect(rightAfter.width).toBeGreaterThan(after.width);
});
