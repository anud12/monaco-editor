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

export type PiStatus = 'idle' | 'launching' | 'ready' | 'working' | 'stopping' | 'error';

export const PI_STATUS_TEXT: Record<PiStatus, string> = {
  idle: 'No Pi session. Choose a working directory to start one.',
  launching: 'Starting Pi…',
  ready: 'Pi is ready.',
  working: 'Pi is working. Sending is disabled until it finishes.',
  stopping: 'stopping�',
  error: 'The last Pi operation failed. See the output above.',
};

export type TranscriptBlockKind = 'note' | 'user' | 'thinking' | 'tool' | 'reply';
export interface TranscriptBlock { kind: TranscriptBlockKind; id?: string; lines: string[]; }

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
  aborting = false;
  steering: string[] = [];
  followUp: string[] = [];

  private unsubscribe: (() => void) | null = null;
  private sessionId: string | null = null;
  private blocks: TranscriptBlock[] = [];
  private blockIndexes = new Map<string, number>();
  private thinkingVisible = false;
  get showThinking(): boolean { return this.thinkingVisible; }
  set showThinking(value: boolean) {
    if (this.thinkingVisible === value) return;
    this.thinkingVisible = value;
    this.refresh();
  }
  private thinkingSize = 0;
  private streams = new Map<string, StreamBlock>();

  constructor(
    private readonly appendLines: (lines: string[]) => void,
    private readonly setStatus: (text: string) => void,
    private readonly setTail: (tail: string | null) => void,
    private readonly replaceLines?: (lines: string[]) => void,
    private readonly onChange?: (event: PiEvent) => void,
  ) {}

  /**
   * Announce (re)start of the session for the given working directory.
   * `fresh` clears the previous conversation so a directory change is unmistakable.
   */
  begin(directory: string, fresh: boolean): void {
    if (fresh) {
      this.blocks = [];
      this.streams.clear();
      this.blockIndexes.clear();
      this.thinkingSize = 0;
      this.setTail(null);
      this.refresh();
      this.note(`New pi-gui session for ${directory}.`);
      this.note('The previous conversation was cleared; this tab now talks to a new Pi process.');
    } else {
      this.note(`pi-gui session for ${directory}.`);
    }
    this.working = false; this.aborting = false; this.steering = []; this.followUp = [];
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
    this.addBlock('user', `You: ${prompt}`);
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

  private flattened(): { lines: string[]; kinds: TranscriptBlockKind[] } {
    const lines: string[] = [];
    const kinds: TranscriptBlockKind[] = [];
    for (const block of this.blocks) {
      if (block.kind === 'thinking' && !this.showThinking) continue;
      if (lines.length && block.kind !== 'note') { lines.push(''); kinds.push(block.kind); }
      for (const line of block.lines) { lines.push(line); kinds.push(block.kind); }
    }
    return { lines, kinds };
  }

  renderLines(): string[] { return this.flattened().lines; }
  lineKinds(lines: string[]): TranscriptBlockKind[] { return this.flattened().kinds.slice(0, lines.length); }

  setBlocks(lines: string[]): void {
    this.blocks = lines.map((line): TranscriptBlock => ({
      kind: line.startsWith('You: ') ? 'user' : line.startsWith('Pi: ') ? 'reply' : 'note',
      lines: line.split('\n'),
    }));
    this.blockIndexes.clear();
    this.streams.clear();
    this.thinkingSize = 0;
    this.setTail(null);
    this.refresh();
  }

  private refresh(): void { this.replaceLines?.(this.renderLines()); }

  private addBlock(kind: TranscriptBlockKind, text: string): void {
    const before = this.renderLines().length;
    this.blocks.push({ kind, lines: text.split('\n') });
    const rendered = this.renderLines();
    if (rendered.length > before) this.appendLines(rendered.slice(before));
  }

  note(line: string): void { this.addBlock('note', line); }

  markStopping(): void {
    this.aborting = true; this.status = 'stopping'; this.setStatus(PI_STATUS_TEXT.stopping);
  }

  finishStopping(): void {
    this.aborting = false;
    if (this.working) { this.status = 'working'; this.setStatus(PI_STATUS_TEXT.working); }
    else this.markReady();
  }

  private tool(id: string, name: string, args?: string, status?: string, result?: string): void {
    const key = `tool:${id}`;
    let index = this.blockIndexes.get(key);
    if (index === undefined) {
      index = this.blocks.length;
      this.blockIndexes.set(key, index);
      this.blocks.push({ kind: 'tool', id: key, lines: [`▶ ${name}`, 'running'] });
    }
    const block = this.blocks[index];
    const header = args === undefined ? block.lines[0] : `▶ ${name}${args ? ` ${args.slice(0, 120)}` : ''}`;
    const output = result === undefined ? block.lines.slice(2) : result.slice(0, 2048).split('\n');
    block.lines = [header, status ?? block.lines[1], ...output];
    this.refresh();
  }

  private fail(): void {
    this.aborting = false;
    this.working = false;
    this.status = 'error';
    this.setStatus(PI_STATUS_TEXT.error);
  }

  handle(event: PiEvent): void {
    switch (event.type) {
      case 'queue-update': this.steering = [...event.steering]; this.followUp = [...event.followUp]; break;
      case 'retry-start': this.note(`Retry ${event.attempt}/${event.maxAttempts}: ${event.errorMessage}`); break;
      case 'retry-end': this.note(`Retry ${event.success ? 'succeeded' : 'failed'} (attempt ${event.attempt})${event.finalError ? `: ${event.finalError}` : ''}`); break;
      case 'compaction-start': this.note(`Compaction started: ${event.reason}`); break;
      case 'compaction-end': this.note(`Compaction ${event.aborted ? 'aborted' : event.errorMessage ? 'failed' : 'finished'}: ${event.reason}${event.summary ? ` � ${event.summary}` : ''}${event.tokensBefore !== undefined ? ` � ${event.tokensBefore} tokens before` : ''}${event.estimatedTokensAfter !== undefined ? ` � ${event.estimatedTokensAfter} tokens after` : ''}${event.errorMessage ? ` � ${event.errorMessage}` : ''}${event.willRetry ? ' � will retry' : ''}`); break;
      case 'tool-update': this.tool(event.toolCallId, event.toolName, undefined, undefined, event.partialResult); break;
      case 'bash-update': {
        const active = [...this.blocks].reverse().find((block) => block.kind === 'tool' && block.lines[0].startsWith('▶ bash') && block.lines[1] === 'running');
        const id = active?.id?.slice(5) ?? event.id;
        const index = this.blockIndexes.get(`tool:${id}`);
        const previous = index === undefined ? '' : this.blocks[index].lines.slice(2).join('\n');
        this.tool(id, 'bash', undefined, undefined, (previous + event.delta).slice(-2048)); break;
      }
      case 'thinking-level-changed': this.note(`Thinking level: ${event.level}`); break;
      case 'session-info-changed': this.note(`Session: ${event.name ?? '(unnamed)'}`); break;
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
        if (event.kind === 'thinking') {
          if (this.thinkingSize < 1024) {
            const text = event.delta.slice(0, 1024 - this.thinkingSize);
            this.thinkingSize += text.length;
            if (text) this.addBlock('thinking', `Thinking: ${text}`);
          }
          break;
        }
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
          this.thinkingSize = 0;
          this.setTail(null);
          const text: string = event.text || streamed || '';
          if (text) this.addBlock('reply', `Pi: ${text}`);
        } else if (event.text) {
          this.note(`${event.role}: ${event.text}`);
        }
        break;
      }
      case 'tool-start': this.tool(event.toolCallId, event.toolName, event.args, 'running'); break;
      case 'tool-end': this.tool(event.toolCallId, event.toolName, undefined, event.isError ? 'error' : 'done', event.result); break;
      case 'agent-started':
        break;
      case 'agent-settled':
        this.working = false;
        this.aborting = false;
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
    this.onChange?.(event);
  }
}
