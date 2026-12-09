// Session controls resume persisted fixtures and rebuild their transcript.
import { test, expect, setFolderPick } from '../../fixtures';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { PiBridge } from '../../../src/pi-protocol';
import os from 'node:os';
import path from 'node:path';
test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(async () => { const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-sessions-')); process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); process.env.PI_SESSION_DIR = dir; process.env.PI_FAKE_SESSION_DIR = dir; process.env.PI_FAKE_COMMAND_DELAY = '1500'; });
test.afterEach(async ({ page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: import('../../fixtures').Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, os.tmpdir()); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }
async function send(page: import('../../fixtures').Page, text: string): Promise<void> { await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.type(text); await page.locator('.pi-send').click(); await expect(page.locator('.pi-output')).toContainText(`Echo: ${text}`); await expect(page.locator('.pi-status')).toContainText('ready'); }
async function resume(page: import('../../fixtures').Page): Promise<void> { await page.getByRole('button', { name: 'Resume…' }).click(); await page.getByRole('button', { name: /Named fixture/ }).click(); }
test('resume, fork, clone, name and new', async ({ page }) => { await start(page); await page.getByRole('button', { name: 'Resume\u2026' }).click(); await page.getByRole('button', { name: /Named fixture/ }).click(); await expect(page.locator('.pi-output')).toContainText('Fixture answer'); await page.getByRole('button', { name: 'Fork from\u2026' }).click(); await page.getByRole('button', { name: 'Fixture second question' }).click(); await expect(page.locator('.pi-output')).toContainText('forked session'); await page.getByRole('button', { name: 'Clone', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('cloned session'); await page.getByRole('button', { name: 'Name\u2026' }).click(); await page.getByLabel('Session name').fill('My session'); await page.getByRole('button', { name: 'Save name' }).click(); await expect(page.locator('.pi-session-name')).toHaveText('My session'); page.once('dialog', dialog => dialog.accept()); await page.locator('.pi-view').getByRole('button', { name: 'New', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('new session'); });

test('rejects external session paths before forwarding to Pi', async ({ page }) => {
  const outside = path.join(await mkdtemp(path.join(os.tmpdir(), 'pi-outside-')), 'external.jsonl'); await writeFile(outside, '{}\n');
  await page.goto('/');
  const result = await page.evaluate(async ({ dir, outsidePath }) => {
    const bridge = (window as Window & { piGui: PiBridge }).piGui;
    const launched = await bridge.launch(dir); if (!launched.ok) throw new Error(launched.error);
    const before = await bridge.getState(launched.id); const rejected = await bridge.switchSession(launched.id, outsidePath); const after = await bridge.getState(launched.id); await bridge.close(launched.id);
    return { before, rejected, after };
  }, { dir: os.tmpdir(), outsidePath: outside });
  expect(result.rejected).toEqual({ ok: false, error: expect.stringContaining('outside the session directory') }); expect(result.after).toEqual(result.before);
});

test('cancelling New preserves the session and slow-run history', async ({ page }) => {
  await start(page); await send(page, 'SLOW: history');
  page.once('dialog', dialog => dialog.dismiss()); await page.locator('.pi-view').getByRole('button', { name: 'New', exact: true }).click();
  await expect(page.locator('.pi-output')).toContainText('Echo: SLOW: history'); await expect(page.locator('.pi-output')).not.toContainText('new session');
  await page.getByRole('button', { name: 'Clone', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('cloned session'); await expect(page.locator('.pi-output')).toContainText('You: SLOW: history'); await expect(page.locator('.pi-output')).toContainText('Echo: SLOW: history');
});

test.describe('history failure', () => {
  test.beforeAll(() => { process.env.PI_FAKE_FAIL_HISTORY = 'switch_session'; });
  test.afterAll(() => { delete process.env.PI_FAKE_FAIL_HISTORY; });
  test('preserves transcript on failed history and recovers on New', async ({ page }) => {
    await start(page); await send(page, 'old history'); await resume(page);
    await expect(page.locator('.pi-error')).toContainText('History unavailable'); await expect(page.locator('.pi-output')).toContainText('Echo: old history'); await expect(page.locator('.pi-output')).not.toContainText('Fixture answer');
    page.once('dialog', dialog => dialog.accept()); await page.locator('.pi-view').getByRole('button', { name: 'New', exact: true }).click(); await expect(page.locator('.pi-output')).toContainText('new session'); await expect(page.locator('.pi-output')).not.toContainText('old history');
  });
});

test.describe('switch cancellation', () => {
  test.beforeAll(() => { process.env.PI_FAKE_CANCEL_NEXT_SWITCH = '1'; });
  test.afterAll(() => { delete process.env.PI_FAKE_CANCEL_NEXT_SWITCH; });
  test('surfaces cancellation and preserves transcript; next switch succeeds', async ({ page }) => {
    await start(page); await send(page, 'keep me'); await resume(page);
    await expect(page.locator('.pi-output')).toContainText('Session change cancelled'); await expect(page.locator('.pi-output')).toContainText('Echo: keep me'); await expect(page.locator('.pi-output')).not.toContainText('Fixture answer');
    await resume(page); await expect(page.locator('.pi-output')).toContainText('Fixture answer');
  });
});
