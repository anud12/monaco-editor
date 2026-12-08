// Closing a Pi tab or its window cleans up its subprocess, including a running prompt.
import { test, expect, type Page } from '../../fixtures';
import { _electron as electron, type ElectronApplication } from '@playwright/test';
import electronPath from 'electron';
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
async function launch(): Promise<ElectronApplication> {
  const env = { ...process.env, DESKTOP_TEST: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({ executablePath: electronPath, args: [path.resolve('desktop-dist/main.cjs')], env });
}
async function start(application: ElectronApplication): Promise<Page> {
  const page = await application.firstWindow();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await application.evaluate((_electron, directory: string): void => { (globalThis as typeof globalThis & { testFolderPick?: string }).testFolderPick = directory; }, dir);
  await page.locator('#new-pi').click(); await page.locator('.pi-folder').click();
  await expect(page.locator('.pi-status')).toContainText('ready'); return page;
}
test('removes the session when its tab closes', async () => {
  const application = await launch();
  try {
    const page = await start(application);
    const count = async (): Promise<number | undefined> => application.evaluate((): number | undefined => (globalThis as typeof globalThis & { piSessionCount?: number }).piSessionCount);
    await expect.poll(count, { timeout: 10000 }).toBe(1);
    await page.getByRole('button', { name: 'Close pi-gui', exact: true }).click();
    await expect.poll(count, { timeout: 10000 }).toBe(0);
  } finally { await application.close(); }
});
test('window destruction during a hanging run permits application shutdown', async () => {
  const application = await launch();
  try {
    const page = await start(application);
    await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('HANG: wait');
    await page.locator('.pi-send').click(); await expect(page.locator('.pi-status')).toContainText('working');
    await application.evaluate(({ BrowserWindow }): void => { BrowserWindow.getAllWindows()[0]?.destroy(); });
    await application.close();
  } finally { await application.close().catch((): void => {}); }
});
