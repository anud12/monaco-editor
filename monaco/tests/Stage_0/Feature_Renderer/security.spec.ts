/**
 * The editor renderer must not expose Node.js process APIs in either browser
 * or desktop mode, so application content cannot access the host directly.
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

test('does not expose Node.js process to the editor', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await expect(page.getByRole('searchbox', { name: 'Search commands' })).toBeVisible();
  expect(await page.evaluate((): string => typeof (globalThis as { process?: unknown }).process)).toBe('undefined');
});
