// A scriptable MCP stand-in for `agent-browser` and `cua-driver mcp` stdio servers.
// Every message it receives is appended to a JSONL log so tests can assert exactly what reached the backend.
//
//   node fake-backend.mjs <scenario.json> <log.jsonl> [the runner's argv...]
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [scenarioPath, logPath, ...argv] = process.argv.slice(2);
const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'));
const log = entry => appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
log({ kind: 'start', pid: process.pid, argv, cwd: process.cwd(), env: process.env });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>').toString('base64');
const browser = scenario.server === 'agent-browser';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- agent-browser ----
const BROWSER_ARGS = {
  agent_browser_open: ['url'],
  agent_browser_snapshot: ['interactive', 'compact'],
  agent_browser_click: ['selector'],
  agent_browser_fill: ['selector', 'text'],
  agent_browser_press: ['key'],
  agent_browser_select: ['selector', 'values'],
  agent_browser_scroll: ['direction'],
  agent_browser_back: [],
  agent_browser_screenshot: ['path'],
  agent_browser_get_url: [],
  agent_browser_tab_list: [],
  agent_browser_close: [],
  agent_browser_eval: ['script'],
};
const tabs = [{ url: 'about:blank', history: [] }];
let active = 0;
const page = () => scenario.pages?.[tabs[active].url];
const hasRef = ref => new RegExp(`ref=${ref}[\\],]`).test(page()?.snapshot ?? '');
const browserOk = data => ({
  content: [{ type: 'text', text: JSON.stringify(data) }],
  structuredContent: { exitCode: 0, stderr: '', response: { success: true, data } },
  isError: false,
});
const browserFailed = error => ({
  content: [{ type: 'text', text: error }],
  structuredContent: { exitCode: 1, stderr: '', response: { success: false, error } },
  isError: true,
});
function navigate(url) {
  const target = scenario.pages?.[url]?.redirect ?? url;
  tabs[active].history.push(tabs[active].url);
  tabs[active].url = target;
}
function browserCall(name, args) {
  switch (name) {
    case 'agent_browser_open':
      navigate(args.url);
      return browserOk({ url: tabs[active].url, title: 'Page' });
    case 'agent_browser_snapshot':
      return browserOk({ snapshot: page()?.snapshot ?? '- document', origin: tabs[active].url });
    case 'agent_browser_click':
    case 'agent_browser_fill':
    case 'agent_browser_select': {
      const ref = String(args.selector).startsWith('@') ? String(args.selector).slice(1) : undefined;
      if (ref && !hasRef(ref)) return browserFailed(`Unknown ref: ${ref}`);
      const effect = name === 'agent_browser_click' && ref ? page()?.clicks?.[ref] : undefined;
      if (effect?.goto) navigate(effect.goto);
      if (effect?.newTab) tabs.push({ url: effect.newTab, history: [] });
      if (effect?.fail) return browserFailed('Element is not visible');
      return browserOk({ url: tabs[active].url });
    }
    case 'agent_browser_back':
      tabs[active].url = tabs[active].history.pop() ?? tabs[active].url;
      return browserOk({ url: tabs[active].url });
    case 'agent_browser_get_url':
      return browserOk({ url: tabs[active].url });
    case 'agent_browser_tab_list':
      return browserOk({ tabs: tabs.map((tab, index) => ({ tabId: `t${index + 1}`, title: 'Page', url: tab.url, active: index === active })) });
    case 'agent_browser_screenshot': {
      const result = browserOk({ path: args.path });
      if (scenario.shot === 'svg') result.content.push({ type: 'image', data: SVG, mimeType: 'image/svg+xml' });
      else if (scenario.shot !== false) result.content.push({ type: 'image', data: PNG, mimeType: 'image/png' });
      return result;
    }
    default:
      return browserOk({});
  }
}

// ---- cua-driver ----
const CUA_ARGS = {
  list_apps: ['session'],
  list_windows: ['app', 'pid', 'on_screen_only', 'session'],
  get_window_state: [
    'pid', 'window_id', 'query', 'max_elements', 'max_depth', 'since',
    'include_screenshot', 'include_accessibility_tree', 'tree_format', 'max_image_dimension', 'timeout_ms', 'session',
  ],
  get_desktop_state: ['max_image_dimension', 'session'],
  get_screen_size: ['session'],
  check_permissions: ['prompt', 'session'],
  verify_state: ['pid', 'window_id', 'expect', 'include_screenshot', 'stable_samples', 'timeout_ms', 'session'],
  launch_app: ['bundle_id', 'name', 'session'],
  bring_to_front: ['pid', 'window_id', 'session'],
  set_window_frame: ['pid', 'window_id', 'x', 'y', 'width', 'height', 'session'],
  click: [
    'element_token', 'pid', 'window_id', 'x', 'y', 'button', 'count', 'action',
    'modifier', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session',
  ],
  double_click: ['element_token', 'pid', 'window_id', 'x', 'y', 'delivery_mode', 'ui_tree_revision', 'session'],
  right_click: ['element_token', 'pid', 'window_id', 'x', 'y', 'modifier', 'delivery_mode', 'ui_tree_revision', 'session'],
  drag: [
    'from_x', 'from_y', 'to_x', 'to_y', 'pid', 'window_id', 'button', 'duration_ms',
    'steps', 'modifier', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session',
  ],
  type_text: ['text', 'element_token', 'pid', 'window_id', 'x', 'y', 'delay_ms', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session'],
  press_key: ['key', 'modifiers', 'element_token', 'pid', 'window_id', 'x', 'y', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session'],
  hotkey: ['keys', 'element_token', 'pid', 'window_id', 'x', 'y', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session'],
  set_value: ['value', 'element_token', 'pid', 'window_id', 'ui_tree_revision', 'session'],
  scroll: ['direction', 'amount', 'by', 'element_token', 'pid', 'window_id', 'x', 'y', 'delivery_mode', 'scope', 'target', 'ui_tree_revision', 'session'],
  invoke_menu: ['pid', 'window_id', 'path', 'delivery_mode', 'session'],
  kill_app: ['pid', 'session'],
  parse_visual_regions: ['capture_id', 'options', 'session'],
};

function cuaOk(payload, includeShot = false) {
  const content = [{ type: 'text', text: JSON.stringify(payload) }];
  if (includeShot) {
    if (scenario.shot === 'svg') content.push({ type: 'image', data: SVG, mimeType: 'image/svg+xml' });
    else if (scenario.shot !== false) content.push({ type: 'image', data: PNG, mimeType: 'image/png' });
  }
  return { content, structuredContent: payload, isError: false };
}

function cuaCall(name, args) {
  const apps = scenario.apps ?? [
    { pid: 101, name: 'Notes', bundle_id: 'com.apple.Notes', running: true, active: true },
    { pid: 202, name: 'Calculator', bundle_id: 'com.apple.calculator', running: true, active: false },
  ];
  const windows = scenario.windows ?? [
    { window_id: 1, pid: 101, app_name: 'Notes', title: 'Draft', is_on_screen: true },
    { window_id: 2, pid: 202, app_name: 'Calculator', title: 'Calculator', is_on_screen: true },
  ];
  switch (name) {
    case 'list_apps':
      return cuaOk({ apps });
    case 'list_windows': {
      const filtered = windows.filter(win =>
        (args.pid === undefined || win.pid === args.pid)
        && (args.app === undefined || win.app_name.toLowerCase().includes(String(args.app).toLowerCase())));
      return cuaOk({ windows: filtered });
    }
    case 'get_window_state': {
      const win = windows.find(item => item.pid === args.pid && item.window_id === args.window_id) ?? windows[0];
      const snapshotId = 's00000001';
      const markdown = scenario.treeMarkdown ?? '[1] button "New Note"\n[2] button "Delete Note"\n[3] textfield "Body"';
      const payload = {
        pid: args.pid,
        window_id: args.window_id,
        app_name: win?.app_name ?? 'Notes',
        snapshot_id: snapshotId,
        tree_markdown: markdown,
        screenshot_base64: PNG,
      };
      return cuaOk(payload, args.include_screenshot !== false);
    }
    case 'get_desktop_state':
      return cuaOk({ width: 1440, height: 900, scale_factor: 2 }, true);
    case 'get_screen_size':
      return cuaOk({ width: 1440, height: 900, scale_factor: 2 });
    case 'check_permissions':
      return cuaOk({ accessibility: scenario.accessibility !== false, screen_recording: scenario.screenRecording !== false, prompt: args.prompt === true });
    case 'launch_app':
      return cuaOk({ pid: 303, name: args.name ?? 'LaunchedApp', bundle_id: args.bundle_id, windows: [{ window_id: 3, pid: 303, app_name: args.name ?? args.bundle_id }] });
    default:
      return cuaOk({ ok: true, tool: name });
  }
}

// ---- MCP over stdio ----
const allTools = Object.keys(browser ? BROWSER_ARGS : CUA_ARGS).filter(name => !scenario.omit?.includes(name));
const write = message => process.stdout.write(`${JSON.stringify(message)}\n`);
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const message = JSON.parse(line);
  log({ kind: 'message', message });
  if (message.id === undefined) continue;
  const reply = result => write({ jsonrpc: '2.0', id: message.id, result });
  if (message.method === 'initialize') {
    reply({
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: scenario.name ?? scenario.server, version: scenario.version ?? '0.0.0' },
    });
  } else if (message.method === 'tools/list') {
    const start = Number(message.params?.cursor ?? 0);
    const end = Math.min(start + 5, allTools.length);
    reply({
      tools: allTools.slice(start, end).map(name => ({ name, inputSchema: { type: 'object' } })),
      ...(end < allTools.length ? { nextCursor: String(end) } : {}),
    });
  } else if (message.method === 'tools/call') {
    const { name, arguments: args = {} } = message.params;
    const allowed = (browser ? BROWSER_ARGS : CUA_ARGS)[name];
    const unknown = Object.keys(args).filter(key => !allowed?.includes(key) && !(browser && key === 'timeoutMs'));
    if (!allowed || unknown.length > 0) {
      write({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown argument(s) for ${name}: ${unknown.join(', ')}` } });
      continue;
    }
    const stream = scenario.streamEffects?.[name];
    if (stream) {
      for (let index = 0; index < stream.count; index += 1) {
        log({ kind: 'effect', tool: name, index, pid: process.pid });
        await sleep(stream.intervalMs);
      }
    }
    const delay = scenario.delayMs?.[name];
    if (delay) await sleep(delay);
    if (scenario.exitOn === name) process.exit(3);
    reply(browser ? browserCall(name, args) : cuaCall(name, args));
  }
}
log({ kind: 'eof' });
