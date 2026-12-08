// An existing but unlaunchable command reports its attempted file, arguments and working directory.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const command: string = path.join(os.tmpdir(), `pi-broken-${randomUUID()}.cmd`);
test.skip(process.env.TEST_MODE !== 'desktop' || process.platform !== 'win32', 'Requires Windows desktop batch spawn semantics.');
test.beforeAll(async (): Promise<void> => { await writeFile(command, '@echo off\r\n'); process.env.PI_COMMAND = command; });
test.afterAll(async (): Promise<void> => { delete process.env.PI_COMMAND; await rm(command, { force: true }); });
test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); }
});
test('reports the attempted command and cwd for a synchronous spawn failure', async ({ page }) => {
  const dir: string = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  try {
    await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, dir);
    await page.locator('.pi-view:visible .pi-folder').click();
    const output = page.locator('.pi-view:visible .pi-output');
    await expect(output).toContainText('Failed to start Pi');
    await expect(output).toContainText(command.replace(/\\/g, '\\\\'));
    await expect(output).toContainText('--mode');
    await expect(output).toContainText(dir.replace(/\\/g, '\\\\'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
