/**
 * State export downloads compact, schema-valid JSON describing the current
 * layout and tab metadata without exposing editor contents. It works for empty
 * editors and nested splits, including modified files.
 */
import { test, expect, downloadFrom, type Page } from '../../fixtures';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Ajv from 'ajv';

test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});

async function exported(page: Page): Promise<string> {
  const download = await downloadFrom(page, async (): Promise<void> => { await page.getByRole('button', { name: 'Export state' }).click(); });
  expect(download.name).toBe('editor-state.json');
  const contents: string = download.contents;
  const data: unknown = JSON.parse(contents);
  const schema: object = JSON.parse(await readFile('src/state.schema.json', 'utf8')) as object;
  const validate = new Ajv().compile(schema);
  expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  expect(contents).toBe(JSON.stringify(data));
  return contents;
}

test('exports a valid empty state', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  const state: string = await exported(page);
  const parsed: { v: number; m: string; b: string } = JSON.parse(state) as { v: number; m: string; b: string };
  expect(parsed).toMatchObject({ v: 2, m: process.env.TEST_MODE === 'desktop' ? 'desktop' : 'web', l: { t: [], a: -1, f: true } });
  expect(Number.isNaN(Date.parse(parsed.b))).toBe(false);
});

test('exports nested groups and modified flags without file contents', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.locator('#file-input').setInputFiles({ name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from('SECRET_FILE_CONTENT') });
  await expect(page.getByRole('tab', { name: 'sample.txt' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Editor content' }).focus();
  await page.keyboard.type('x');
  await page.getByRole('button', { name: 'Split right' }).click();
  await page.getByRole('button', { name: 'Split down' }).click();
  const state: string = await exported(page);
  expect(state).not.toContain('SECRET_FILE_CONTENT');
  expect(JSON.parse(state)).toMatchObject({ v: 2, l: { d: 'r', c: [{ t: [['sample.txt', 1]] }, { d: 'c' }] } });
});
