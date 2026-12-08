'use strict';
let buffer = '';
let cancelled = false;
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
function finish(prompt) {
  const text = `Echo: ${prompt} cwd: ${process.cwd()}`;
  emit({ type: 'turn_start' });
  emit({ type: 'message_start', message: { role: 'user', content: prompt } });
  emit({ type: 'message_end', message: { role: 'user', content: prompt } });
  emit({ type: 'message_start', message: { role: 'assistant' } });
  for (const delta of [`Echo: ${prompt} `, '', `cwd: ${process.cwd()}`]) emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta } });
  emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' } });
  emit({ type: 'turn_end' });
  emit({ type: 'agent_end' });
  emit({ type: 'agent_settled', aborted: false });
}
function handle(record) {
  if (record.type === 'extension_ui_response') { cancelled = record.id === 'ui-1' && record.cancelled === true; return; }
  if (record.type !== 'prompt') return;
  const prompt = record.message;
  if (prompt.startsWith('REJECT:')) { emit({ id: record.id, type: 'response', command: 'prompt', success: false, error: 'The model provider rejected the request.' }); return; }
  emit({ id: record.id, type: 'response', command: 'prompt', success: true, data: { disposition: 'started' } });
  emit({ type: 'agent_start' });
  if (prompt.startsWith('CRASH:')) { process.stdout.write('', () => process.exit(3)); return; }
  if (prompt.startsWith('HANG:')) return;
  if (prompt.startsWith('SLOW:')) {
    emit({ type: 'message_start', message: { role: 'assistant' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Partial response' } });
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 1, delta: 'private thinking' } });
    setTimeout(() => {
      emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `Echo: ${prompt} cwd: ${process.cwd()}` }], stopReason: 'stop' } });
      emit({ type: 'turn_end' }); emit({ type: 'agent_end' }); emit({ type: 'agent_settled', aborted: false });
    }, 1500);
    return;
  }
  if (prompt.startsWith('UI:')) {
    emit({ type: 'extension_ui_request', id: 'ui-1', method: 'confirm', title: 'Allow dangerous command?' });
    setTimeout(() => { emit({ type: 'extension_ui_request', id: 'ui-2', method: 'notify', message: 'Command blocked by user' }); void cancelled; finish(prompt); }, 300);
    return;
  }
  finish(prompt);
}
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    let line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    try { handle(JSON.parse(line)); } catch { /* Ignore malformed input. */ }
  }
});
process.stdin.on('end', () => process.exit(0));
