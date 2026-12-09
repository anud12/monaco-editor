// Pi transcripts group thinking, tools, replies and rebuilt history into separated blocks.
import { test, expect, setFolderPick, type Page } from '../../fixtures';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { blockCount, blockKinds, blockTexts, sendAndWait, transcript } from './transcript-helpers';

test.skip(process.env.TEST_MODE !== 'desktop', 'Pi sessions require desktop mode.');
test.beforeAll(async () => { const dir = await mkdtemp(path.join(os.tmpdir(), 'pi-block-sessions-')); process.env.PI_COMMAND = path.resolve('tests/pi-fake.cjs'); process.env.PI_SESSION_DIR = dir; process.env.PI_FAKE_SESSION_DIR = dir; });
test.afterEach(async ({ page }) => { const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__); if (coverage) { await mkdir('.nyc_output', { recursive: true }); await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage)); } });
async function start(page: Page): Promise<void> { await page.goto('/'); await page.locator('#new-pi').click(); await setFolderPick(page, os.tmpdir()); await page.locator('.pi-folder').click(); await expect(page.locator('.pi-status')).toContainText('ready'); }

test('orders separated thinking, tool and reply blocks and updates tools in place', async ({ page }) => {
  await start(page); await page.getByLabel('Show thinking').check();
  await sendAndWait(page, 'THINK: blocks'); await sendAndWait(page, 'TOOLS: blocks'); await sendAndWait(page, 'final blocks');
  const kinds = await blockKinds(page);
  expect(await blockCount(page)).toBe(kinds.length);
  expect(kinds.filter((kind) => kind === 'pi-block-tool')).toHaveLength(2);
  expect(kinds).toContain('pi-block-user'); expect(kinds).toContain('pi-block-reply');
  const promptFontSize = await page.locator('.pi-prompt .view-line').first().evaluate((line) => getComputedStyle(line).fontSize);
  const replyFontSize = await page.locator('.pi-block-reply .view-line').last().evaluate((line) => getComputedStyle(line).fontSize);
  const toolFontSize = await page.locator('.pi-block-tool .view-line').first().evaluate((line) => getComputedStyle(line).fontSize);
  expect(promptFontSize).toBe('14px');
  expect(replyFontSize).toBe(promptFontSize);
  expect(toolFontSize).toBe('12px');
  const out = await transcript(page);
  expect(out).toMatch(/\n\nThinking: private thinking/);
  expect(out).not.toContain('T'.repeat(1100));
  expect(out).toMatch(/\n\n▶ bash [^\n]*\ndone\nresult R+/);
  expect(out).toMatch(/\n\n▶ fake [^\n]*\nerror\nresult R+/);
  expect(out).not.toContain('R'.repeat(2500));
  expect(out).toMatch(/\n\nPi: Echo: final blocks/);
  expect(out.indexOf('Thinking:')).toBeLessThan(out.indexOf('▶ bash'));
  expect(out.indexOf('▶ bash')).toBeLessThan(out.indexOf('▶ fake'));
  expect(out.indexOf('▶ fake')).toBeLessThan(out.indexOf('Pi: Echo: final blocks'));
  expect(out.match(/▶ bash/g)).toHaveLength(1); expect(out.match(/▶ fake/g)).toHaveLength(1);
});

test('captures hidden thinking and rerenders it on toggle', async ({ page }) => {
  await start(page); await sendAndWait(page, 'THINK: hidden');
  expect(await transcript(page)).not.toContain('Thinking:');
  await page.getByLabel('Show thinking').check(); expect(await transcript(page)).toContain('Thinking: private thinking'); expect(await blockKinds(page)).toContain('pi-block-thinking');
  await page.getByLabel('Show thinking').uncheck(); expect(await transcript(page)).not.toContain('Thinking:'); expect(await blockKinds(page)).not.toContain('pi-block-thinking');
});

test('resume rebuilds history with user and reply lines', async ({ page }) => {
  await start(page); await sendAndWait(page, 'old stack'); await page.getByRole('button', { name: 'Resume…' }).click(); await page.getByRole('button', { name: /Named fixture/ }).click();
  await expect(page.locator('.pi-output')).toContainText('Fixture answer');
  const out = await transcript(page);
  expect(out).not.toContain('old stack');
  expect(out).toContain('You: Fixture first question\n\nPi: Fixture answer\n\nYou: Fixture second question');
  await sendAndWait(page, 'after resume');
  expect(await transcript(page)).toContain('You: Fixture second question\n\nYou: after resume\n\nPi: Echo: after resume');
});

test('streaming reply occupies its editor until authoritative replacement', async ({ page }) => {
  await start(page);
  await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('SLOW: live'); await page.locator('.pi-send').click();
  await expect.poll(async () => (await blockTexts(page)).some((text) => text.includes('Pi: Partial response'))).toBe(true);
  expect(await blockKinds(page)).toContain('pi-block-reply');
  await expect(page.locator('.pi-status')).toContainText('ready', { timeout: 15000 });
  expect(await transcript(page)).toContain('Pi: Echo: SLOW: live');
  expect(await transcript(page)).not.toContain('Partial response');
});

test('sticky transcript follows, pauses when scrolled up, and resumes at the bottom', async ({ page }) => {
  await start(page);
  await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('SCROLL: test'); await page.locator('.pi-send').click();
  const output = page.locator('.pi-output');
  const step = async (n: number): Promise<void> => { await expect.poll(async () => (await blockTexts(page)).some((text) => text.includes(`SCROLL STEP ${n}`))).toBe(true); };
  const bottom = async (): Promise<void> => { await page.waitForFunction(() => { const el = document.querySelector('.pi-output'); return el !== null && el.scrollHeight - el.scrollTop - el.clientHeight <= 8; }); };
  await step(1); await bottom(); await step(2); await bottom();
  await page.waitForTimeout(300);
  const paused = await output.evaluate((el) => { el.scrollTop = Math.max(0, el.scrollTop - 400); return el.scrollTop; });
  await expect.poll(async () => output.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeGreaterThan(200);
  await step(3);
  await expect.poll(async () => output.evaluate((el) => el.scrollTop)).toBeCloseTo(paused, 0);
  await output.evaluate((el) => { el.scrollTop = el.scrollHeight; }); await bottom();
  await step(4); await bottom(); await step(5); await bottom();
  await expect(page.locator('.pi-status')).toContainText('ready', { timeout: 15000 });
});

test('partial tool update changes only its own editor', async ({ page }) => {
  await start(page); await page.locator('.pi-prompt .view-lines').click(); await page.keyboard.type('PARTIAL: test'); await page.locator('.pi-send').click();
  await expect.poll(async () => (await blockKinds(page)).includes('pi-block-tool')).toBe(true);
  const before = await blockTexts(page); const index = (await blockKinds(page)).indexOf('pi-block-tool');
  await expect.poll(async () => (await blockTexts(page))[index]).toContain('updated progress');
  const after = await blockTexts(page); expect(after.filter((_, i) => i !== index)).toEqual(before.filter((_, i) => i !== index));
  await expect(page.locator('.pi-status')).toContainText('ready', { timeout: 15000 });
});
