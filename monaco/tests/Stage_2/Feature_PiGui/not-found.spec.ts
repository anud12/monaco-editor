// Missing Pi executables produce a visible launch error and cannot accept prompts.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll((): void => { process.env.PI_COMMAND = path.join(os.tmpdir(), 'definitely-missing-pi.exe'); });
test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});
test('reports a missing executable', async ({ page }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, dir);
  await page.locator('.pi-view:visible .pi-folder').click();
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('could not start Pi');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('not found');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('definitely-missing-pi.exe');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText('args:');
  await expect(page.locator('.pi-view:visible .pi-output')).toContainText(dir.replace(/\\/g, '\\\\'));
  await expect(page.locator('.pi-view:visible .pi-send')).toBeDisabled();
});
