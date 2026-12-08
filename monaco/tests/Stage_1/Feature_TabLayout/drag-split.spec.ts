/**
 * Dragging a file tab onto an editor edge creates a new group at that edge,
 * while retaining the other files and the moved file's contents.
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

test('dragging to the right edge creates a side-by-side group', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles([
    { name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('one content') },
    { name: 'two.txt', mimeType: 'text/plain', buffer: Buffer.from('two content') },
  ]);
  const first: Locator = page.getByRole('region', { name: 'Editor group 1' });
  await expect(first.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  const editor: Locator = first.locator('.editor');
  const bounds = await editor.boundingBox();
  if (!bounds) throw new Error('Editor is not visible');
  await first.getByRole('tab', { name: 'one.txt' }).locator('..').dragTo(editor, {
    targetPosition: { x: bounds.width - 12, y: bounds.height / 2 },
  });
  const second: Locator = page.getByRole('region', { name: 'Editor group 2' });
  await expect(first.getByRole('tab', { name: 'two.txt' })).toBeVisible();
  await expect(second.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  await expect(second.locator('.view-lines')).toContainText('one content');
  await expect(page.locator('#groups > .split')).toHaveCSS('flex-direction', 'row');
});
