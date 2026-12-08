/** The Monaco command palette exposes application actions in every editor group. */
import { test, expect, downloadFrom, type Page } from '../../fixtures';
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

async function command(page: Page, query: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Search commands' }).click();
  const input = page.locator('.quick-input-widget:visible input');
  await expect(input).toBeVisible();
  await input.fill(`>${query}`);
  await expect(page.locator('.quick-input-widget:visible .quick-input-list')).toContainText(query);
  await input.press('Enter');
}

test('runs layout commands from an empty editor and the active split', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await command(page, 'View: Split Right');
  await expect(page.getByRole('region', { name: 'Editor group 2' })).toBeVisible();
  await command(page, 'View: Split Down');
  await expect(page.getByRole('region', { name: 'Editor group 3' })).toBeVisible();
  await command(page, 'View: Close Group');
  await expect(page.getByRole('region', { name: 'Editor group 3' })).toHaveCount(0);
  await command(page, 'View: Close Group');
  await command(page, 'View: Close Group');
  await expect(page.getByRole('region', { name: /Editor group/ })).toHaveCount(1);
});

test('opens files and exports state through the palette', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  const chooserPromise = page.waitForEvent('filechooser');
  await command(page, 'File: Open Files');
  const chooser = await chooserPromise;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles({ name: 'palette.txt', mimeType: 'text/plain', buffer: Buffer.from('palette content') });
  await expect(page.getByRole('tab', { name: 'palette.txt' })).toBeVisible();
  const exported = await downloadFrom(page, async (): Promise<void> => { await command(page, 'Diagnostics: Export State'); });
  expect(exported.name).toBe('editor-state.json');
  expect(exported.contents).toContain('palette.txt');
});

test('supports the Monaco F1 shortcut and preview action', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('.editor textarea').focus();
  await page.keyboard.press('F1');
  await expect(page.locator('.quick-input-widget:visible input')).toBeVisible();
  await page.keyboard.press('Escape');
  const chooserPromise = page.waitForEvent('filechooser');
  await command(page, 'File: Open Preview');
  const chooser = await chooserPromise;
  expect(chooser.isMultiple()).toBe(false);
  await chooser.setFiles({ name: 'preview.txt', mimeType: 'text/plain', buffer: Buffer.from('preview content') });
  await expect(page.getByRole('tab', { name: 'preview.txt' })).toBeVisible();
});

test('does not offer a file download command', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('sample') });
  await expect(page.getByRole('tab', { name: 'sample.txt' })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search commands' }).click();
  const input = page.locator('.quick-input-widget:visible input');
  await input.fill('>File: Download File');
  const list = page.locator('.quick-input-widget:visible .quick-input-list');
  await expect(list).toContainText('File: Open Files');
  await expect(list).not.toContainText('File: Download File');
});
