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

export type PiExtensionRequest =
  | { requestId: string; method: 'select'; title: string; options: string[]; timeout?: number }
  | { requestId: string; method: 'confirm'; title: string; message: string; timeout?: number }
  | { requestId: string; method: 'input'; title: string; placeholder?: string }
  | { requestId: string; method: 'editor'; title: string; prefill?: string };
export type PiExtensionResponse = { cancelled: true } | { value: string } | { confirmed: boolean };
export type PiExportResult = { cancelled: true } | { cancelled: false; path: string };

/** Normalized events delivered to the renderer for one pi-gui session. */
export type PiEvent =
  | { type: 'queue-update'; steering: string[]; followUp: string[] }
  | { type: 'turn-start' | 'turn-end' }
  | { type: 'tool-update'; toolCallId: string; toolName: string; partialResult: string }
  | { type: 'retry-start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'retry-end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'compaction-start'; reason: string }
  | { type: 'compaction-end'; reason: string; aborted: boolean; willRetry: boolean; summary?: string; tokensBefore?: number; estimatedTokensAfter?: number; errorMessage?: string }
  | { type: 'bash-update'; id: string; delta: string }
  | { type: 'thinking-level-changed'; level: ThinkingLevel }
  | { type: 'session-info-changed'; name?: string }
  | { type: 'entry-appended'; entry: Record<string, unknown> }
  | { type: 'launch-failed'; error: string }
  | { type: 'exited'; code: number | null; signal: string | null }
  | { type: 'prompt-accepted'; prompt: string; disposition: PromptDisposition }
  | { type: 'prompt-rejected'; prompt: string; error: string }
  | { type: 'assistant-delta'; index: number; kind: AssistantDeltaKind; delta: string }
  | { type: 'message-end'; role: string; text: string }
  | { type: 'tool-start'; toolCallId: string; toolName: string; args: string }
  | { type: 'tool-end'; toolCallId: string; toolName: string; isError: boolean; result: string }
  | { type: 'thinking-end'; index: number; content: string }
  | { type: 'extension-ui-request'; request: PiExtensionRequest }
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

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type PiResult<T> = { ok: true; data: T } | { ok: false; error: string };
export interface PiModel {
  id: string; name: string; api: string; provider: string; baseUrl: string; reasoning: boolean;
  input: string[]; contextWindow: number; maxTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}
export interface PiState {
  model?: PiModel; thinkingLevel: ThinkingLevel; isStreaming: boolean; isCompacting: boolean;
  steeringMode: string; followUpMode: string; sessionFile?: string; sessionId: string; sessionName?: string;
  autoCompactionEnabled: boolean; messageCount: number; pendingMessageCount: number;
}
export interface PiStats {
  sessionFile?: string; sessionId: string; userMessages: number; assistantMessages: number;
  toolCalls: number; toolResults: number; totalMessages: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number; contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null } | null;
}
export interface PiQueue { steering: string[]; followUp: string[] }
export type PiAccepted = { disposition: 'queued' | 'handled' };
export interface PiSessionSummary { path: string; id: string; name?: string; mtime: number; size: number }
export interface PiCommand { name: string; description?: string; source: 'extension' | 'prompt' | 'skill'; sourceInfo?: Record<string, unknown> }
export interface PiCancellation { cancelled: boolean }
export interface PiForkResult extends PiCancellation { text: string }
export interface PiForkMessage { entryId: string; text: string }
export interface PiEntries { entries: Record<string, unknown>[]; leafId: string | null }

/** Bridge exposed by the desktop preload script as `window.piGui`. */
export interface PiBridge {
  /** Start a new Pi RPC session rooted at the given working directory. */
  launch(directory: string): Promise<PiLaunchResult>;
  /** Submit a prompt to an active session. */
  send(sessionId: string, prompt: string): Promise<PiSendResult>;
  abort(sessionId: string): Promise<PiResult<undefined>>;
  steer(sessionId: string, message: string): Promise<PiResult<PiAccepted>>;
  followUp(sessionId: string, message: string): Promise<PiResult<PiAccepted>>;
  clearQueue(sessionId: string): Promise<PiResult<PiQueue>>;
  getState(sessionId: string): Promise<PiResult<PiState>>;
  getStats(sessionId: string): Promise<PiResult<PiStats>>;
  getModels(sessionId: string): Promise<PiResult<{ models: PiModel[] }>>;
  setModel(sessionId: string, provider: string, modelId: string): Promise<PiResult<PiModel>>;
  cycleModel(sessionId: string): Promise<PiResult<{ model: PiModel; thinkingLevel: ThinkingLevel; isScoped: boolean } | null>>;
  getThinkingLevels(sessionId: string): Promise<PiResult<{ levels: ThinkingLevel[] }>>;
  setThinkingLevel(sessionId: string, level: ThinkingLevel): Promise<PiResult<undefined>>;
  cycleThinkingLevel(sessionId: string): Promise<PiResult<{ level: ThinkingLevel } | null>>;
  newSession(sessionId: string): Promise<PiResult<PiCancellation>>;
  switchSession(sessionId: string, sessionPath: string): Promise<PiResult<PiCancellation>>;
  fork(sessionId: string, entryId: string): Promise<PiResult<PiForkResult>>;
  clone(sessionId: string): Promise<PiResult<PiCancellation>>;
  getForkMessages(sessionId: string): Promise<PiResult<{ messages: PiForkMessage[] }>>;
  getMessages(sessionId: string): Promise<PiResult<{ messages: Record<string, unknown>[] }>>;
  getEntries(sessionId: string, since?: string): Promise<PiResult<PiEntries>>;
  setSessionName(sessionId: string, name: string): Promise<PiResult<undefined>>;
  listSessions(sessionId: string): Promise<PiResult<{ sessions: PiSessionSummary[] }>>;
  getCommands(sessionId: string): Promise<PiResult<{ commands: PiCommand[] }>>;
  extensionResponse(sessionId: string, requestId: string, response: PiExtensionResponse): Promise<PiResult<undefined>>;
  export(sessionId: string): Promise<PiResult<PiExportResult>>;
  /** Request an orderly shutdown of a session; safe to call for unknown ids. */
  close(sessionId: string): Promise<{ ok: boolean }>;
  /** Native folder picker; resolves to null when the user cancels. */
  pickFolder(): Promise<string | null>;
  /** Subscribe to session events; returns an unsubscribe function. */
  onEvent(listener: (message: PiEventMessage) => void): () => void;
}
