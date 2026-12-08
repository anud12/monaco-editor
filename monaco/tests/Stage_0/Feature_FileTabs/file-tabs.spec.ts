/**
 * File tabs let users open multiple local files, switch between their independent
 * editor contents, download edits, and close tabs. Closing a modified file asks
 * for confirmation because downloading does not overwrite the original file.
 */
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

async function openFiles(page: Page): Promise<void> {
  await page.locator('#file-input').setInputFiles([
    { name: 'first.js', mimeType: 'text/javascript', buffer: Buffer.from('const first = 1;') },
    { name: 'second.json', mimeType: 'application/json', buffer: Buffer.from('{"value": 2}') },
  ]);
}

test('opens files in independent tabs and switches between them', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Download file' })).toBeDisabled();
  await openFiles(page);
  await expect(page.getByRole('tab', { name: 'second.json' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'first.js' }).click();
  await expect(page.getByRole('tab', { name: 'first.js' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.view-lines')).toContainText('const first');
  await page.getByRole('button', { name: 'Close first.js' }).click();
  await expect(page.getByRole('tab', { name: 'second.json' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close second.json' }).click();
  await expect(page.getByText('Open a file to begin.')).toBeVisible();
});

test('edits, downloads and protects unsaved changes', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await openFiles(page);
  await page.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' ');
  await expect(page.getByRole('tab', { name: /second.json.*•/ })).toBeVisible();
  const download = await downloadFrom(page, async (): Promise<void> => { await page.getByRole('button', { name: 'Download file' }).click(); });
  expect(download.name).toBe('second.json');
  expect(download.contents).toContain('value');
  await expect(page.getByRole('status')).toContainText('original file is unchanged');
  page.once('dialog', (dialog): void => { void dialog.dismiss(); });
  await page.getByRole('button', { name: 'Close second.json' }).click();
  await expect(page.getByRole('tab', { name: /second.json/ })).toBeVisible();
  page.once('dialog', (dialog): void => { void dialog.accept(); });
  await page.getByRole('button', { name: 'Close second.json' }).click();
  await expect(page.getByRole('tab', { name: /second.json/ })).toHaveCount(0);
});
