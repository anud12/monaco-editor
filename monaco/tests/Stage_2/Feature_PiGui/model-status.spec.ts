// Model and thinking selectors and session statistics reflect Pi state and settled runs.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(() => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
test('populates settings and refreshes nullable context after compaction', async ({ page }) => {
  await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-model-'))); await page.locator('.pi-folder').click();
  const model = page.getByLabel('Model', { exact: true }); const thinking = page.getByLabel('Thinking level');
  await expect(model.locator('option')).toHaveCount(2); await expect(thinking.locator('option')).toHaveCount(4); await expect(page.locator('.pi-stats')).toContainText('tokens: 0');
  await model.selectOption({ label: 'fake/beta' }); await expect(model).toHaveValue(JSON.stringify(['fake', 'beta'])); await expect(model).toBeEnabled();
  await thinking.selectOption('high'); await expect(thinking).toHaveValue('high');
  await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('COMPACT: test'); await page.locator('.pi-send').click();
  await expect(page.locator('.pi-output')).toContainText('Compaction finished'); await expect(page.locator('.pi-stats')).toContainText('tokens: 15'); await expect(page.locator('.pi-stats')).toContainText('context: –');
});
