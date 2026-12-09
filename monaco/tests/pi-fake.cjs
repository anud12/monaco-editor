'use strict';
const fs = require('node:fs');
const path = require('node:path');
let sessionId = 'fake-session', sessionName, messages = [], entries = [], serial = 0, failHistory = false;
let cancelNextSwitch = process.env.PI_FAKE_CANCEL_NEXT_SWITCH === '1';
if (process.env.PI_FAKE_SESSION_DIR) {
  fs.mkdirSync(process.env.PI_FAKE_SESSION_DIR, { recursive: true });
  for (const [id, name] of [['named-fixture', 'Named fixture'], ['unnamed-fixture', undefined]]) {
    fs.writeFileSync(path.join(process.env.PI_FAKE_SESSION_DIR, `${id}.jsonl`), `${JSON.stringify({ type: 'session', id })}
${name ? `${JSON.stringify({ type: 'session_info', name })}
` : ''}`);
  }
}
function append(message) { messages.push(message); const entry = { type: 'message', id: `entry-${++serial}`, message }; entries.push(entry); emit({ type: 'entry_appended', entry }); }
let buffer = '';
const dialogs = new Map();
let dialogSerial = 0;
let streaming = false;
let timer;
let steering = [];
let followUp = [];
let runs = 0;
let compacted = false;
let modelIndex = 0;
let thinking = 'medium';
const models = ['alpha', 'beta'].map((id) => ({ id, name: id, api: 'fake', provider: 'fake', baseUrl: '', reasoning: true, input: ['text'], contextWindow: 1000, maxTokens: 100, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }));
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const response = (record, data) => emit({ id: record.id, type: 'response', command: record.type, success: true, ...(data === undefined ? {} : { data }) });
const queue = () => emit({ type: 'queue_update', steering, followUp });
function settled() {
  streaming = false; runs++;
  emit({ type: 'turn_end' }); emit({ type: 'agent_end' }); emit({ type: 'agent_settled', aborted: false });
  const next = followUp.shift();
  if (next !== undefined) { queue(); start(next); }
}
function finish(prompt, answer) {
  const text = answer === undefined ? `Echo: ${prompt} cwd: ${process.cwd()}` : answer;
  emit({ type: 'turn_start' });
  emit({ type: 'message_start', message: { role: 'user', content: prompt } });
  emit({ type: 'message_end', message: { role: 'user', content: prompt } });
  emit({ type: 'message_start', message: { role: 'assistant' } });
  for (const delta of [text]) emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta } });
  emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } });
  append({ role: 'user', content: prompt }); append({ role: 'assistant', content: [{ type: 'text', text }] });
  settled();
}
function start(prompt) {
  streaming = true; emit({ type: 'agent_start' });
  if (prompt.startsWith('CRASH:')) { process.stdout.write('', () => process.exit(3)); return; }
  if (prompt.startsWith('HANG:')) return;
  if (prompt.startsWith('SLOW:')) {
    emit({ type: 'turn_start' }); emit({ type: 'message_start', message: { role: 'assistant' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Partial response' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'private thinking' } });
    timer = setTimeout(() => { const text = `Echo: ${prompt} cwd: ${process.cwd()}`; emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } }); append({ role: 'user', content: prompt }); append({ role: 'assistant', content: [{ type: 'text', text }] }); settled(); }, prompt.startsWith('SLOW: QUEUE') ? 5000 : 1500); return;
  }
  if (prompt.startsWith('UI:')) {
    const run = { prompt, answers: [], pending: prompt.startsWith('UI:BLOCK') ? 2 : 1 };
    const request = () => { const id = `ui-${++dialogSerial}`; dialogs.set(id, run); emit({ type: 'extension_ui_request', id, method: 'select', title: 'Allow dangerous command?', options: ['Allow', 'Deny'] }); };
    request(); if (run.pending === 2) request(); return;
  }
  if (prompt.startsWith('THINK:')) {
    emit({ type: 'message_start', message: { role: 'assistant' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'private thinking ' + 'T'.repeat(800) } });
    timer = setTimeout(() => { emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'T'.repeat(800) } }); finish(prompt); }, 500); return;
  }
  if (prompt.startsWith('RETRY:')) { emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'temporary failure' }); emit({ type: 'auto_retry_end', success: true, attempt: 2 }); }
  compacted = prompt.startsWith('COMPACT:');
  if (compacted) { emit({ type: 'compaction_start', reason: 'threshold' }); emit({ type: 'compaction_end', reason: 'threshold', result: { summary: 'summary', tokensBefore: 100, estimatedTokensAfter: 20 }, aborted: false, willRetry: false }); }
  if (prompt.startsWith('SCROLL:')) {
    emit({ type: 'message_start', message: { role: 'assistant' } });
    let step = 0;
    const update = () => {
      step++;
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: `\nSCROLL STEP ${step}\n${('line of streaming text\n').repeat(30)}` } });
      if (step < 6) timer = setTimeout(update, 1500);
      else { append({ role: 'user', content: prompt }); settled(); }
    };
    update(); return;
  }
  if (prompt.startsWith('PARTIAL:')) {
    emit({ type: 'tool_execution_start', toolCallId: 'partial-1', toolName: 'fake', args: {} });
    timer = setTimeout(() => {
      emit({ type: 'tool_execution_update', toolCallId: 'partial-1', toolName: 'fake', partialResult: { content: [{ type: 'text', text: 'updated progress' }] } });
      timer = setTimeout(() => { emit({ type: 'tool_execution_end', toolCallId: 'partial-1', toolName: 'fake', isError: false, result: { content: [{ type: 'text', text: 'complete' }] } }); finish(prompt); }, 1000);
    }, 1000); return;
  }
  if (prompt.startsWith('TOOLS:')) {
    for (const [toolCallId, toolName, isError] of [['tool-1', 'bash', false], ['tool-2', 'fake', true]]) {
      const args = { command: 'example' };
      emit({ type: 'tool_execution_start', toolCallId, toolName, args });
      emit({ type: 'tool_execution_update', toolCallId, toolName, args, partialResult: { content: [{ type: 'text', text: 'progress' }] } });
      if (toolName === 'bash') emit({ type: 'bash_execution_update', id: 'bash-1', delta: 'bash progress' });
      emit({ type: 'tool_execution_end', toolCallId, toolName, isError, result: { content: [{ type: 'text', text: 'result ' + 'R'.repeat(3000) }] } });
    }
  }
  if (prompt.startsWith('BASH:')) { emit({ type: 'bash_execution_update', id: 'bash-1', delta: 'first ' }); emit({ type: 'bash_execution_update', id: 'bash-1', delta: 'second' }); }
  finish(prompt);
}
function handle(record) {
  if (record.type === 'extension_ui_response') { const run = dialogs.get(record.id); if (run === undefined) return; dialogs.delete(record.id); run.answers.push(record.cancelled ? 'Cancelled dialog.' : `Answered: ${record.value ?? (record.confirmed ? 'Yes' : 'No')}`); if (--run.pending === 0) finish(run.prompt, run.answers.join('; ')); return; }
  if (record.type === 'prompt') { if (record.message.startsWith('REJECT:')) { emit({ id: record.id, type: 'response', command: 'prompt', success: false, error: 'The model provider rejected the request.' }); return; } response(record, { disposition: 'started' }); start(record.message); return; }
  if (record.type === 'abort') { clearTimeout(timer); streaming = false; emit({ type: 'agent_settled', aborted: true }); response(record); return; }
  if (record.type === 'steer' || record.type === 'follow_up') { (record.type === 'steer' ? steering : followUp).push(record.message); response(record, { disposition: 'queued' }); queue(); if (!streaming && record.type === 'follow_up') { const next = followUp.shift(); queue(); start(next); } return; }
  if (record.type === 'clear_queue') { const data = { steering, followUp }; steering = []; followUp = []; response(record, data); queue(); return; }
  if (record.type === 'get_commands') { setTimeout(() => response(record, { commands: [{ name: 'review', description: 'Review changes', source: 'extension' }, { name: 'inspect', description: 'Inspect code', source: 'extension' }, { name: 'deploy', description: 'Deploy skill', source: 'skill' }, { name: 'plan', description: 'Plan template', source: 'prompt' }] }), Number(process.env.PI_FAKE_COMMAND_DELAY || 0)); return; }
  if (record.type === 'get_messages') { if (failHistory) { failHistory = false; emit({ id: record.id, type: 'response', command: record.type, success: false, error: 'History unavailable' }); } else response(record, { messages }); return; }
  if (record.type === 'get_entries') { response(record, { entries, leafId: entries.at(-1)?.id || null }); return; }
  if (record.type === 'get_last_assistant_text') { const last = [...messages].reverse().find(m => m.role === 'assistant'); response(record, { text: last?.content?.[0]?.text || null }); return; }
  if (record.type === 'get_fork_messages') { response(record, { messages: entries.filter(e => e.message.role === 'user').map(e => ({ entryId: e.id, text: e.message.content })) }); return; }
  if (record.type === 'set_session_name') { sessionName = record.name; response(record); emit({ type: 'session_info_changed', name: sessionName }); return; }
  if (record.type === 'new_session' || record.type === 'switch_session' || record.type === 'fork' || record.type === 'clone') {
    if (record.type === 'switch_session' && cancelNextSwitch) { cancelNextSwitch = false; response(record, { cancelled: true }); return; }
    if (record.type === 'new_session') { messages = []; entries = []; sessionName = undefined; }
    if (record.type === 'switch_session') { sessionName = record.sessionPath.includes('named-fixture') && !record.sessionPath.includes('unnamed-fixture') ? 'Named fixture' : undefined; messages = []; entries = []; append({ role: 'user', content: 'Fixture first question' }); append({ role: 'assistant', content: [{ type: 'text', text: 'Fixture answer' }] }); append({ role: 'user', content: 'Fixture second question' }); }
    if (record.type === 'fork') { const index = entries.findIndex(e => e.id === record.entryId); if (index >= 0) { entries = entries.slice(0, index); messages = entries.map(e => e.message); } }
    sessionId = `fake-${++serial}`; if (process.env.PI_FAKE_FAIL_HISTORY === record.type) failHistory = true;
    response(record, { cancelled: false, ...(record.type === 'fork' ? { text: '' } : {}) }); emit({ type: 'session_info_changed', name: sessionName }); return;
  }
  if (record.type === 'get_state') { response(record, { model: models[modelIndex], thinkingLevel: thinking, isStreaming: streaming, isCompacting: false, steeringMode: 'all', followUpMode: 'one-at-a-time', sessionId, sessionName, autoCompactionEnabled: true, messageCount: messages.length, pendingMessageCount: steering.length + followUp.length }); return; }
  if (record.type === 'get_session_stats') { response(record, { sessionId: 'fake-session', userMessages: runs, assistantMessages: runs, toolCalls: 0, toolResults: 0, totalMessages: runs * 2, tokens: { input: runs * 10, output: runs * 5, cacheRead: 0, cacheWrite: 0, total: runs * 15 }, cost: runs * 0.01, contextUsage: compacted ? null : { tokens: runs * 15, contextWindow: 1000, percent: runs } }); return; }
  if (record.type === 'get_available_models') { response(record, { models }); return; }
  if (record.type === 'set_model') { const index = models.findIndex((model) => model.provider === record.provider && model.id === record.modelId); if (index < 0) { emit({ id: record.id, type: 'response', command: record.type, success: false, error: 'Model not found' }); return; } modelIndex = index; response(record, models[modelIndex]); return; }
  if (record.type === 'cycle_model') { modelIndex = (modelIndex + 1) % models.length; response(record, { model: models[modelIndex], thinkingLevel: thinking, isScoped: false }); return; }
  if (record.type === 'get_available_thinking_levels') { response(record, { levels: ['off', 'low', 'medium', 'high'] }); return; }
  if (record.type === 'set_thinking_level') { thinking = record.level; response(record); emit({ type: 'thinking_level_changed', level: thinking }); return; }
  if (record.type === 'cycle_thinking_level') { thinking = thinking === 'high' ? 'off' : 'high'; response(record, { level: thinking }); emit({ type: 'thinking_level_changed', level: thinking }); }
}
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8'); let index;
  while ((index = buffer.indexOf('\n')) >= 0) { let line = buffer.slice(0, index); buffer = buffer.slice(index + 1); if (line.endsWith('\r')) line = line.slice(0, -1); try { handle(JSON.parse(line)); } catch { /* Ignore malformed input. */ } }
});
process.stdin.on('end', () => process.exit(0));
