// Tool blocks and thinking output are bounded and controllable.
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
test('renders bounded tool blocks and error status', async ({ page }) => { await start(page); await send(page, 'TOOLS: test'); const out = page.locator('.pi-output'); await expect(out).toContainText('bash'); await expect(out).toContainText('fake'); await expect(out).toContainText('done'); await expect(out).toContainText('error'); await expect(out).toContainText('result ' + 'R'.repeat(100)); await expect(out).not.toContainText('R'.repeat(2500)); });
test('thinking defaults off and is bounded when enabled during a run', async ({ page }) => { await start(page); await send(page, 'THINK: hidden'); const out = page.locator('.pi-output'); await expect(out).toContainText('Echo: THINK: hidden'); await expect(out).not.toContainText('Thinking:'); await page.getByLabel('Show thinking').check(); await send(page, 'THINK: visible'); await expect(out).toContainText('Thinking:'); await expect(out).toContainText('Echo: THINK: visible'); await expect(out).not.toContainText('T'.repeat(1100)); });
