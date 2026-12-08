/**
 * Tab layout allows users to rearrange open file tabs by dragging them. The
 * selected file and each editor's contents remain intact after reordering.
 * This feature depends on the foundational file tabs feature.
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

test('reorders tabs without changing the active file', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles([
    { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('first content') },
    { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('second content') },
    { name: 'third.txt', mimeType: 'text/plain', buffer: Buffer.from('third content') },
  ]);
  await expect(page.getByRole('tab', { name: 'third.txt' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'first.txt' }).locator('..').dragTo(page.getByRole('tab', { name: 'third.txt' }).locator('..'));
  await expect(page.getByRole('tab')).toHaveText(['second.txt', 'third.txt', 'first.txt']);
  await expect(page.getByRole('tab', { name: 'third.txt' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'first.txt' }).click();
  await expect(page.locator('.view-lines')).toContainText('first content');
});
