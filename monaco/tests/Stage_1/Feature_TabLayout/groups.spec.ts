/**
 * Editor groups provide side-by-side or stacked editors. Tabs can be moved
 * between groups without losing their contents, and closing a group preserves
 * its files by moving them into another group. Closing the last tab removes
 * its group unless it is the final group, and unsaved changes remain protected.
 */
import { runCommand, test, expect, type Page } from '../../fixtures';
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
  await runCommand(page, 'View: Split Right');
  const first = page.getByRole('region', { name: 'Editor group 1' });
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await expect(second).toBeVisible();
  await first.getByRole('tab', { name: 'file.txt' }).locator('..').dragTo(second.getByRole('tablist'));
  await expect(second.getByRole('tab', { name: 'file.txt' })).toBeVisible();
  await expect(second.locator('.view-lines')).toContainText('hello');
  await runCommand(page, 'View: Close Group');
  await expect(second).toHaveCount(0);
  await expect(first.getByRole('tab', { name: 'file.txt' })).toBeVisible();
  await runCommand(page, 'View: Split Down');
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
  await runCommand(page, 'View: Split Right');
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await first.getByRole('tab', { name: 'one.txt' }).locator('..').dragTo(second.getByRole('tablist'));
  await expect(first).toBeVisible();
  await second.getByRole('tab', { name: 'one.txt' }).locator('..').dragTo(first.getByRole('tablist'));
  await expect(second).toHaveCount(0);
  await expect(first.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  await expect(first.getByRole('tab', { name: 'two.txt' })).toBeVisible();
  await expect(first.locator('.view-lines')).toContainText('one');
});

test('closing the last tab removes its group and focuses the remaining editor', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles([
    { name: 'keep.txt', mimeType: 'text/plain', buffer: Buffer.from('keep') },
    { name: 'close.txt', mimeType: 'text/plain', buffer: Buffer.from('close') },
  ]);
  const first = page.getByRole('region', { name: 'Editor group 1' });
  await expect(first.getByRole('tab', { name: 'close.txt' })).toBeVisible();
  await runCommand(page, 'View: Split Right');
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await first.getByRole('tab', { name: 'close.txt' }).locator('..').dragTo(second.getByRole('tablist'));
  await second.getByRole('button', { name: 'Close close.txt' }).click();
  await expect(second).toHaveCount(0);
  await expect(first).toHaveClass(/focused/);
  await expect(first.getByRole('tab', { name: 'keep.txt' })).toBeVisible();
  await expect(page.getByRole('separator')).toHaveCount(0);
  await runCommand(page, 'View: Split Down');
  await expect(page.getByRole('region', { name: 'Editor group 3' })).toBeVisible();
});

test('keeps a modified last tab and its group when discarding is cancelled', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await runCommand(page, 'View: Split Right');
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await page.locator('#file-input').setInputFiles({ name: 'dirty.txt', mimeType: 'text/plain', buffer: Buffer.from('original') });
  await expect(second.getByRole('tab', { name: 'dirty.txt' })).toBeVisible();
  await second.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.type('x');
  page.once('dialog', (dialog): void => { void dialog.dismiss(); });
  await second.getByRole('button', { name: 'Close dirty.txt' }).click();
  await expect(second.getByRole('tab', { name: /dirty.txt.*•/ })).toBeVisible();
  page.once('dialog', (dialog): void => { void dialog.accept(); });
  await second.getByRole('button', { name: 'Close dirty.txt' }).click();
  await expect(second).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Editor group 1' })).toHaveClass(/focused/);
});

test('keeps the final empty group usable after its last tab is closed', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'last.txt', mimeType: 'text/plain', buffer: Buffer.from('last') });
  await expect(page.getByRole('tab', { name: 'last.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Close last.txt' }).click();
  await expect(page.getByRole('region', { name: 'Editor group 1' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Open a file to begin.');
  await runCommand(page, 'View: Split Right');
  await expect(page.getByRole('region', { name: 'Editor group 2' })).toBeVisible();
});

test('collapses a nested split and focuses its surviving sibling', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await runCommand(page, 'View: Split Right');
  await page.locator('#file-input').setInputFiles({ name: 'nested.txt', mimeType: 'text/plain', buffer: Buffer.from('nested') });
  const second = page.getByRole('region', { name: 'Editor group 2' });
  await expect(second.getByRole('tab', { name: 'nested.txt' })).toBeVisible();
  await runCommand(page, 'View: Split Down');
  const third = page.getByRole('region', { name: 'Editor group 3' });
  await expect(third).toBeVisible();
  await second.getByRole('button', { name: 'Close nested.txt' }).click();
  await expect(second).toHaveCount(0);
  await expect(third).toHaveClass(/focused/);
  await expect(page.getByRole('region', { name: 'Editor group 1' })).toBeVisible();
  await expect(page.getByRole('separator')).toHaveCount(1);
});
