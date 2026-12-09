import { app, BrowserWindow, dialog, Menu, ipcMain, session, shell } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PiEvent, PiExtensionRequest, PiSessionSummary, ThinkingLevel } from '../src/pi-protocol.js';

interface PiSession {
  id: string;
  window: BrowserWindow;
  process: ChildProcessWithoutNullStreams;
  cwd: string;
  buffer: string;
  stderr: string;
  requests: Map<string, { kind: string; prompt?: string; resolve?: (result: RpcResult) => void; timer?: ReturnType<typeof setTimeout>; generation: number }>;
  generation: number;
  dialogs: Map<string, PiExtensionRequest>;
  bashOutput: string;
  /** True while a run is active (prompt accepted through agent_settled). */
  busy: boolean;
  writeQueue: string[];
  writeBlocked: boolean;
  closing: boolean;
  terminalSent: boolean;
  nextRequest: number;
}

type RpcResult = { ok: true; data: unknown } | { ok: false; error: string };
const levels: readonly string[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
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
function sessionDirectory(): string {
  return path.resolve(process.env.DESKTOP_TEST === '1' && process.env.PI_SESSION_DIR
    ? process.env.PI_SESSION_DIR : path.join(app.getPath('userData'), 'pi-sessions'));
}

function validatedSessionPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096 || !path.isAbsolute(value) || !value.toLowerCase().endsWith('.jsonl')) throw new Error('Invalid session path.');
  const root = realpathSync(sessionDirectory());
  const resolved = realpathSync(value);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative) || !lstatSync(resolved).isFile()) throw new Error('Session path must be a file inside the session directory.');
  return resolved;
}

function resolvePiCommand(): { file: string; args: string[] } {
  const args: string[] = ['--mode', 'rpc', '--session-dir', sessionDirectory()];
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
        else if (record.type === 'image') parts.push('[image]');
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
    const pending = typeof id === 'string' ? session.requests.get(id) : undefined;
    if (pending && typeof id === 'string') {
      session.requests.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      const success = record['success'] === true;
      const error = typeof record['error'] === 'string' && record['error'].length > 0 ? record['error'] : 'Pi rejected the command without a reason.';
      const data = record['data'];
      if (success && (pending.kind === 'prompt' || pending.kind === 'steer' || pending.kind === 'follow_up')) {
        const disposition = isRecord(data) && typeof data['disposition'] === 'string' ? data['disposition'] : 'started';
        if ((disposition === 'started' || disposition === 'queued') && pending.generation === session.generation) session.busy = true;
        if (pending.kind === 'prompt') sendEvent({ type: 'prompt-accepted', prompt: pending.prompt ?? '', disposition: disposition === 'queued' ? 'queued' : disposition === 'handled' ? 'handled' : 'started' });
      } else if (!success && pending.kind === 'prompt') {
        sendEvent({ type: 'prompt-rejected', prompt: pending.prompt ?? '', error });
      }
      pending.resolve?.(success ? { ok: true, data } : { ok: false, error });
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
      if (typeof id !== 'string' || !id || session.dialogs.has(id)) return;
      const base = { requestId: id, title: typeof title === 'string' ? title : '' };
      let request: PiExtensionRequest;
      if (name === 'select') request = { ...base, method: 'select', options: Array.isArray(record['options']) ? record['options'].filter((v: unknown): v is string => typeof v === 'string') : [], ...(typeof record['timeout'] === 'number' ? { timeout: record['timeout'] } : {}) };
      else if (name === 'confirm') request = { ...base, method: 'confirm', message: typeof record['message'] === 'string' ? record['message'] : '', ...(typeof record['timeout'] === 'number' ? { timeout: record['timeout'] } : {}) };
      else if (name === 'input') request = { ...base, method: 'input', ...(typeof record['placeholder'] === 'string' ? { placeholder: record['placeholder'] } : {}) };
      else request = { ...base, method: 'editor', ...(typeof record['prefill'] === 'string' ? { prefill: record['prefill'] } : {}) };
      if (session.closing) { writePiCommand(session, `${JSON.stringify({ type: 'extension_ui_response', id, cancelled: true })}\n`); return; }
      session.dialogs.set(id, request);
      sendEvent({ type: 'extension-ui-request', request });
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
    case 'queue_update':
      if (Array.isArray(record['steering']) && Array.isArray(record['followUp'])) sendEvent({ type: 'queue-update', steering: record['steering'].filter((v: unknown): v is string => typeof v === 'string'), followUp: record['followUp'].filter((v: unknown): v is string => typeof v === 'string') });
      return;
    case 'turn_start': sendEvent({ type: 'turn-start' }); return;
    case 'turn_end': sendEvent({ type: 'turn-end' }); return;
    case 'tool_execution_update': {
      if (typeof record['toolCallId'] !== 'string' || typeof record['toolName'] !== 'string') return;
      const partial = record['partialResult'];
      sendEvent({ type: 'tool-update', toolCallId: record['toolCallId'], toolName: record['toolName'], partialResult: isRecord(partial) ? extractMessageText(partial['content']).slice(0, 2048) : '' }); return;
    }
    case 'auto_retry_start':
      sendEvent({ type: 'retry-start', attempt: typeof record['attempt'] === 'number' ? record['attempt'] : 0, maxAttempts: typeof record['maxAttempts'] === 'number' ? record['maxAttempts'] : 0, delayMs: typeof record['delayMs'] === 'number' ? record['delayMs'] : 0, errorMessage: typeof record['errorMessage'] === 'string' ? record['errorMessage'] : '' }); return;
    case 'auto_retry_end':
      sendEvent({ type: 'retry-end', success: record['success'] === true, attempt: typeof record['attempt'] === 'number' ? record['attempt'] : 0, ...(typeof record['finalError'] === 'string' ? { finalError: record['finalError'] } : {}) }); return;
    case 'compaction_start': sendEvent({ type: 'compaction-start', reason: typeof record['reason'] === 'string' ? record['reason'] : '' }); return;
    case 'compaction_end': {
      const result = isRecord(record['result']) ? record['result'] : {};
      sendEvent({ type: 'compaction-end', reason: typeof record['reason'] === 'string' ? record['reason'] : '', aborted: record['aborted'] === true, willRetry: record['willRetry'] === true, ...(typeof result['summary'] === 'string' ? { summary: result['summary'] } : {}), ...(typeof result['tokensBefore'] === 'number' ? { tokensBefore: result['tokensBefore'] } : {}), ...(typeof result['estimatedTokensAfter'] === 'number' ? { estimatedTokensAfter: result['estimatedTokensAfter'] } : {}), ...(typeof record['errorMessage'] === 'string' ? { errorMessage: record['errorMessage'] } : {}) }); return;
    }
    case 'bash_execution_update':
      if (typeof record['id'] === 'string' && typeof record['delta'] === 'string') {
        session.bashOutput = (session.bashOutput + record['delta']).slice(-200);
        sendEvent({ type: 'bash-update', id: record['id'], delta: record['delta'].slice(-200) });
      }
      return;
    case 'thinking_level_changed':
      if (typeof record['level'] === 'string' && levels.includes(record['level'])) sendEvent({ type: 'thinking-level-changed', level: record['level'] as ThinkingLevel }); return;
    case 'session_info_changed': sendEvent({ type: 'session-info-changed', ...(typeof record['name'] === 'string' ? { name: record['name'] } : {}) }); return;
    case 'entry_appended': if (isRecord(record['entry'])) sendEvent({ type: 'entry-appended', entry: record['entry'] }); return;
    case 'message_update': {
      const update: unknown = record['assistantMessageEvent'];
      if (!isRecord(update)) return;
      if (update['type'] === 'text_delta' || update['type'] === 'thinking_delta') {
        if (typeof update['delta'] !== 'string') return;
        sendEvent({
          type: 'assistant-delta',
          index: typeof update['contentIndex'] === 'number' ? update['contentIndex'] : 0,
          kind: update['type'] === 'text_delta' ? 'text' : 'thinking',
          delta: update['type'] === 'thinking_delta' ? update['delta'].slice(0, 1024) : update['delta'],
        });
      } else if (update['type'] === 'thinking_end') {
        sendEvent({ type: 'thinking-end', index: typeof update['contentIndex'] === 'number' ? update['contentIndex'] : 0, content: typeof update['content'] === 'string' ? update['content'].slice(0, 1024) : '' });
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
      if (typeof toolName !== 'string' || typeof record['toolCallId'] !== 'string') return;
      const args: unknown = record['args'];
      sendEvent({ type: 'tool-start', toolCallId: record['toolCallId'], toolName, args: args === undefined || args === null ? '' : JSON.stringify(args).slice(0, 120) });
      return;
    }
    case 'tool_execution_end': {
      const toolName: unknown = record['toolName'];
      if (typeof toolName !== 'string' || typeof record['toolCallId'] !== 'string') return;
      const result = record['result'];
      sendEvent({ type: 'tool-end', toolCallId: record['toolCallId'], toolName, isError: record['isError'] === true, result: isRecord(result) ? extractMessageText(result['content']).slice(0, 2048) : '' });
      return;
    }
    case 'agent_start':
      sendEvent({ type: 'agent-started' });
      return;
    case 'agent_settled':
      session.busy = false;
      session.generation++;
      sendEvent({ type: 'agent-settled', aborted: record['aborted'] === true });
      return;
    case 'extension_error': {
      const error: unknown = record['error'];
      sendEvent({ type: 'error', message: typeof error === 'string' && error.length > 0 ? `Extension error: ${error}` : 'An extension handler threw an error.' });
      return;
    }
    default:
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
  for (const id of session.dialogs.keys()) writePiCommand(session, `${JSON.stringify({ type: 'extension_ui_response', id, cancelled: true })}\n`);
  session.dialogs.clear();
  failRequests(session, 'The Pi session is shutting down.');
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
  try { mkdirSync(sessionDirectory(), { recursive: true }); } catch (error) { return Promise.resolve({ ok: false, error: `Cannot create session directory: ${errorMessage(error)}` }); }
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
    id, window, process: child, cwd, buffer: '', stderr: '', requests: new Map(), generation: 0, dialogs: new Map(), bashOutput: '',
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
    session.dialogs.clear();
    failRequests(session, 'The Pi session exited.');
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
  if (session.busy || [...session.requests.values()].some((request) => request.kind === 'prompt')) return { ok: false, error: 'Pi is still working on the previous prompt; sending is disabled until it finishes.' };
  const requestId: string = `req-${session.nextRequest++}`;
  session.requests.set(requestId, { kind: 'prompt', prompt: prompt.trim(), generation: session.generation });
  writePiCommand(session, `${JSON.stringify({ id: requestId, type: 'prompt', message: prompt.trim() })}\n`);
  return { ok: true };
});

function failRequests(session: PiSession, error: string): void {
  for (const request of session.requests.values()) {
    if (request.timer) clearTimeout(request.timer);
    request.resolve?.({ ok: false, error });
  }
  session.requests.clear();
}

const commands: Record<string, string> = {
  abort: 'abort', steer: 'steer', followUp: 'follow_up', clearQueue: 'clear_queue',
  getState: 'get_state', getStats: 'get_session_stats', getModels: 'get_available_models',
  setModel: 'set_model', cycleModel: 'cycle_model', getThinkingLevels: 'get_available_thinking_levels',
  setThinkingLevel: 'set_thinking_level', cycleThinkingLevel: 'cycle_thinking_level',
  newSession: 'new_session', switchSession: 'switch_session', fork: 'fork', clone: 'clone',
  getForkMessages: 'get_fork_messages', getMessages: 'get_messages', getEntries: 'get_entries',
  setSessionName: 'set_session_name', getCommands: 'get_commands',
};
for (const [channel, kind] of Object.entries(commands)) {
  ipcMain.handle(`pi:${channel}`, (event: Electron.IpcMainInvokeEvent, id: unknown, ...args: unknown[]): Promise<RpcResult> => {
    const session = typeof id === 'string' ? piSessions.get(id) : undefined;
    if (!session || session.window.webContents !== event.sender) return Promise.resolve({ ok: false, error: 'No active Pi session for this tab.' });
    if (session.closing) return Promise.resolve({ ok: false, error: 'The Pi session is shutting down.' });
    const payload: Record<string, string> = {};
    if (kind === 'steer' || kind === 'follow_up') {
      if (typeof args[0] !== 'string' || !args[0].trim()) return Promise.resolve({ ok: false, error: 'The prompt is empty.' });
      payload['message'] = args[0].trim();
    } else if (kind === 'set_model') {
      if (typeof args[0] !== 'string' || !args[0].trim() || typeof args[1] !== 'string' || !args[1].trim()) return Promise.resolve({ ok: false, error: 'Provider and model ID must be non-empty strings.' });
      payload['provider'] = args[0].trim(); payload['modelId'] = args[1].trim();
    } else if (kind === 'set_thinking_level') {
      if (typeof args[0] !== 'string' || !levels.includes(args[0])) return Promise.resolve({ ok: false, error: 'Invalid thinking level.' });
      payload['level'] = args[0];
    } else if (kind === 'switch_session') {
      try { payload['sessionPath'] = validatedSessionPath(args[0]); } catch { return Promise.resolve({ ok: false, error: 'Invalid session path or path outside the session directory.' }); }
    } else if (kind === 'fork' || kind === 'set_session_name' || kind === 'get_entries') {
      const value = args[0];
      if (kind === 'get_entries' && value === undefined) { /* cursor is optional */ }
      else if (typeof value !== 'string' || value.length > 4096 || (kind !== 'set_session_name' && !value.trim())) return Promise.resolve({ ok: false, error: 'Invalid command argument.' });
      else payload[kind === 'fork' ? 'entryId' : kind === 'get_entries' ? 'since' : 'name'] = value;
    }
    const requestId = `req-${session.nextRequest++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { session.requests.delete(requestId); resolve({ ok: false, error: 'Pi command timed out.' }); }, 10000);
      session.requests.set(requestId, { kind, resolve, timer, generation: session.generation });
      writePiCommand(session, `${JSON.stringify({ id: requestId, type: kind, ...payload })}
`);
    });
  });
}

ipcMain.handle('pi:extensionResponse', (event: Electron.IpcMainInvokeEvent, id: unknown, requestId: unknown, response: unknown): RpcResult => {
  const owner = typeof id === 'string' ? piSessions.get(id) : undefined;
  if (!owner || owner.window.webContents !== event.sender || owner.closing) return { ok: false, error: 'No active Pi session for this tab.' };
  const request = typeof requestId === 'string' ? owner.dialogs.get(requestId) : undefined;
  if (!request || !isRecord(response)) return { ok: false, error: 'Unknown dialog or invalid response.' };
  const valid = Object.keys(response).length === 1 && (response['cancelled'] === true || (request.method === 'confirm' && typeof response['confirmed'] === 'boolean') || ((request.method === 'select' || request.method === 'input' || request.method === 'editor') && typeof response['value'] === 'string' && (request.method !== 'select' || request.options.includes(response['value']))));
  if (!valid) return { ok: false, error: 'Invalid dialog response.' };
  owner.dialogs.delete(request.requestId);
  writePiCommand(owner, `${JSON.stringify({ type: 'extension_ui_response', id: request.requestId, ...response })}\n`);
  return { ok: true, data: undefined };
});

function exportRpc(session: PiSession, kind: string): Promise<RpcResult> {
  if (session.closing) return Promise.resolve({ ok: false, error: 'The Pi session is shutting down.' });
  const id = `req-${session.nextRequest++}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { session.requests.delete(id); resolve({ ok: false, error: 'Pi command timed out.' }); }, 10000);
    session.requests.set(id, { kind, resolve, timer, generation: session.generation });
    writePiCommand(session, `${JSON.stringify({ id, type: kind })}\n`);
  });
}

function markdownContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((block: unknown): string[] => {
    if (!isRecord(block)) return [];
    if (block['type'] === 'text' && typeof block['text'] === 'string') return [block['text']];
    if (block['type'] === 'image') return ['[image]'];
    if (block['type'] === 'toolCall') return [`Tool call: ${typeof block['name'] === 'string' ? block['name'] : 'tool'} ${JSON.stringify(block['arguments'] ?? {})}`];
    return [];
  }).join('\n');
}

ipcMain.handle('pi:export', async (event: Electron.IpcMainInvokeEvent, id: unknown): Promise<RpcResult> => {
  const owner = typeof id === 'string' ? piSessions.get(id) : undefined;
  if (!owner || owner.window.webContents !== event.sender || owner.closing) return { ok: false, error: 'No active Pi session for this tab.' };
  const [entries, state] = await Promise.all([exportRpc(owner, 'get_entries'), exportRpc(owner, 'get_state')]);
  if (!entries.ok) return entries;
  if (!state.ok) return state;
  if (!isRecord(entries.data) || !Array.isArray(entries.data['entries']) || !isRecord(state.data)) return { ok: false, error: 'Invalid session data from Pi.' };
  const name = typeof state.data['sessionName'] === 'string' && state.data['sessionName'].trim() ? state.data['sessionName'] : typeof state.data['sessionId'] === 'string' ? state.data['sessionId'] : owner.id;
  const blocks = [`# ${name.replace(/[\r\n]+/g, ' ')}`];
  for (const entry of entries.data['entries']) {
    if (!isRecord(entry) || entry['type'] !== 'message' || !isRecord(entry['message'])) continue;
    const message = entry['message'];
    const role = message['role'];
    const label = role === 'user' ? 'You' : role === 'assistant' ? 'Pi' : role === 'toolResult' || role === 'tool' ? 'Tool' : '';
    if (label) { const text = markdownContent(message['content']); if (text) blocks.push(`## ${label}\n\n${text}`); }
  }
  try {
    if (owner.closing || owner.window.isDestroyed()) return { ok: false, error: 'The Pi session is shutting down.' };
    const forced = process.env.DESKTOP_TEST === '1' ? process.env.PI_FAKE_EXPORT_FILE : undefined;
    const safeName = Array.from(name, (character) => character.charCodeAt(0) < 32 ? '_' : character).join('').replace(/[<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').slice(0, 120) || owner.id;
    const selected = forced ? { canceled: false, filePath: forced } : await dialog.showSaveDialog(owner.window, { defaultPath: `${safeName}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (selected.canceled || !selected.filePath) return { ok: true, data: { cancelled: true } };
    if (owner.closing || owner.window.isDestroyed()) return { ok: false, error: 'The Pi session is shutting down.' };
    await writeFile(selected.filePath, `${blocks.join('\n\n')}\n`, 'utf8');
    return { ok: true, data: { cancelled: false, path: selected.filePath } };
  } catch (error) { return { ok: false, error: `Cannot export session: ${errorMessage(error)}` }; }
});

ipcMain.handle('pi:listSessions', (event: Electron.IpcMainInvokeEvent, id: unknown): { ok: true; data: { sessions: PiSessionSummary[] } } | { ok: false; error: string } => {
  const owner = typeof id === 'string' ? piSessions.get(id) : undefined;
  if (!owner || owner.window.webContents !== event.sender || owner.closing) return { ok: false, error: 'No active Pi session for this tab.' };
  try {
    const root = sessionDirectory();
    mkdirSync(root, { recursive: true });
    const sessions: PiSessionSummary[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jsonl')) continue;
      try {
        const file = validatedSessionPath(path.join(root, entry.name));
        const stat = lstatSync(file);
        let sessionId = entry.name.slice(0, -6);
        let name: string | undefined;
        // Bound synchronous parsing for large transcripts; metadata is optional.
        if (stat.size <= 1024 * 1024) for (const line of readFileSync(file, 'utf8').split('\n')) {
          try {
            const record: unknown = JSON.parse(line);
            if (!isRecord(record)) continue;
            if (record['type'] === 'session' && typeof record['id'] === 'string') sessionId = record['id'];
            if (record['type'] === 'session_info' && typeof record['name'] === 'string') name = record['name'];
          } catch { /* tolerate incomplete or malformed records */ }
        }
        sessions.push({ path: file, id: sessionId, ...(name !== undefined ? { name } : {}), mtime: stat.mtimeMs, size: stat.size });
      } catch { /* files may disappear during enumeration */ }
    }
    sessions.sort((a, b) => b.mtime - a.mtime);
    return { ok: true, data: { sessions } };
  } catch (error) { return { ok: false, error: `Cannot list sessions: ${errorMessage(error)}` }; }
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
  for (const session of piSessions.values()) closePiSession(session);
});
app.on('window-all-closed', (): void => { if (process.platform !== 'darwin') app.quit(); });
