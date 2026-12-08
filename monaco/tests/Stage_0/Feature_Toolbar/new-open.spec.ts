/** Toolbar New creates text tabs, and Open invokes the file chooser. */
import { test, expect, type Page } from '../../fixtures';

test('creates uniquely named text tabs' , async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Untitled', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Untitled 2', exact: true })).toBeVisible();
  const menu = page.getByRole('button', { name: 'New options' });
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: /todo/i })).toHaveCount(0);
  await page.getByRole('button', { name: 'Text file' }).click();
  await expect(page.getByRole('tab', { name: 'Untitled 3' })).toBeVisible();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
});

test('opens files through the toolbar', async ({ page }: { page: Page }): Promise<void> => {
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Open' }).click();
  await (await chooser).setFiles({ name: 'opened.txt', mimeType: 'text/plain', buffer: Buffer.from('Hello') });
  await expect(page.getByRole('tab', { name: 'opened.txt' })).toBeVisible();
});
