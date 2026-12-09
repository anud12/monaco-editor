// The desktop pi prompt can be resized without disrupting typing or streamed replies.
import { test, expect, setFolderPick, type Page, type Locator } from '../../fixtures';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

test.beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-resize-'));
  process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs');
  process.env.PI_SESSION_DIR = dir;
  process.env.PI_FAKE_SESSION_DIR = dir;
});
test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); }
});
async function open(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); }
async function drag(page: Page, handle: Locator, delta: number): Promise<void> {
  const box = await handle.boundingBox();
  if (!box) throw new Error('Handle is not visible');
  const x = box.x + box.width / 2; const y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x, y + delta, { steps: 5 }); await page.mouse.up();
}

test('handle is desktop-only and labelled', async ({ page }) => {
  await page.goto('/');
  if (process.env.TEST_MODE !== 'desktop') { await expect(page.locator('.pi-prompt-resize')).toHaveCount(0); return; }
  await page.locator('#new-pi').click();
  await expect(page.locator('.pi-view').getByRole('separator', { name: 'Resize prompt height' })).toBeVisible();
});

test('dragging and keyboard resize clamp and preserve the working prompt', async ({ page }) => {
  test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
  await open(page);
  await setFolderPick(page, os.tmpdir()); await page.locator('.pi-folder').click();
  await expect(page.locator('.pi-status')).toContainText('ready');
  const handle = page.getByRole('separator', { name: 'Resize prompt height' });
  const prompt = page.locator('.pi-prompt'); const output = page.locator('.pi-output');
  const before = await prompt.boundingBox(); const outputBefore = await output.boundingBox();
  if (!before || !outputBefore) throw new Error('Pi layout is not visible');
  await drag(page, handle, -80);
  const after = await prompt.boundingBox(); const outputAfter = await output.boundingBox();
  if (!after || !outputAfter) throw new Error('Pi layout is not visible');
  expect(after.height).toBeGreaterThan(before.height + 50);
  expect(outputAfter.height).toBeLessThan(outputBefore.height - 50);
  await handle.focus(); await page.keyboard.press('ArrowDown');
  expect((await prompt.boundingBox())!.height).toBeLessThan(after.height - 20);
  await page.keyboard.press('Enter'); await expect(handle).not.toBeFocused();
  await drag(page, handle, 2000);
  expect((await prompt.boundingBox())!.height).toBeCloseTo(60, 0);
  await drag(page, handle, -2000);
  const view = await page.locator('.pi-view').boundingBox(); const max = await prompt.boundingBox();
  if (!view || !max) throw new Error('Pi layout is not visible');
  expect(max.height).toBeLessThanOrEqual(view.height * 0.75 + 8);
  expect(max.height).toBeGreaterThan(view.height * 0.75 - 8);
  await prompt.locator('.view-lines').click(); await page.keyboard.type('resize hello');
  await expect(prompt.locator('.view-lines')).toContainText('resize hello');
  await page.locator('.pi-send').click();
  await expect(page.locator('.pi-block-reply')).toContainText('Pi: Echo: resize hello', { timeout: 15000 });
});
