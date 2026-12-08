/**
 * Closing with unsaved edits offers a choice: keep editing or discard and
 * close. Clean editors may close without an unsaved-changes prompt. Browser
 * mode exercises reload as the equivalent unload operation.
 */
import { test, expect, attemptClose, type Page } from '../../fixtures';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

async function collect(page: Page): Promise<void> {
  if (page.isClosed()) return;
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
}

test.afterEach(async ({ page }: { page: Page }): Promise<void> => { await collect(page); });

test('a clean editor can be closed', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await expect(page.getByRole('searchbox', { name: 'Search commands' })).toBeVisible();
  await collect(page);
  await attemptClose(page, true);
  if (process.env.TEST_MODE === 'desktop') await expect.poll((): boolean => page.isClosed()).toBe(true);
  else await expect(page.getByRole('searchbox', { name: 'Search commands' })).toBeVisible();
});

test('can keep editing or discard changes when closing', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'dirty.txt', mimeType: 'text/plain', buffer: Buffer.from('original') });
  await expect(page.getByRole('tab', { name: 'dirty.txt' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.type('x');
  await expect(page.getByRole('tab', { name: /dirty.txt.*•/ })).toBeVisible();
  await attemptClose(page, false);
  await expect(page.getByRole('tab', { name: /dirty.txt.*•/ })).toBeVisible();
  await collect(page);
  await attemptClose(page, true);
  if (process.env.TEST_MODE === 'desktop') {
    await expect.poll((): boolean => page.isClosed()).toBe(true);
  } else {
    await expect(page.getByRole('tab', { name: /dirty.txt/ })).toHaveCount(0);
  }
});
