// Export writes Markdown and surfaces filesystem errors.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(() => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-stage3-'))); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
async function send(page: Page, text: string): Promise<void> { await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(text); await page.locator('.pi-send').click(); }
let exportFile: string;
test.beforeAll(async () => { const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-export-')); exportFile = path.join(dir, 'session.md'); process.env.PI_FAKE_EXPORT_FILE = exportFile; });
test.afterAll(() => { delete process.env.PI_FAKE_EXPORT_FILE; });
test('exports conversation Markdown', async ({ page }) => { await start(page); await send(page, 'export question'); await expect(page.locator('.pi-output')).toContainText('Echo: export question'); await page.getByRole('button', { name: 'Export', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('Exported:'); const md = await readFile(exportFile, 'utf8'); expect(md).toContain('# fake-session'); expect(md).toContain('## You'); expect(md).toContain('export question'); expect(md).toContain('## Pi'); expect(md).toContain('Echo: export question'); });
test('reports write errors and remains responsive', async ({ page }) => { await rm(path.dirname(exportFile), { recursive: true, force: true }); await start(page); await page.getByRole('button', { name: 'Export', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('Cannot export session:'); await send(page, 'after error'); await expect(page.locator('.pi-output')).toContainText('Echo: after error'); });
