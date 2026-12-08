/**
 * Wire protocol between the renderer and the Electron main process for pi-gui sessions.
 *
 * The main process owns the `pi --mode rpc` child process (strict JSONL over stdin/stdout)
 * and normalizes protocol records into the `PiEvent` values delivered through the preload
 * bridge. Credentials and paths never leave the main process; the renderer only receives
 * display-oriented events and a session id.
 */

/** Prompt accepted by Pi. "started" runs until agent-settled; "handled" means no run started. */
export type PromptDisposition = 'started' | 'queued' | 'handled';

/** Streaming assistant content block kind. */
export type AssistantDeltaKind = 'text' | 'thinking';

/** Normalized events delivered to the renderer for one pi-gui session. */
export type PiEvent =
  | { type: 'launch-failed'; error: string }
  | { type: 'exited'; code: number | null; signal: string | null }
  | { type: 'prompt-accepted'; prompt: string; disposition: PromptDisposition }
  | { type: 'prompt-rejected'; prompt: string; error: string }
  | { type: 'assistant-delta'; index: number; kind: AssistantDeltaKind; delta: string }
  | { type: 'message-end'; role: string; text: string }
  | { type: 'tool-start'; toolName: string; args: string }
  | { type: 'tool-end'; toolName: string; isError: boolean }
  | { type: 'agent-started' }
  | { type: 'agent-settled'; aborted: boolean }
  | { type: 'error'; message: string }
  | { type: 'extension-ui'; method: string; message: string | null; interactive: boolean };

/** Envelope so the renderer can route events to the owning tab. */
export interface PiEventMessage {
  sessionId: string;
  event: PiEvent;
}

/** Result of asking the main process to start a Pi RPC process. */
export type PiLaunchResult = { ok: true; id: string } | { ok: false; error: string };

/** Result of asking the main process to submit a prompt. */
export type PiSendResult = { ok: true } | { ok: false; error: string };

/** Bridge exposed by the desktop preload script as `window.piGui`. */
export interface PiBridge {
  /** Start a new Pi RPC session rooted at the given working directory. */
  launch(directory: string): Promise<PiLaunchResult>;
  /** Submit a prompt to an active session. */
  send(sessionId: string, prompt: string): Promise<PiSendResult>;
  /** Request an orderly shutdown of a session; safe to call for unknown ids. */
  close(sessionId: string): Promise<{ ok: boolean }>;
  /** Native folder picker; resolves to null when the user cancels. */
  pickFolder(): Promise<string | null>;
  /** Subscribe to session events; returns an unsubscribe function. */
  onEvent(listener: (message: PiEventMessage) => void): () => void;
}
