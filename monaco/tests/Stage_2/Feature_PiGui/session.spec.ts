// Pi sessions send prompts, isolate tabs, and handle directory changes and cancellation.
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
async function folder(page: Page, dir: string | null): Promise<void> {
  await setFolderPick(page, dir);
  await page.locator('.pi-view:visible .pi-folder').click();
  if (dir) await expect(page.locator('.pi-view:visible .pi-status')).toContainText('ready');
}
async function prompt(page: Page, text: string): Promise<void> {
  await page.locator('.pi-view:visible .pi-prompt .view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}
async function send(page: Page, text: string): Promise<void> {
  await prompt(page, text);
  await page.locator('.pi-view:visible .pi-send').click();
}
const output = (page: Page) => page.locator('.pi-view:visible .pi-output');

test('sends and settles, and ignores empty prompts', async ({ page }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await folder(page, dir);
  await prompt(page, '   '); await expect(page.locator('.pi-view:visible .pi-send')).toBeDisabled();
  await expect(output(page)).not.toContainText('You:');
  await send(page, 'SLOW: hello');
  await expect(page.locator('.pi-view:visible .pi-send')).toBeDisabled();
  await expect(output(page)).toContainText('You: SLOW: hello');
  await expect(output(page)).toContainText(`Pi: Echo: SLOW: hello cwd: ${dir}`);
  await prompt(page, 'hello'); await expect(page.locator('.pi-view:visible .pi-send')).toBeEnabled();
  await page.locator('.pi-view:visible .pi-send').click();
  await expect(output(page)).toContainText('You: hello');
  await expect(output(page)).toContainText(`Pi: Echo: hello cwd: ${dir}`);
  await prompt(page, 'next'); await expect(page.locator('.pi-view:visible .pi-send')).toBeEnabled();
});
test('shows streamed text while working and replaces it with the final message', async ({ page }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await folder(page, dir);
  await send(page, 'SLOW: live');
  await expect.poll(async () => ({ text: (await output(page).innerText()).replace(/\u00a0/g, ' '), disabled: await page.locator('.pi-view:visible .pi-send').isDisabled() })).toMatchObject({ text: expect.stringContaining('Pi: Partial response'), disabled: true });
  await expect(output(page)).not.toContainText('private thinking');
  await expect(output(page)).toContainText(`Pi: Echo: SLOW: live cwd: ${dir}`);
  await expect(output(page)).not.toContainText('Partial response');
});
test('blocks concurrent sends and permits a fresh session', async ({ page }) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await folder(page, dir);
  await send(page, 'HANG: wait'); await prompt(page, 'second');
  await expect(page.locator('.pi-view:visible .pi-send')).toBeDisabled();
  await expect(page.locator('.pi-view:visible .pi-prompt')).toContainText('second');
  await page.getByRole('button', { name: 'Close pi-gui', exact: true }).click();
  await page.locator('#new-pi').click(); await folder(page, dir); await send(page, 'fresh');
  await expect(output(page)).toContainText(`Pi: Echo: fresh cwd: ${dir}`);
});
test('keeps independent tabs alive when one closes', async ({ page }) => {
  test.setTimeout(60000);
  const a = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-')); const b = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await folder(page, a); await send(page, 'first');
  await expect(output(page)).toContainText(`Pi: Echo: first cwd: ${a}`);
  await page.locator('#new-pi').click(); await folder(page, b); await send(page, 'second');
  await expect(output(page)).toContainText(`Pi: Echo: second cwd: ${b}`);
  await page.getByRole('tab', { name: 'pi-gui', exact: true }).click();
  await expect(output(page)).toContainText(`Pi: Echo: first cwd: ${a}`);
  await page.getByRole('button', { name: 'Close pi-gui', exact: true }).click();
  await expect(output(page)).toContainText(`Pi: Echo: second cwd: ${b}`);
  await send(page, 'again'); await expect(output(page)).toContainText(`Pi: Echo: again cwd: ${b}`);
});
test('changes folders and preserves a session on cancelled picker', async ({ page }) => {
  const a = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-')); const b = await mkdtemp(path.join(os.tmpdir(), 'pi-gui-'));
  await page.goto('/'); await page.locator('#new-pi').click(); await folder(page, a); await send(page, 'old');
  await expect(output(page)).toContainText(`Pi: Echo: old cwd: ${a}`);
  await folder(page, b); await expect(output(page)).toContainText(`New pi-gui session for ${b}`);
  await expect(output(page)).not.toContainText('You: old');
  await send(page, 'new'); await expect(output(page)).toContainText(`Pi: Echo: new cwd: ${b}`);
  await folder(page, null); await expect(page.locator('.pi-view:visible .pi-status')).toContainText('cancelled');
  await expect(page.locator('.pi-view:visible .pi-directory')).toContainText(b);
  await send(page, 'after cancel'); await expect(output(page)).toContainText(`Pi: Echo: after cancel cwd: ${b}`);
});
