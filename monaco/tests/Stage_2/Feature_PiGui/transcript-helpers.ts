import { expect, type Page } from '../../fixtures';

export async function blockTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const api = (window as unknown as { monaco: typeof import('monaco-editor') }).monaco;
    const output = document.querySelector('.pi-output');
    return api.editor.getEditors().map((editor) => ({ node: editor.getDomNode(), model: editor.getModel() }))
      .filter((item) => item.node && output?.contains(item.node))
      .sort((a, b) => a.node!.compareDocumentPosition(b.node!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
      .map((item) => (item.model?.getValue() ?? '').replace(/\r\n/g, '\n'));
  });
}

export async function blockCount(page: Page): Promise<number> { return page.locator('.pi-output .pi-block').count(); }
export async function blockKinds(page: Page): Promise<string[]> {
  return page.locator('.pi-output .pi-block').evaluateAll((nodes) => nodes.map((node) => [...node.classList].find((name) => name.startsWith('pi-block-')) ?? ''));
}
export async function transcript(page: Page): Promise<string> { return (await blockTexts(page)).join('\n\n'); }

export async function sendAndWait(page: Page, text: string): Promise<void> {
  await page.locator('.pi-prompt .view-lines').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
  await page.locator('.pi-send').click();
  await expect(page.locator('.pi-status')).toContainText('ready', { timeout: 15000 });
}
