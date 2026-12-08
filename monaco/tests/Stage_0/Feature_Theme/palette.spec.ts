/**
 * Application chrome uses configurable background, primary, secondary, and
 * border variables. Changing them updates toolbar, text, controls, and accents.
 * Translucent interface elements use opacity rather than extra palette colors.
 */
import { test, expect, type Page } from '../../fixtures';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});

test('the application stylesheet defines only three literal colors', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  const css: string = await readFile('src/style.css', 'utf8');
  expect(css.match(/#[0-9a-f]{3,8}\b/gi)).toEqual(['#1e1e1e', '#dddddd', '#007acc']);
  expect(css).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i);
});

test('application chrome follows the theme variables', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.evaluate((): void => {
    document.documentElement.style.setProperty('--background', '#101112');
    document.documentElement.style.setProperty('--primary', '#c1c2c3');
    document.documentElement.style.setProperty('--secondary', '#456789');
    document.documentElement.style.setProperty('--border', '#778899');
  });
  await expect(page.locator('.toolbar')).toHaveCSS('background-color', 'rgb(16, 17, 18)');
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(193, 194, 195)');
  await expect(page.getByRole('button', { name: 'Open files' })).toHaveCSS('border-top-color', 'rgb(119, 136, 153)');
  await expect(page.locator('.group.focused')).toHaveCSS('border-top-color', 'rgb(69, 103, 137)');
  await expect(page.getByRole('button', { name: 'Download file' })).toHaveCSS('opacity', '0.5');
  const overlay = await page.locator('.editor').evaluate((node: HTMLElement): { color: string; opacity: string } => {
    node.dataset.dropEdge = 'right';
    const style: CSSStyleDeclaration = getComputedStyle(node, '::after');
    return { color: style.backgroundColor, opacity: style.opacity };
  });
  expect(overlay).toEqual({ color: 'rgb(69, 103, 137)', opacity: '0.33' });
});
