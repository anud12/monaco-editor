/**
 * A group has at most one preview tab. Opening a new preview replaces the old
 * one, while pinning or editing a preview preserves it as a regular tab.
 */
import { test, expect, type Page, type FileChooser } from '../../fixtures';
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

async function preview(page: Page, name: string): Promise<void> {
  const chooserPromise: Promise<FileChooser> = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open preview' }).click();
  const chooser: FileChooser = await chooserPromise;
  await chooser.setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(name) });
  await expect(page.getByRole('tab', { name })).toBeVisible();
}

test('replaces previews but preserves pinned and edited tabs', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await preview(page, 'one.txt');
  await preview(page, 'two.txt');
  await expect(page.getByRole('tab', { name: 'one.txt' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Pin two.txt' }).click();
  await preview(page, 'three.txt');
  await expect(page.getByRole('tab', { name: 'two.txt' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.type('x');
  await expect(page.getByRole('tab', { name: /three.txt.*•/ })).toBeVisible();
  await preview(page, 'four.txt');
  await expect(page.getByRole('tab', { name: /three.txt/ })).toBeVisible();
});
