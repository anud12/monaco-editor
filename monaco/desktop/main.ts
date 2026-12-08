import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron';
import path from 'node:path';

function createWindow(): void {
  const window: BrowserWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1e1e1e', symbolColor: '#dddddd', height: 40 },
    show: process.env.DESKTOP_TEST !== '1',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.webContents.on('will-prevent-unload', (event: Electron.Event): void => {
    const choice: number = process.env.DESKTOP_TEST === '1'
      ? ((globalThis as typeof globalThis & { testDiscardChanges?: boolean }).testDiscardChanges ? 1 : 0)
      : dialog.showMessageBoxSync(window, {
        type: 'warning',
        buttons: ['Keep editing', 'Discard changes'],
        defaultId: 0,
        cancelId: 0,
        message: 'Discard unsaved changes?',
        detail: 'Your modified files have not been saved to their original locations.',
        noLink: true,
      });
    // Electron uses preventDefault here to override the renderer's unload prevention.
    if (choice === 1) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }: { url: string }): { action: 'deny' } => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void window.loadFile(path.join(__dirname, '../dist/index.html'));
}

void app.whenReady().then((): void => {
  Menu.setApplicationMenu(null);
  const testDownloadDir: string | undefined = process.env.DESKTOP_TEST === '1' ? process.env.TEST_DOWNLOAD_DIR : undefined;
  if (testDownloadDir) {
    session.defaultSession.on('will-download', (_event, item): void => {
      item.setSavePath(path.join(testDownloadDir, path.basename(item.getFilename())));
    });
  }
  createWindow();
  app.on('activate', (): void => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', (): void => { if (process.platform !== 'darwin') app.quit(); });
