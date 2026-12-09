import { expect, readDesktopClipboard, type Page } from '../../fixtures';

export async function transcript(page: Page): Promise<string> {
  await page.locator('.pi-output').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+C');
  return (await readDesktopClipboard(page)).replace(/\r\n/g, '\n');
}

export async function sendAndWait(page: Page, text: string): Promise<void> {
  await page.locator('.pi-prompt .view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.locator('.pi-send').click();
  await expect(page.locator('.pi-status')).toContainText('ready', { timeout: 15000 });
}
