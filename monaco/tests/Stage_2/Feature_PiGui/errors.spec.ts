// Pi errors and extension UI requests are surfaced without making the application unusable.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll((): void => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});
async function start(page: Page): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.locator('#new-pi').click(); await setFolderPick(page, dir);
  await page.locator('.pi-view:visible .pi-folder').click();
  await expect(page.locator('.pi-view:visible .pi-status')).toContainText('ready');
}
async function send(page: Page, text: string): Promise<void> {
  await page.locator('.pi-view:visible .pi-prompt .view-lines').click();
  await page.keyboard.type(text); await page.locator('.pi-view:visible .pi-send').click();
}
test('retains a rejected prompt and permits retry', async ({ page }) => {
  await page.goto('/'); await start(page); await send(page, 'REJECT: test');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('The model provider rejected the request.');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('You: REJECT: test');
  await send(page, 'retry');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('Pi: Echo: retry');
});
test('reports a crash and allows a fresh session', async ({ page }) => {
  await page.goto('/'); await start(page); await send(page, 'CRASH: test');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('exited unexpectedly (code 3)');
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Show thinking')).toBeDisabled();
  await expect(page.locator('.pi-view:visible').getByRole('button', { name: 'New', exact: true })).toBeDisabled();
  await start(page); await send(page, 'fresh');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('Pi: Echo: fresh');
});
test('allows cancelling interactive requests', async ({ page }) => {
  await page.goto('/'); await start(page); await send(page, 'UI: test');
  await expect(page.getByLabel('Extension dialog')).toContainText('Allow dangerous command?');
  await page.getByLabel('Extension dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('Cancelled dialog.');
});
