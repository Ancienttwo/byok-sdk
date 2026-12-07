// A scriptable stand-in for the agent-browser 0.45.0 and agent-desktop 1.4.0 stdio MCP servers: the subset of tools
// the effects runner calls, with their result shapes (agent-browser: structuredContent.response {success,data,error};
// agent-desktop: the CLI envelope {ok,data,error} plus an inline image block). Every message it receives is appended
// to a JSONL log so tests can assert what the runner sent.
//
//   node fake-backend.mjs <scenario.json> <log.jsonl> [the runner's argv...]
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [scenarioPath, logPath, ...argv] = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'));
const log = entry => appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
log({ kind: 'start', argv, cwd: process.cwd(), env: process.env });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const browser = scenario.server === 'agent-browser';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- agent-browser ----
const BROWSER_ARGS = {
  agent_browser_open: ['url'], agent_browser_snapshot: ['interactive', 'compact'], agent_browser_click: ['selector'],
  agent_browser_fill: ['selector', 'text'], agent_browser_press: ['key'], agent_browser_select: ['selector', 'values'],
  agent_browser_scroll: ['direction'], agent_browser_back: [], agent_browser_screenshot: ['path'],
  agent_browser_get_url: [], agent_browser_tab_list: [], agent_browser_close: [],
  agent_browser_wait_ms: ['ms'], agent_browser_eval: ['script'],
};
const tabs = [{ url: 'about:blank', history: [] }];
let active = 0;
const page = () => scenario.pages?.[tabs[active].url];
const hasRef = ref => new RegExp(`ref=${ref}[\\],]`).test(page()?.snapshot ?? '');
const ok = data => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: { exitCode: 0, stderr: '', response: { success: true, data } }, isError: false });
const failed = error => ({ content: [{ type: 'text', text: error }], structuredContent: { exitCode: 1, stderr: '', response: { success: false, error } }, isError: true });
function navigate(url) {
  const target = scenario.pages?.[url]?.redirect ?? url;
  tabs[active].history.push(tabs[active].url);
  tabs[active].url = target;
}
function browserCall(name, args) {
  switch (name) {
    case 'agent_browser_open': navigate(args.url); return ok({ url: tabs[active].url, title: 'Page' });
    case 'agent_browser_snapshot': return ok({ snapshot: page()?.snapshot ?? '- document', origin: tabs[active].url });
    case 'agent_browser_click': case 'agent_browser_fill': case 'agent_browser_select': {
      const ref = String(args.selector).slice(1);
      if (!hasRef(ref)) return failed(`Unknown ref: ${ref}`);
      const effect = name === 'agent_browser_click' ? page()?.clicks?.[ref] : undefined;
      if (effect?.goto) navigate(effect.goto);
      if (effect?.newTab) tabs.push({ url: effect.newTab, history: [] });
      if (effect?.fail) return failed('Element is not visible');
      return ok({});
    }
    case 'agent_browser_back': tabs[active].url = tabs[active].history.pop() ?? tabs[active].url; return ok({ url: tabs[active].url });
    case 'agent_browser_get_url': return ok({ url: tabs[active].url });
    case 'agent_browser_tab_list': return ok({ tabs: tabs.map((tab, index) => ({ tabId: `t${index + 1}`, title: 'Page', url: tab.url, active: index === active })) });
    case 'agent_browser_screenshot': {
      const result = ok({ path: args.path });
      if (scenario.shot !== false) result.content.push({ type: 'image', data: PNG, mimeType: 'image/png' });
      return result;
    }
    default: return ok({});
  }
}

// ---- agent-desktop ----
const DESKTOP_ARGS = {
  desktop_snapshot: ['app', 'interactive_only', 'compact'], desktop_screenshot: ['app'], desktop_find: ['app', 'states', 'first'],
  desktop_click: ['ref_id'], desktop_type: ['ref_id', 'text'], desktop_press: ['combo', 'app'], desktop_scroll: ['ref_id', 'direction'],
  desktop_focus_window: ['app'], desktop_launch: ['app'], desktop_clipboard_get: [],
};
let snapshotCount = 0;
const issued = new Set();
const envelope = (command, data) => ({ ok: true, command, data, version: '2.7' });
function desktopResult(value) {
  const content = [{ type: 'text', text: JSON.stringify(value) }];
  if (value.ok && value.data?.format === 'png') {
    content.push({ type: 'image', data: value.data.data, mimeType: 'image/png' });
    delete value.data.data;
  }
  return { content, structuredContent: value, isError: value.ok !== true };
}
function withSid(node, sid) {
  return { ...node, ...(node.ref_id ? { ref_id: node.ref_id.replace('SID', sid) } : {}), children: (node.children ?? []).map(child => withSid(child, sid)) };
}
function desktopCall(name, args) {
  // The device's own policy refuses these tools, and the physical-input ones unless the server runs headed, with
  // backend text that must never reach the report.
  // macOS has not given the app Accessibility: every call is refused before it reads the tree (#2845 TCC run).
  if (scenario.noPermission) {
    return desktopResult({ ok: false, command: name, error: { code: 'PERM_DENIED', message: 'Accessibility permission not granted' }, version: '2.7' });
  }
  if (scenario.denied?.includes(name) || (scenario.headedTools?.includes(name) && !argv.includes('--headed'))) {
    return desktopResult({ ok: false, command: name, error: { code: 'POLICY_DENIED', message: 'raw backend text: blocked by policy' }, version: '2.7' });
  }
  switch (name) {
    case 'desktop_snapshot': {
      const sid = `s${(++snapshotCount).toString(36).padStart(4, '0')}x`;
      issued.add(sid);
      return desktopResult(envelope('snapshot', { app: args.app, snapshot_id: sid, ref_count: 2, complete: true, window: { id: 'w1', title: 'Untitled' }, tree: withSid(scenario.tree, sid) }));
    }
    case 'desktop_find': {
      const sid = `s${(++snapshotCount).toString(36).padStart(4, '0')}f`;
      issued.add(sid);
      const match = scenario.focused ? { ref_id: scenario.focused.replace('SID', sid), role: 'textfield', name: 'Body', states: ['focused'] } : null;
      return desktopResult(envelope('find', { match, snapshot_id: sid }));
    }
    case 'desktop_click': case 'desktop_type': case 'desktop_scroll': {
      const sid = /^@([^:]+):e\d+$/.exec(args.ref_id)?.[1];
      if (!sid || !issued.has(sid) || scenario.staleRefs?.includes(args.ref_id.replace(sid, 'SID'))) {
        return desktopResult({ ok: false, command: name, error: { code: 'STALE_REF', message: 'no matching live element' }, version: '2.7' });
      }
      return desktopResult(envelope(name, {}));
    }
    case 'desktop_screenshot':
      return desktopResult(scenario.shot === false ? { ok: false, command: 'screenshot', error: { code: 'PERM_DENIED' } } : envelope('screenshot', { format: 'png', data: PNG }));
    default: return desktopResult(envelope(name, {}));
  }
}

// ---- MCP over stdio ----
const allTools = Object.keys(browser ? BROWSER_ARGS : DESKTOP_ARGS).filter(name => !scenario.omit?.includes(name));
const write = message => process.stdout.write(`${JSON.stringify(message)}\n`);
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const message = JSON.parse(line);
  log({ kind: 'message', message });
  if (message.id === undefined) continue;
  const reply = result => write({ jsonrpc: '2.0', id: message.id, result });
  if (message.method === 'initialize') {
    reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: scenario.name ?? scenario.server, version: scenario.version ?? '0.0.0' } });
  } else if (message.method === 'tools/list') {
    // Paged like agent-browser (TOOL_LIST_PAGE_SIZE), so the runner must follow nextCursor.
    const start = Number(message.params?.cursor ?? 0);
    const end = Math.min(start + 5, allTools.length);
    reply({ tools: allTools.slice(start, end).map(name => ({ name, inputSchema: { type: 'object' } })), ...(end < allTools.length ? { nextCursor: String(end) } : {}) });
  } else if (message.method === 'tools/call') {
    const { name, arguments: args = {} } = message.params;
    const allowed = (browser ? BROWSER_ARGS : DESKTOP_ARGS)[name];
    const unknown = Object.keys(args).filter(key => !allowed?.includes(key) && !(browser && key === 'timeoutMs'));
    if (!allowed || unknown.length > 0) {
      write({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown argument(s) for ${name}: ${unknown.join(', ')}` } });
      continue;
    }
    const delay = scenario.delayMs?.[name];
    if (delay) await sleep(delay);
    if (scenario.exitOn === name) process.exit(3);
    reply(browser ? browserCall(name, args) : desktopCall(name, args));
  }
}
log({ kind: 'eof' });
