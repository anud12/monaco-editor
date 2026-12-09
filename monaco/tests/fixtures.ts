import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import electronPath from 'electron';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';

const downloadDirs: WeakMap<Page, string> = new WeakMap();
const applications: WeakMap<Page, ElectronApplication> = new WeakMap();

export async function setFolderPick(page: Page, directory: string | null): Promise<void> {
  const application: ElectronApplication | undefined = applications.get(page);
  if (!application) throw new Error('Desktop application unavailable');
  await application.evaluate((_electron, value: string): void => {
    (globalThis as typeof globalThis & { testFolderPick?: string }).testFolderPick = value;
  }, directory ?? '');
}

export async function readDesktopClipboard(page: Page): Promise<string> {
  const application = applications.get(page);
  if (!application) throw new Error('Desktop application unavailable');
  return application.evaluate(({ clipboard }): string => clipboard.readText());
}

export async function desktopMenuIsRemoved(page: Page): Promise<boolean> {
  const application: ElectronApplication | undefined = applications.get(page);
  if (!application) throw new Error('Desktop application unavailable');
  return application.evaluate(({ Menu, BrowserWindow }): boolean =>
    Menu.getApplicationMenu() === null && !(BrowserWindow.getAllWindows()[0]?.isMenuBarVisible() ?? true));
}

export async function runCommand(page: Page, query: string): Promise<void> {
  await page.getByRole('searchbox', { name: 'Search commands' }).click();
  const input = page.locator('.quick-input-widget:visible input');
  await expect(input).toBeVisible();
  await input.fill(`>${query}`);
  await expect(page.locator('.quick-input-widget:visible .quick-input-list')).toContainText(query);
  await input.press('Enter');
}

export async function attemptClose(page: Page, discard: boolean): Promise<void> {
  const application: ElectronApplication | undefined = applications.get(page);
  if (application) {
    await application.evaluate(({ BrowserWindow }, shouldDiscard: boolean): void => {
      (globalThis as typeof globalThis & { testDiscardChanges?: boolean }).testDiscardChanges = shouldDiscard;
      BrowserWindow.getAllWindows()[0]?.close();
    }, discard).catch((): void => {});
  } else {
    page.once('dialog', (dialog): void => { void (discard ? dialog.accept() : dialog.dismiss()); });
    await page.reload({ timeout: 2000 }).catch((): void => {});
  }
}

export async function downloadFrom(page: Page, action: () => Promise<void>): Promise<{ name: string; contents: string }> {
  const dir: string | undefined = downloadDirs.get(page);
  if (dir) {
    await action();
    await expect.poll(async (): Promise<string[]> => (await readdir(dir)).filter((name: string): boolean => !name.endsWith('.crdownload')), { timeout: 10000 }).not.toHaveLength(0);
    const names: string[] = (await readdir(dir)).filter((name: string): boolean => !name.endsWith('.crdownload'));
    const name: string = names[0];
    return { name, contents: await readFile(path.join(dir, name), 'utf8') };
  }
  const pending = page.waitForEvent('download');
  await action();
  const download = await pending;
  const file: string | null = await download.path();
  if (!file) throw new Error('Download unavailable');
  return { name: download.suggestedFilename(), contents: await readFile(file, 'utf8') };
}

export const test = base.extend({
  page: async ({ page }: { page: Page }, use: (page: Page) => Promise<void>): Promise<void> => {
    if (process.env.TEST_MODE !== 'desktop') {
      await use(page);
      return;
    }
    const downloadDir: string = await mkdtemp(path.join(os.tmpdir(), 'editor-test-download-'));
    const env: NodeJS.ProcessEnv = { ...process.env, DESKTOP_TEST: '1', TEST_DOWNLOAD_DIR: downloadDir };
    delete env.ELECTRON_RUN_AS_NODE;
    const application: ElectronApplication = await electron.launch({
      executablePath: electronPath,
      args: [path.resolve('desktop-dist/main.cjs')],
      env,
    });
    try {
      const desktopPage: Page = await application.firstWindow();
      downloadDirs.set(desktopPage, downloadDir);
      applications.set(desktopPage, application);
      // Feature specs navigate to '/', which means reloading the packaged page in desktop mode.
      const originalGoto: Page['goto'] = desktopPage.goto.bind(desktopPage);
      desktopPage.goto = async (url: string, options?: Parameters<Page['goto']>[1]): ReturnType<Page['goto']> => {
        return originalGoto(url === '/' ? desktopPage.url() : url, options);
      };
      await use(desktopPage);
    } finally {
      await application.evaluate(({ BrowserWindow }): void => {
        for (const window of BrowserWindow.getAllWindows()) window.destroy();
      }).catch((): void => {});
      await application.close().catch((): void => {});
      await rm(downloadDir, { recursive: true, force: true });
    }
  },
});
export { expect };
export type { Page, Locator, FileChooser, Download } from '@playwright/test';
