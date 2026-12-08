/**
 * Dragging tabs to editor edges creates groups in the requested direction;
 * dropping in an existing editor's center moves the tab without creating a
 * group. Dirty content must survive these layout operations.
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

type Edge = 'left' | 'top' | 'bottom';
for (const edge of ['left', 'top', 'bottom'] as const) {
  test(`dragging to the ${edge} edge creates a group in the correct position`, async ({ page }: { page: Page }): Promise<void> => {
    await page.goto('/');
    await page.locator('#file-input').setInputFiles([
      { name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('one') },
      { name: 'two.txt', mimeType: 'text/plain', buffer: Buffer.from('two') },
    ]);
    const first: Locator = page.getByRole('region', { name: 'Editor group 1' });
    const tab: Locator = first.getByRole('tab', { name: 'one.txt' });
    await expect(tab).toBeVisible();
    const editor: Locator = first.locator('.editor');
    const bounds = await editor.boundingBox();
    if (!bounds) throw new Error('Editor is not visible');
    const positions: Record<Edge, { x: number; y: number }> = {
      left: { x: 8, y: bounds.height / 2 },
      top: { x: bounds.width / 2, y: 8 },
      bottom: { x: bounds.width / 2, y: bounds.height - 8 },
    };
    await tab.locator('..').dragTo(editor, { targetPosition: positions[edge] });
    const second: Locator = page.getByRole('region', { name: 'Editor group 2' });
    await expect(second.getByRole('tab', { name: 'one.txt' })).toBeVisible();
    await expect(first.getByRole('tab', { name: 'two.txt' })).toBeVisible();
    await expect(page.locator('#groups > .split')).toHaveCSS('flex-direction', edge === 'left' ? 'row' : 'column');
    const firstBox = await first.boundingBox();
    const secondBox = await second.boundingBox();
    if (!firstBox || !secondBox) throw new Error('Groups are not visible');
    if (edge === 'left') expect(secondBox.x).toBeLessThan(firstBox.x);
    if (edge === 'top') expect(secondBox.y).toBeLessThan(firstBox.y);
    if (edge === 'bottom') expect(secondBox.y).toBeGreaterThan(firstBox.y);
  });
}

test('moving a modified tab to the center of another group preserves edits', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'dirty.txt', mimeType: 'text/plain', buffer: Buffer.from('original') });
  await expect(page.getByRole('tab', { name: 'dirty.txt' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' changed');
  await expect(page.getByRole('tab', { name: /dirty.txt.*•/ })).toBeVisible();
  await page.getByRole('button', { name: 'Split right' }).click();
  const first: Locator = page.getByRole('region', { name: 'Editor group 1' });
  const second: Locator = page.getByRole('region', { name: 'Editor group 2' });
  await first.getByRole('tab', { name: /dirty.txt/ }).locator('..').dragTo(second.locator('.editor'));
  await expect(page.getByRole('region', { name: /Editor group/ })).toHaveCount(1);
  await expect(first).toHaveCount(0);
  await expect(second.getByRole('tab', { name: /dirty.txt.*•/ })).toBeVisible();
  await expect(second.locator('.view-lines')).toContainText('original changed');
  page.once('dialog', (dialog): void => { void dialog.dismiss(); });
  await second.getByRole('button', { name: 'Close dirty.txt' }).click();
  await expect(second.getByRole('tab', { name: /dirty.txt/ })).toBeVisible();
});
