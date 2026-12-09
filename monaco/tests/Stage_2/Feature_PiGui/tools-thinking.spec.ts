// Tool blocks and thinking output are bounded and controllable.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { sendAndWait, transcript } from './transcript-helpers';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(() => { process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); });
test.afterEach(async ({ page }: { page: Page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, await mkdtemp(path.join(os.tmpdir(), 'pi-stage3-'))); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
test('renders bounded tool blocks and error status', async ({ page }) => { await start(page); await sendAndWait(page, 'TOOLS: test'); const out = await transcript(page); expect(out).toContain('bash'); expect(out).toContain('fake'); expect(out).toContain('done'); expect(out).toContain('error'); expect(out).toContain('result ' + 'R'.repeat(100)); expect(out).not.toContain('R'.repeat(2500)); });
test('thinking defaults off and is bounded when enabled during a run', async ({ page }) => { await start(page); await sendAndWait(page, 'THINK: hidden'); expect(await transcript(page)).not.toContain('Thinking:'); await page.getByLabel('Show thinking').check(); await sendAndWait(page, 'THINK: visible'); const out = await transcript(page); expect(out).toContain('Thinking:'); expect(out).toContain('Echo: THINK: visible'); expect(out).not.toContain('T'.repeat(1100)); });
