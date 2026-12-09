// Interactive extension dialogs support answers, cancellation, queueing and tab cleanup.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(() => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-stage3-'))); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
async function send(page: Page, text: string): Promise<void> { await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(text); await page.locator('.pi-send').click(); }
test('selects and cancels while the editor remains usable', async ({ page }) => {
  await start(page); await send(page, 'UI: first'); const dialog = page.getByLabel('Extension dialog');
  await expect(dialog).toContainText('Allow dangerous command?'); await expect(dialog.getByRole('button', { name: 'Deny' })).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('editable'); await expect(page.locator('.pi-prompt')).toContainText('editable');
  await dialog.getByRole('button', { name: 'Allow' }).click(); await expect(page.locator('.pi-output')).toContainText('Answered: Allow');
  await send(page, 'UI: second'); await dialog.getByRole('button', { name: 'Cancel' }).click(); await expect(page.locator('.pi-output')).toContainText('Cancelled dialog.');
});
test('queues two independently answered dialogs', async ({ page }) => {
  await start(page); await send(page, 'UI:BLOCK'); const dialog = page.getByLabel('Extension dialog');
  await expect(dialog.getByRole('button', { name: 'Allow' })).toHaveCount(1); await dialog.getByRole('button', { name: 'Allow' }).click();
  await expect(dialog).toBeVisible(); await expect(page.locator('.pi-output')).not.toContainText('Pi: Answered:');
  await dialog.getByRole('button', { name: 'Deny' }).click(); await expect(page.locator('.pi-output')).toContainText('Answered: Allow; Answered: Deny');
});
test('closing an open dialog leaves other sessions responsive', async ({ page }) => {
  await start(page); await send(page, 'UI: close'); await expect(page.getByLabel('Extension dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Close pi-gui', exact: true }).click(); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-stage3-'))); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); await send(page, 'still alive'); await expect(page.locator('.pi-output')).toContainText('Echo: still alive');
});
