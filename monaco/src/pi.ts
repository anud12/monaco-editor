/**
 * pi-gui renderer support: desktop-only Pi session lifecycle and transcript rendering.
 *
 * Each pi-gui tab owns one `PiConversation`, which subscribes to the preload bridge and
 * turns normalized Pi events into a plain-text transcript in a read-only Monaco model.
 * Browser builds never get a bridge, so the view is unavailable there.
 */
import type { PiBridge, PiEvent } from './pi-protocol';

declare global {
  interface Window { piGui?: PiBridge; }
}

export function isDesktopMode(): boolean {
  return __APP_MODE__ === 'desktop';
}

/** Returns the desktop preload bridge, or null in browser builds. */
export function getPiBridge(): PiBridge | null {
  const bridge: PiBridge | undefined = window.piGui;
  if (!bridge || typeof bridge.launch !== 'function' || typeof bridge.send !== 'function'
    || typeof bridge.close !== 'function' || typeof bridge.pickFolder !== 'function'
    || typeof bridge.onEvent !== 'function') {
    return null;
  }
  return bridge;
}

export type PiStatus = 'idle' | 'launching' | 'ready' | 'working' | 'error';

export const PI_STATUS_TEXT: Record<PiStatus, string> = {
  idle: 'No Pi session. Choose a working directory to start one.',
  launching: 'Starting Pi…',
  ready: 'Pi is ready.',
  working: 'Pi is working. Sending is disabled until it finishes.',
  error: 'The last Pi operation failed. See the output above.',
};

interface StreamBlock {
  kind: 'text' | 'thinking';
  index: number;
  parts: string[];
}

/**
 * Renders one Pi session transcript. Callers provide an append sink (the read-only output
 * model) and a status sink (the tab status strip). The transcript keeps committed lines and
 * in-flight streaming blocks; streaming deltas are replaced by the authoritative text from
 * `message-end`, so the displayed conversation always matches Pi's messages.
 */
export class PiConversation {
  status: PiStatus = 'idle';
  /** True between a submitted prompt and agent-settled / failure; used to gate sending. */
  working = false;

  private unsubscribe: (() => void) | null = null;
  private sessionId: string | null = null;
  private lines: string[] = [];
  private streams = new Map<string, StreamBlock>();

  constructor(
    private readonly appendLines: (lines: string[]) => void,
    private readonly setStatus: (text: string) => void,
    private readonly setTail: (tail: string | null) => void,
  ) {}

  /**
   * Announce (re)start of the session for the given working directory.
   * `fresh` clears the previous conversation so a directory change is unmistakable.
   */
  begin(directory: string, fresh: boolean): void {
    if (fresh) {
      this.lines = [];
      this.streams.clear();
      this.setTail(null);
      this.note(`New pi-gui session for ${directory}.`);
      this.note('The previous conversation was cleared; this tab now talks to a new Pi process.');
    } else {
      this.note(`pi-gui session for ${directory}.`);
    }
    this.status = 'launching';
    this.setStatus(PI_STATUS_TEXT.launching);
  }

  /** Mark the process as started and idle. */
  markReady(): void {
    this.status = 'ready';
    this.setStatus(PI_STATUS_TEXT.ready);
  }

  /** Optimistically mark the tab as running right after a prompt is accepted for sending. */
  markSubmitted(): void {
    this.working = true;
    this.status = 'working';
    this.setStatus(PI_STATUS_TEXT.working);
  }

  /** Echo a submitted prompt so it can never be silently lost. */
  noteUserPrompt(prompt: string): void {
    this.note(`You: ${prompt}`);
  }

  /** Subscribe to events for the given session, replacing any previous binding. */
  bind(bridge: PiBridge, sessionId: string): void {
    this.detach();
    this.sessionId = sessionId;
    this.unsubscribe = bridge.onEvent((message: { sessionId: string; event: PiEvent }): void => {
      if (message.sessionId !== this.sessionId) return;
      this.handle(message.event);
    });
  }

  detach(): void {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    this.sessionId = null;
  }

  private note(line: string): void {
    this.lines.push(line);
    this.appendLines([line]);
  }

  private fail(): void {
    this.working = false;
    this.status = 'error';
    this.setStatus(PI_STATUS_TEXT.error);
  }

  handle(event: PiEvent): void {
    switch (event.type) {
      case 'launch-failed':
        this.note(`Error: could not start Pi: ${event.error}`);
        this.fail();
        break;
      case 'exited': {
        const detail: string = `code ${event.code ?? 'n/a'}` + (event.signal ? `, signal ${event.signal}` : '');
        if (this.working) {
          this.note(`Error: Pi exited unexpectedly (${detail}) while a prompt was still running. The prompt was not completed.`);
        } else {
          this.note(`Note: Pi process exited (${detail}).`);
        }
        this.streams.clear();
        this.setTail(null);
        this.fail();
        break;
      }
      case 'prompt-accepted':
        if (event.disposition === 'handled') {
          this.note('Note: Pi handled the prompt without starting a run.');
          this.working = false;
          if (this.status !== 'error') this.markReady();
        } else {
          this.markSubmitted();
        }
        break;
      case 'prompt-rejected':
        this.note(`Error: Pi rejected the prompt: ${event.error}`);
        this.fail();
        break;
      case 'assistant-delta': {
        const key: string = `${event.kind}:${event.index}`;
        const block: StreamBlock | undefined = this.streams.get(key);
        if (block) block.parts.push(event.delta);
        else this.streams.set(key, { kind: event.kind, index: event.index, parts: [event.delta] });
        if (event.kind === 'text') {
          const text: string = [...this.streams.values()].filter((item: StreamBlock): boolean => item.kind === 'text').map((item: StreamBlock): string => item.parts.join('')).join('\n');
          this.setTail(text ? `Pi: ${text}` : null);
        }
        break;
      }
      case 'message-end': {
        if (event.role === 'user') break; // user prompts are echoed locally on submit
        if (event.role === 'assistant') {
          // Replace streamed text blocks with the authoritative final message.
          let streamed: string | null = null;
          for (const [key, block] of this.streams) {
            if (block.kind === 'thinking') continue;
            const text: string = block.parts.join('');
            streamed = streamed === null ? text : `${streamed}\n${text}`;
            this.streams.delete(key);
          }
          this.streams.clear();
          this.setTail(null);
          const text: string = event.text || streamed || '';
          if (text) this.note(`Pi: ${text}`);
        } else if (event.text) {
          this.note(`${event.role}: ${event.text}`);
        }
        break;
      }
      case 'tool-start': {
        const args: string = event.args.length > 200 ? `${event.args.slice(0, 200)}…` : event.args;
        this.note(`Tool: ${event.toolName}${args ? ` ${args}` : ''}`);
        break;
      }
      case 'tool-end':
        this.note(`Tool: ${event.toolName} finished${event.isError ? ' with an error' : ''}.`);
        break;
      case 'agent-started':
        break;
      case 'agent-settled':
        this.working = false;
        if (event.aborted) this.note('Note: the run was aborted.');
        this.markReady();
        break;
      case 'error':
        this.note(`Error: ${event.message}`);
        break;
      case 'extension-ui': {
        const detail: string = event.message ? `: ${event.message}` : '';
        const suffix: string = event.interactive
          ? ' (interactive request cancelled — pi-gui cannot answer extension dialogs)'
          : '';
        this.note(`Extension ${event.method}${detail}${suffix}.`);
        break;
      }
    }
  }
}
