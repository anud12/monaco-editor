// Discovered commands populate a palette even when discovery finishes after it opens.
import { test, expect, setFolderPick } from '../../fixtures';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(async () => { const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-sessions-')); process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); process.env.PI_SESSION_DIR = dir; process.env.PI_FAKE_SESSION_DIR = dir; process.env.PI_FAKE_COMMAND_DELAY = '1500'; });
test.afterEach(async ({ page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: import('../../fixtures').Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, os.tmpdir()); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
test('late discovery renders, filters and executes commands', async ({ page }) => {
  await start(page); await page.getByRole('button', { name: 'Commands…' }).click();
  const list = page.locator('.pi-command-list');
  await expect(list.locator('button')).toHaveCount(4);
  await expect(list).toContainText('/review — Review changes [extension]');
  await expect(list).toContainText('/inspect — Inspect code [extension]');
  await expect(list).toContainText('/skill:deploy — Deploy skill [skill]');
  await expect(list).toContainText('/plan — Plan template [template]');
  for (const command of ['/settings', '/help', '/hotkeys']) await expect(list).not.toContainText(command);
  await page.getByLabel('Filter commands').fill('deploy'); await expect(list.locator('button')).toHaveCount(1); await expect(list).toContainText('/skill:deploy');
  await page.getByLabel('Filter commands').fill('review'); await page.getByRole('button', { name: /\/review —/ }).click(); await expect(page.locator('.pi-output')).toContainText('Echo: /review');
  for (const command of ['/settings', '/help', '/hotkeys']) {
    await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(command); await page.locator('.pi-send').click();
    await expect(page.locator('.pi-output')).toContainText('built-in TUI commands are unavailable');
    await expect(page.locator('.pi-output')).not.toContainText(`Echo: ${command}`);
  }
  await expect(page.locator('.pi-output')).toContainText(/unavailable\s+in\s+pi-gui\.[\s\S]*unavailable\s+in\s+pi-gui\.[\s\S]*unavailable\s+in\s+pi-gui\./);
});
