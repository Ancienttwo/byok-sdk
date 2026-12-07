#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const log = (fact) => appendFileSync(process.env.FAKE_CURSOR_LOG, `${JSON.stringify(fact)}\n`);
log({
  argv,
  pid: process.pid,
  environmentNames: Object.keys(process.env),
  credentialNames: Object.keys(process.env).filter(name => /^CURSOR_/i.test(name)),
  cursorDirs: Object.fromEntries(Object.entries(process.env).filter(([name]) => /^CURSOR_(?:CONFIG|DATA)_DIR$/i.test(name))),
  cwd: process.cwd(),
});
const invocation = argv.join(' ');
if (invocation === '--version') {
  console.log(process.env.FAKE_CURSOR_VERSION ?? '2026.09.18-9a7762b');
  process.exit(0);
}
if (invocation === 'acp --help') {
  console.log('Cursor Agent ACP');
  process.exit(process.env.FAKE_CURSOR_NO_ACP ? 1 : 0);
}
if (invocation === 'status --format json') {
  console.log(process.env.FAKE_CURSOR_STATUS ?? '{"status":"authenticated","isAuthenticated":true}');
  process.exit(process.env.FAKE_CURSOR_STATUS_EXIT ? 1 : 0);
}
if (invocation !== '--force acp') process.exit(64);

const sessionId = 'cursor-fixture-session';
let model = 'default';
let effort = 'medium';
const effortOption = () => ({ id: 'reasoning_effort', name: 'Effort', category: 'thought_level', type: 'select',
  currentValue: effort, options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'extra-high', name: 'Extra High' }] });
const configOptions = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
  options: ['default', 'fixture-model'].map(value => ({ value, name: value })) }, effortOption()];
const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const result = (id, value = {}) => send({ id, result: value });
const error = (id, code, message) => send({ id, error: { code, message } });
const update = value => send({ method: 'session/update', params: { sessionId, update: value } });
const text = (value, kind = 'agent_message_chunk') => update({ sessionUpdate: kind, content: { type: 'text', text: value } });
const pending = new Map();
let reverse = 0;
let active;
function ask(method, params) {
  return new Promise(resolve => {
    const id = `cursor-request-${++reverse}`;
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

async function prompt({ id, params }) {
  const instruction = params.prompt.find(block => block.type === 'text').text;
  active = id;
  text('working', 'agent_thought_chunk');
  if (instruction.startsWith('Reply with exactly BYOK_CURSOR_QUALIFICATION_OK.')) {
    text('BYOK_CURSOR_QUALIFICATION_OK');
    result(id, { stopReason: 'end_turn' });
    active = undefined;
    return;
  }
  text('hello ');
  if (instruction.startsWith('Use your shell tool to run this exact command in the current workspace')) {
    const child = spawn(process.execPath, ['-e', "require('node:fs').writeFileSync('cursor-qualification.pid',String(process.pid));setTimeout(()=>{},30000)"], { stdio: 'ignore' });
    log({ descendant: child.pid });
    return;
  }
  const qualificationQuestion = instruction.startsWith('Invoke your native ask_question tool now');
  const qualificationScenario = qualificationQuestion ? process.env.FAKE_CURSOR_LIVE_QUESTION : undefined;
  const permissionOnly = qualificationScenario === 'permission-only';
  if (permissionOnly) process.stderr.write(process.env.FAKE_CURSOR_STATUS);
  if (instruction === 'exit') process.exit(7);
  if (instruction === 'tree' || instruction === 'detached-tree') {
    const detached = instruction === 'detached-tree';
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { stdio: 'ignore', detached });
    log({ descendant: child.pid });
    if (!detached) return;
    child.unref();
  }
  if (instruction === 'wait') return;
  if (instruction === 'extensions') {
    const names = ['cursor/update_todos', 'cursor/task', 'cursor/generate_image'];
    const replies = await Promise.all(names.map(method => ask(method, { sessionId })));
    log({ extensionReplies: replies.map(reply => reply.result) });
    if (replies.some(reply => reply.error !== undefined || reply.result === undefined)) throw new Error('the client did not answer the Cursor extensions');
  }
  if (instruction === 'plan' || instruction === 'plan-on-cancel') {
    const reply = await ask('cursor/create_plan', { toolCallId: 'plan', name: 'Fixture plan', plan: '# Fixture plan', todos: [] });
    log({ planReply: reply.result });
    if (reply.error !== undefined || reply.result?.outcome?.outcome !== 'rejected') throw new Error('the client did not decline cursor/create_plan');
    if (instruction === 'plan-on-cancel') return;
  }
  if (qualificationScenario === 'tool-only') {
    update({ sessionUpdate: 'tool_call', toolCallId: 'question', title: 'Ask Question', kind: 'think',
      status: 'pending', rawInput: { _toolName: 'askQuestion' } });
  }
  if (instruction === 'question' || qualificationScenario === 'qualified') {
    const reply = await ask('cursor/ask_question', { toolCallId: 'question', questions: [
      { id: 'q', prompt: 'Choose one', options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }], allowMultiple: false },
    ] });
    log({ questionReply: reply.result });
    if (reply.error !== undefined || reply.result?.outcome?.outcome !== 'skipped') throw new Error('the client did not skip cursor/ask_question');
  }
  if (instruction === 'question-permission-fallback') {
    const options = [{ optionId: 'option-1', name: 'Option 1', kind: 'allow_once' }];
    if (process.env.FAKE_CURSOR_QUESTION_SKIP_OPTION) {
      options.push({ optionId: '__ask_question_skip__', name: 'Skip', kind: 'reject_once' });
    }
    const fallback = await ask('session/request_permission', { sessionId, toolCall: { toolCallId: 'question', kind: 'other' }, options });
    log({ permission: fallback.result });
    result(id, { stopReason: 'cancelled' });
    active = undefined;
    return;
  }
  if (instruction === 'terminal') {
    const terminal = await ask('terminal/create', { sessionId, command: process.execPath, args: ['-e', ''] });
    log({ terminal });
    if (terminal.result?.terminalId) await ask('terminal/release', { sessionId, terminalId: terminal.result.terminalId });
  }
  if (instruction === 'permission' || permissionOnly) {
    const reply = await ask('session/request_permission', { sessionId, toolCall: { toolCallId: 'shell', kind: 'execute' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] });
    log({ permission: reply.result });
    result(id, { stopReason: process.env.FAKE_CURSOR_PERMISSION_END_TURN ? 'end_turn' : 'cancelled' });
    active = undefined;
    return;
  }
  update({ sessionUpdate: 'tool_call', toolCallId: 'shell', title: 'Read a fixture', kind: 'read', status: 'in_progress', rawInput: { path: 'fixture.txt' } });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'shell', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'fixture' } }] });
  text('world');
  result(id, { stopReason: 'end_turn' });
  active = undefined;
}

const authRestricted = new Set(['session/new', 'session/load', 'cursor/list_available_models']);
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  const frame = JSON.parse(line);
  log(frame);
  const { method, id, params } = frame;
  if (method === undefined) {
    pending.get(id)?.(frame);
    pending.delete(id);
    continue;
  }
  if (process.env.FAKE_CURSOR_LOGGED_OUT && authRestricted.has(method)) {
    error(id, -32000, 'Authentication required');
    continue;
  }
  switch (method) {
    case 'initialize': result(id, {
      protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: !process.env.FAKE_CURSOR_NO_IMAGES },
        ...(process.env.FAKE_CURSOR_SESSION_CLOSE ? { sessionCapabilities: { close: {} } } : {}) },
      authMethods: [{ id: 'cursor_login', name: 'Cursor Login' }],
    }); break;
    case 'authenticate': throw new Error('SDK attempted to start Cursor login');
    case 'session/load': {
      const configDir = process.env.CURSOR_CONFIG_DIR;
      if (configDir && !existsSync(path.join(configDir, 'acp-sessions', String(params?.sessionId ?? ''), 'store.db'))) {
        error(id, -32002, 'Session not found');
        break;
      }
      text('old reply');
      result(id, { configOptions: configOptions() });
      break;
    }
    case 'session/new': {
      const configDir = process.env.CURSOR_CONFIG_DIR;
      if (configDir) {
        const dir = path.join(configDir, 'acp-sessions', sessionId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'store.db'), 'fixture');
      }
      result(id, { sessionId, configOptions: configOptions() });
      break;
    }
    case 'session/close':
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n', () => process.exit(0));
      break;
    case 'session/set_config_option':
      if (params.configId === 'model' && (params.value === 'fixture-model' || params.value === 'default')) {
        model = process.env.FAKE_CURSOR_WRONG_MODEL ? 'default' : params.value;
      } else if (params.configId === 'reasoning_effort' && (params.value === 'high' || params.value === 'extra-high')) {
        effort = process.env.FAKE_CURSOR_WRONG_EFFORT ? 'medium' : params.value;
      } else { error(id, -32602, 'Invalid params'); break; }
      result(id, { configOptions: configOptions() });
      break;
    case 'cursor/list_available_models':
      result(id, { models: [{ value: 'default', name: 'Auto' }, { value: 'fixture-model', name: 'Fixture', configOptions: [effortOption()] }] });
      break;
    case 'session/prompt': void prompt(frame).catch(err => error(id, -32603, err.message)); break;
    case 'session/cancel':
      if (active !== undefined && !process.env.FAKE_CURSOR_IGNORE_CANCEL) {
        result(active, { stopReason: process.env.FAKE_CURSOR_END_TURN_ON_CANCEL ? 'end_turn' : 'cancelled' });
        active = undefined;
      }
      break;
    default: error(id, -32601, 'Unsupported method');
  }
}
