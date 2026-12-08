// The pi-gui entry point is available only in the desktop application.
import { test, expect, runCommand, type Page } from '../../fixtures';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

test.afterEach(async ({ page }: { page: Page }): Promise<void> => {
  if (process.env.TEST_MODE !== 'desktop') return;
  const coverage: unknown = await page.evaluate((): unknown => (window as Window & { __coverage__?: unknown }).__coverage__);
  if (coverage) {
    await mkdir('.nyc_output', { recursive: true });
    await writeFile(path.join('.nyc_output', `${randomUUID()}.json`), JSON.stringify(coverage));
  }
});

test('pi-gui availability follows the host environment', async ({ page }) => {
  await page.goto('/');
  const button = page.locator('#new-pi');
  if (process.env.TEST_MODE === 'desktop') {
    await expect(button).toBeVisible();
    await button.click();
    await expect(page.getByRole('tab', { name: 'pi-gui', exact: true })).toBeVisible();
    const view = page.getByRole('group', { name: 'pi-gui pi-gui session' });
    await expect(view.getByRole('button', { name: 'Choose folder…' })).toBeVisible();
    await expect(view).toContainText('No working directory selected.');
    await expect(view.getByRole('button', { name: 'Send' })).toBeDisabled();
    await runCommand(page, 'Pi GUI: New Session Tab');
    await expect(page.getByRole('tab', { name: 'pi-gui 2', exact: true })).toBeVisible();
  } else {
    await expect(button).toBeHidden();
    await expect(page.locator('.pi-view')).toHaveCount(0);
    expect(await page.evaluate(() => 'piGui' in window)).toBe(false);
    await page.getByRole('searchbox', { name: 'Search commands' }).click();
    await page.locator('.quick-input-widget:visible input').fill('>Pi GUI');
    await expect(page.locator('.quick-input-widget:visible .quick-input-list')).not.toContainText('Pi GUI');
  }
});
