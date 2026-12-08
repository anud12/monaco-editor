/**
 * The editor and gutter background follow the application background variable,
 * including changes made after a file is already open and across split groups.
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

test('changing the background updates open editors and the gutter', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('content') });
  await expect(page.getByRole('tab', { name: 'one.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.locator('#file-input').setInputFiles({ name: 'two.txt', mimeType: 'text/plain', buffer: Buffer.from('other') });
  await expect(page.getByRole('tab', { name: 'two.txt' })).toBeVisible();
  await page.evaluate((): void => { document.documentElement.style.setProperty('--background', '#304050'); });
  await expect(page.locator('.monaco-editor .monaco-editor-background')).toHaveCount(2);
  for (const index of [0, 1]) {
    await expect(page.locator('.monaco-editor .monaco-editor-background').nth(index)).toHaveCSS('background-color', 'rgb(48, 64, 80)');
    await expect(page.locator('.monaco-editor .margin').nth(index)).toHaveCSS('background-color', 'rgb(48, 64, 80)');
  }
});
