// Run controls queue messages, report retries, and abort a hanging Pi run.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(() => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function setup(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-controls-'))); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
async function text(page: Page, value: string): Promise<void> { await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(value); }
test('steers, clears, and aborts while keeping the app responsive', async ({ page }) => {
  await setup(page); await text(page, 'HANG: wait'); await page.getByRole('button', { name: 'Send', exact: true }).click(); await text(page, 'change direction');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled(); await expect(page.getByRole('button', { name: 'Steer', exact: true })).toBeEnabled(); await expect(page.getByRole('button', { name: 'Follow-up', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Steer', exact: true }).click(); await expect(page.locator('.pi-queue')).toContainText('1 steer'); await expect(page.locator('.pi-output')).toContainText('Steered: change direction');
  await page.getByRole('button', { name: 'Clear queue' }).click(); await expect(page.locator('.pi-queue')).toContainText('0 steer');
  await page.getByRole('button', { name: 'Stop', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('run was aborted'); await text(page, 'next'); await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
});
test('reports retry and runs a queued follow-up', async ({ page }) => {
  await setup(page); await text(page, 'RETRY: test'); await page.locator('.pi-send').click(); await expect(page.locator('.pi-output')).toContainText('Retry succeeded');
  await text(page, 'SLOW: QUEUE'); await page.locator('.pi-send').click(); await text(page, 'after'); await page.getByRole('button', { name: 'Follow-up' }).click(); await expect(page.locator('.pi-queue')).toContainText('1 follow-up'); await expect(page.locator('.pi-output')).toContainText('Echo: after');
});
