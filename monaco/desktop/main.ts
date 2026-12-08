import { app, BrowserWindow, dialog, Menu, ipcMain, session, shell } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PiEvent } from '../src/pi-protocol.js';

interface PiSession {
  id: string;
  window: BrowserWindow;
  process: ChildProcessWithoutNullStreams;
  cwd: string;
  buffer: string;
  stderr: string;
  pendingPrompt: { id: string; prompt: string } | null;
  /** True while a run is active (prompt accepted through agent_settled). */
  busy: boolean;
  writeQueue: string[];
  writeBlocked: boolean;
  closing: boolean;
  terminalSent: boolean;
  nextRequest: number;
}

const piSessions = new Map<string, PiSession>();
let nextPiId = 0;

function publishPiSessionCount(): void {
  (globalThis as typeof globalThis & { piSessionCount?: number }).piSessionCount = piSessions.size;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Locate the installed Pi CLI. `PI_COMMAND` is a documented test seam that overrides the
 * lookup (a `.js/.cjs/.mjs` path is run through Node, anything else is spawned directly).
 */
function resolvePiCommand(): { file: string; args: string[] } {
  const args: string[] = ['--mode', 'rpc', '--no-session'];
  const override: string | undefined = process.env.PI_COMMAND;
  if (override) {
    if (/\.(js|cjs|mjs)$/i.test(override)) return { file: 'node', args: [override, ...args] };
    return { file: override, args };
  }
  if (process.platform === 'win32') {
    const launcher: string = path.join(os.homedir(), '.pi', 'agent', 'bin', 'pi-launcher.js');
    if (existsSync(launcher)) return { file: 'node', args: [launcher, ...args] };
    return { file: 'pi', args };
  }
  return { file: 'pi', args };
}

/** Write a protocol line to Pi, honoring stdin backpressure with a drain queue. */
function writePiCommand(session: PiSession, line: string): void {
  const stdin = session.process.stdin;
  if (!stdin.writable) return;
  if (session.writeBlocked) {
    session.writeQueue.push(line);
    return;
  }
  const flushed = stdin.write(line);
  if (!flushed) {
    session.writeBlocked = true;
    stdin.once('drain', () => {
      session.writeBlocked = false;
      while (session.writeQueue.length > 0 && !session.writeBlocked) {
        const next = session.writeQueue.shift();
        if (next === undefined) break;
        if (!stdin.write(next)) {
          session.writeBlocked = true;
          break;
        }
      }
    });
  }
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block === 'object' && block !== null) {
        const record = block as { type?: unknown; text?: unknown };
        if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text);
      }
    }
    return parts.join('');
  }
  return '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Normalize one Pi RPC record into renderer-facing events. */
function handlePiRecord(session: PiSession, record: Record<string, unknown>, sendEvent: (event: PiEvent) => void): void {
  const type: unknown = record['type'];
  if (type === 'response') {
    const id: unknown = record['id'];
    if (typeof id === 'string' && session.pendingPrompt !== null && id === session.pendingPrompt.id) {
      const prompt: string = session.pendingPrompt.prompt;
      session.pendingPrompt = null;
      if (record['success'] === true) {
        const data: unknown = record['data'];
        const disposition: string = isRecord(data) && typeof data['disposition'] === 'string' ? data['disposition'] : 'started';
        if (disposition === 'started' || disposition === 'queued') session.busy = true;
        else session.busy = false;
        sendEvent({ type: 'prompt-accepted', prompt, disposition: disposition === 'queued' ? 'queued' : disposition === 'handled' ? 'handled' : 'started' });
      } else {
        session.busy = false;
        const error: unknown = record['error'];
        sendEvent({ type: 'prompt-rejected', prompt, error: typeof error === 'string' && error.length > 0 ? error : 'Pi rejected the command without a reason.' });
      }
      return;
    }
    if (record['success'] === false && record['command'] === 'parse') {
      const error: unknown = record['error'];
      sendEvent({ type: 'error', message: typeof error === 'string' && error.length > 0 ? error : 'Pi reported a protocol parse error.' });
    }
    return;
  }
  if (type === 'extension_ui_request') {
    const id: unknown = record['id'];
    const method: unknown = record['method'];
    const name: string = typeof method === 'string' && method.length > 0 ? method : 'unknown';
    const title: unknown = record['title'];
    if (name === 'select' || name === 'confirm' || name === 'input' || name === 'editor') {
      // pi-gui cannot answer interactive extension dialogs; cancel them so Pi never blocks.
      if (typeof id === 'string') writePiCommand(session, `${JSON.stringify({ type: 'extension_ui_response', id, cancelled: true })}\n`);
      sendEvent({ type: 'extension-ui', method: name, message: typeof title === 'string' ? title : null, interactive: true });
      return;
    }
    let message: string | null = null;
    if (typeof record['message'] === 'string') message = record['message'];
    else if (typeof record['statusText'] === 'string') message = record['statusText'];
    else if (typeof title === 'string') message = title;
    else if (Array.isArray(record['widgetLines'])) message = (record['widgetLines'] as unknown[]).filter((item: unknown): boolean => typeof item === 'string').join(' ');
    sendEvent({ type: 'extension-ui', method: name, message, interactive: false });
    return;
  }
  switch (type) {
    case 'message_update': {
      const update: unknown = record['assistantMessageEvent'];
      if (!isRecord(update)) return;
      if (update['type'] === 'text_delta' || update['type'] === 'thinking_delta') {
        if (typeof update['delta'] !== 'string') return;
        sendEvent({
          type: 'assistant-delta',
          index: typeof update['contentIndex'] === 'number' ? update['contentIndex'] : 0,
          kind: update['type'] === 'text_delta' ? 'text' : 'thinking',
          delta: update['delta'],
        });
      }
      return;
    }
    case 'message_end': {
      const message: unknown = record['message'];
      if (!isRecord(message)) return;
      sendEvent({
        type: 'message-end',
        role: typeof message['role'] === 'string' ? message['role'] : 'assistant',
        text: extractMessageText(message['content']),
      });
      return;
    }
    case 'tool_execution_start': {
      const toolName: unknown = record['toolName'];
      if (typeof toolName !== 'string') return;
      const args: unknown = record['args'];
      sendEvent({ type: 'tool-start', toolName, args: args === undefined || args === null ? '' : JSON.stringify(args) });
      return;
    }
    case 'tool_execution_end': {
      const toolName: unknown = record['toolName'];
      if (typeof toolName !== 'string') return;
      sendEvent({ type: 'tool-end', toolName, isError: record['isError'] === true });
      return;
    }
    case 'agent_start':
      sendEvent({ type: 'agent-started' });
      return;
    case 'agent_settled':
      session.busy = false;
      sendEvent({ type: 'agent-settled', aborted: record['aborted'] === true });
      return;
    case 'extension_error': {
      const error: unknown = record['error'];
      sendEvent({ type: 'error', message: typeof error === 'string' && error.length > 0 ? `Extension error: ${error}` : 'An extension handler threw an error.' });
      return;
    }
    default:
      // Other events (turn, queue, compaction, retry, bash updates) are intentionally not
      // surfaced; they would add noise without affecting the conversation display.
      return;
  }
}

function consumePiOutput(session: PiSession, chunk: Buffer, sendEvent: (event: PiEvent) => void): void {
  // Strict JSONL framing: split on LF only, stripping an optional preceding CR.
  session.buffer += chunk.toString('utf8');
  let newline: number;
  while ((newline = session.buffer.indexOf('\n')) >= 0) {
    let line: string = session.buffer.slice(0, newline);
    session.buffer = session.buffer.slice(newline + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line.trim().length === 0) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      sendEvent({ type: 'error', message: `Ignored malformed Pi output: ${line.slice(0, 200)}` });
      continue;
    }
    if (isRecord(record)) handlePiRecord(session, record, sendEvent);
  }
}

/**
 * Give the child a short grace period to fail fast (missing executable, bad startup) or to
 * produce output. Anything that exits or errors before output is a launch failure.
 */
function awaitPiStartup(child: ChildProcessWithoutNullStreams, getStderr: () => string): Promise<'ok' | { error: string }> {
  return new Promise((resolve) => {
    let settled: boolean = false;
    const done = (result: 'ok' | { error: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout((): void => done('ok'), 3000);
    child.stdout.once('data', (): void => done('ok'));
    child.stderr.once('data', (): void => done('ok'));
    child.once('error', (error: Error & { code?: unknown }): void => {
      done({ error: error.code === 'ENOENT'
        ? `Pi executable not found. Install Pi from https://pi.dev and make sure "pi" is on the PATH${process.env.PI_COMMAND ? ` (PI_COMMAND is set to ${process.env.PI_COMMAND})` : ''}.`
        : `Pi failed to start: ${errorMessage(error)}` });
    });
    child.once('exit', (code: number | null): void => {
      const tail: string = getStderr().trim();
      done({ error: `Pi exited during startup (code ${code ?? 'unknown'})${tail ? `: ${tail}` : ''}.` });
    });
  });
}


function closePiSession(session: PiSession): void {
  if (session.closing) return;
  session.closing = true;
  try {
    session.process.stdin.end(); // request orderly shutdown per the Pi RPC docs
  } catch { /* stdin may already be closed */ }
  const force = setTimeout((): void => {
    if (session.process.exitCode === null && session.process.pid !== undefined) {
      try { session.process.kill(); } catch { /* already gone */ }
    }
  }, 2000);
  force.unref?.();
  session.process.once('exit', () => clearTimeout(force));
}

ipcMain.handle('pi:launch', (event: Electron.IpcMainInvokeEvent, directory: unknown): Promise<PiEventLaunchResult> => {
  if (typeof directory !== 'string' || directory.trim().length === 0 || directory.length > 4096) {
    return Promise.resolve({ ok: false, error: 'The working directory must be a non-empty string.' });
  }
  const window: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return Promise.resolve({ ok: false, error: 'No owning window for this session.' });
  const cwd: string = path.resolve(directory);
  const command: { file: string; args: string[] } = resolvePiCommand();
  const attempt: string = `Command: ${JSON.stringify(command.file)}, args: ${JSON.stringify(command.args)}, cwd: ${JSON.stringify(cwd)}.`;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(command.file, command.args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    return Promise.resolve({ ok: false, error: `Failed to start Pi: ${errorMessage(error)}. ${attempt}` });
  }
  const id: string = `pi-${++nextPiId}`;
  const session: PiSession = {
    id, window, process: child, cwd, buffer: '', stderr: '', pendingPrompt: null,
    busy: false, writeQueue: [], writeBlocked: false, closing: false, terminalSent: false, nextRequest: 0,
  };
  let stderrTail: string = '';
  const sendEvent = (piEvent: PiEvent): void => {
    if (!window.isDestroyed()) window.webContents.send('pi:event', { sessionId: id, event: piEvent });
  };
  child.stdout.on('data', (chunk: Buffer): void => consumePiOutput(session, chunk, sendEvent));
  child.stderr.on('data', (chunk: Buffer): void => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-4096);
  });
  child.on('exit', (code: number | null, signal: string | null): void => {
    const wasRegistered: boolean = piSessions.delete(session.id);
    publishPiSessionCount();
    if (wasRegistered && !session.closing && !session.terminalSent) {
      session.terminalSent = true;
      sendEvent({ type: 'exited', code, signal });
    }
  });
  child.on('error', (): void => {
    // While unregistered the startup waiter owns the error; after registration report it as an exit.
    if (piSessions.has(session.id) && !session.closing && !session.terminalSent) {
      session.terminalSent = true;
      sendEvent({ type: 'exited', code: null, signal: null });
    }
  });
  return awaitPiStartup(child, () => stderrTail).then((startup): PiEventLaunchResult => {
    if (startup !== 'ok') {
      try { child.kill(); } catch { /* not running */ }
      return { ok: false, error: `${startup.error} ${attempt} ${stderrTail.trim()}`.trim() };
    }
    piSessions.set(session.id, session);
    publishPiSessionCount();
    return { ok: true, id };
  });
});
type PiEventLaunchResult = { ok: true; id: string } | { ok: false; error: string };

ipcMain.handle('pi:send', (event: Electron.IpcMainInvokeEvent, id: unknown, prompt: unknown): { ok: true } | { ok: false; error: string } => {
  const session: PiSession | undefined = typeof id === 'string' ? piSessions.get(id) : undefined;
  if (!session || session.window.webContents !== event.sender) return { ok: false, error: 'No active Pi session for this tab.' };
  if (session.closing) return { ok: false, error: 'The Pi session is shutting down.' };
  if (typeof prompt !== 'string' || prompt.trim().length === 0) return { ok: false, error: 'The prompt is empty.' };
  if (session.busy) return { ok: false, error: 'Pi is still working on the previous prompt; sending is disabled until it finishes.' };
  const requestId: string = `req-${session.nextRequest++}`;
  session.pendingPrompt = { id: requestId, prompt: prompt.trim() };
  writePiCommand(session, `${JSON.stringify({ id: requestId, type: 'prompt', message: prompt.trim() })}\n`);
  return { ok: true };
});

ipcMain.handle('pi:close', (event: Electron.IpcMainInvokeEvent, id: unknown): { ok: boolean } => {
  const session: PiSession | undefined = typeof id === 'string' ? piSessions.get(id) : undefined;
  if (!session || session.window.webContents !== event.sender) return { ok: false };
  closePiSession(session);
  return { ok: true };
});

ipcMain.handle('pi:pick-folder', async (event: Electron.IpcMainInvokeEvent): Promise<string | null> => {
  const window: BrowserWindow | null = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return null;
  // Test seam so hidden-window tests can drive the native dialog deterministically.
  const forced: unknown = process.env.DESKTOP_TEST === '1'
    ? (globalThis as typeof globalThis & { testFolderPick?: unknown }).testFolderPick
    : undefined;
  if (forced !== undefined) return typeof forced === 'string' && forced.length > 0 ? forced : null;
  const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

function createWindow(): void {
  const window: BrowserWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1e1e1e', symbolColor: '#dddddd', height: 40 },
    show: process.env.DESKTOP_TEST !== '1',
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  window.webContents.on('will-prevent-unload', (electronEvent: Electron.Event): void => {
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
    if (choice === 1) electronEvent.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }: { url: string }): { action: 'deny' } => {
    if (url.startsWith('https://') || url.startsWith('http://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Any Pi sessions owned by this window must not outlive it, even mid-run.
  window.webContents.once('destroyed', () => {
    for (const session of piSessions.values()) if (session.window === window) closePiSession(session);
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
app.on('before-quit', () => {
  for (const session of piSessions.values()) {
    try { session.process.kill(); } catch { /* already gone */ }
  }
});
app.on('window-all-closed', (): void => { if (process.platform !== 'darwin') app.quit(); });
