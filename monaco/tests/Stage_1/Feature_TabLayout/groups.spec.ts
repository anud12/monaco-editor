/**
 * Editor groups provide side-by-side or stacked editors. Tabs can be moved
 * between groups without losing their contents, and closing a group preserves
 * its files by moving them into another group.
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

test('splits and moves a tab between groups, then closes the group', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles([
    { name: 'file.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
    { name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('other') },
  ]);
  await expect(page.getByRole('tab', { name: 'file.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Split right' }).click();
  const first = page.getByRole('region', { name: 'Editor group 1' });
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await expect(second).toBeVisible();
  await first.getByRole('tab', { name: 'file.txt' }).locator('..').dragTo(second.getByRole('tablist'));
  await expect(second.getByRole('tab', { name: 'file.txt' })).toBeVisible();
  await expect(second.locator('.view-lines')).toContainText('hello');
  await page.getByRole('button', { name: 'Close group' }).click();
  await expect(second).toHaveCount(0);
  await expect(first.getByRole('tab', { name: 'file.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Split down' }).click();
  await expect(page.locator('#groups > .split')).toHaveCSS('flex-direction', 'column');
});

test('merging the last tab removes its empty source group', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles([
    { name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('one') },
    { name: 'two.txt', mimeType: 'text/plain', buffer: Buffer.from('two') },
  ]);
  const first = page.getByRole('region', { name: 'Editor group 1' });
  await expect(first.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Split right' }).click();
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await first.getByRole('tab', { name: 'one.txt' }).locator('..').dragTo(second.getByRole('tablist'));
  await expect(first).toBeVisible();
  await second.getByRole('tab', { name: 'one.txt' }).locator('..').dragTo(first.getByRole('tablist'));
  await expect(second).toHaveCount(0);
  await expect(first.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  await expect(first.getByRole('tab', { name: 'two.txt' })).toBeVisible();
  await expect(first.locator('.view-lines')).toContainText('one');
});
