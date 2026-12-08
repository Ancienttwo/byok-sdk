/**
 * A minimal MCP client over newline-delimited JSON-RPC on a child's stdio: `initialize`, `tools/list` and `tools/call`,
 * one request at a time.
 *
 * Why not `@modelcontextprotocol/client`: the runner needs exactly three methods, and it needs control the SDK does not
 * give — the spawn itself (no shell, a minimal environment, the runner's own process group), a byte cap on every
 * message before it is parsed, a per-call deadline and abort signal that cancels the request, and a hard kill on close.
 * Third-party output stays inside this process (ADR-058 D3); a dependency would only add surface.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/** Protocol version accepted by `agent-browser` and `cua-driver`. */
export const MCP_PROTOCOL_VERSION = '2025-06-18';
/**
 * The largest message the runner reads from a backend. Screenshots arrive base64 inline, so the cap is generous; a
 * larger line is skipped unparsed and fails the one call in flight.
 */
export const MCP_MESSAGE_MAX_BYTES = 32 * 1024 * 1024;
const TOOLS_LIST_MAX_PAGES = 16;
const CLOSE_GRACE_MS = 2_000;

export interface McpTool { readonly name: string }
export interface McpServerInfo { readonly name: string; readonly version: string }
export interface McpContent { readonly type: string; readonly text?: string; readonly data?: string; readonly mimeType?: string }
export interface McpToolResult {
  readonly content: readonly McpContent[];
  readonly structuredContent?: unknown;
  readonly isError: boolean;
}

/** The backend did not answer a call in time; its effect is unknown. */
export class McpTimeoutError extends Error {}
/** The caller aborted the call before the backend answered. */
export class McpAbortedError extends Error {}
/** The backend answered with a JSON-RPC error or broke the protocol. */
export class McpProtocolError extends Error {}
/** The backend process is gone (did not start, or exited); every later request fails with it. */
export class McpBackendGoneError extends McpProtocolError {}

export interface McpSpawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

interface Pending {
  readonly id: number;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
}

export class McpStdioClient {
  readonly #child: ChildProcessWithoutNullStreams;
  #nextId = 1;
  #pending: Pending | undefined;
  #buffer: Buffer[] = [];
  #buffered = 0;
  #discarding = false;
  #exited: Promise<void>;
  #exitError: Error | undefined;

  constructor(spec: McpSpawn) {
    // No `detached`: on POSIX the backend stays in the runner's process group, which the Host kills after the session.
    this.#child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd, env: spec.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.#exited = new Promise(resolve => {
      this.#child.once('error', error => {
        this.#fail(new McpBackendGoneError(`backend did not start: ${error.message}`));
        resolve();
      });
      this.#child.once('exit', (code, signal) => {
        this.#fail(new McpBackendGoneError(`backend exited (${signal ?? code})`));
        resolve();
      });
    });
    this.#child.stdin.on('error', () => {});
    this.#child.stdout.on('data', (chunk: Buffer) => this.#read(chunk));
    // Drained, never forwarded: backend output stays in this process (ADR-058 D3), even as a diagnostic.
    this.#child.stderr.resume();
  }

  /** `initialize`, `notifications/initialized` and every page of `tools/list`. */
  async initialize(timeoutMs: number): Promise<{ readonly serverInfo: McpServerInfo; readonly tools: readonly McpTool[] }> {
    const init = await this.#request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'byok-effects-runner', version: '1' },
    }, timeoutMs) as { serverInfo?: { name?: unknown; version?: unknown } } | null;
    const name = init?.serverInfo?.name;
    const version = init?.serverInfo?.version;
    if (typeof name !== 'string' || typeof version !== 'string') throw new McpProtocolError('initialize returned no serverInfo');
    this.#notify('notifications/initialized');
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < TOOLS_LIST_MAX_PAGES; page += 1) {
      const listed = await this.#request('tools/list', cursor === undefined ? {} : { cursor }, timeoutMs) as
        { tools?: unknown; nextCursor?: unknown } | null;
      if (!Array.isArray(listed?.tools)) throw new McpProtocolError('tools/list returned no tools');
      for (const tool of listed.tools) if (typeof tool?.name === 'string') tools.push({ name: tool.name });
      if (typeof listed.nextCursor !== 'string') return { serverInfo: { name, version }, tools };
      cursor = listed.nextCursor;
    }
    throw new McpProtocolError('tools/list did not end');
  }

  /** One `tools/call`. Throws {@link McpProtocolError}, {@link McpTimeoutError}, or {@link McpAbortedError}. */
  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    const result = await this.#request('tools/call', { name, arguments: args }, timeoutMs, signal) as
      { content?: unknown; structuredContent?: unknown; isError?: unknown } | null;
    if (result === null || typeof result !== 'object' || !Array.isArray(result.content)) {
      throw new McpProtocolError(`${name} returned no content`);
    }
    const content = (result.content as unknown[]).filter((item): item is McpContent =>
      typeof item === 'object' && item !== null && typeof (item as { type?: unknown }).type === 'string');
    return { content, structuredContent: result.structuredContent, isError: result.isError === true };
  }

  /** True once the backend child has exited or been stopped. */
  get closed(): boolean {
    return this.#exitError !== undefined;
  }

  /** Force-terminates the backend child immediately and waits for the OS to reap it. */
  async kill(): Promise<void> {
    this.#fail(new McpBackendGoneError('backend was stopped'));
    this.#child.stdin.destroy();
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      try { this.#child.kill('SIGKILL'); } catch {}
    }
    await this.#exited;
  }

  /** Ends stdin, waits a moment for the backend to exit on EOF, then kills it. */
  async close(): Promise<void> {
    if (this.#exitError !== undefined) {
      await this.#exited;
      return;
    }
    this.#child.stdin.end();
    const graceful = await Promise.race([
      this.#exited.then(() => true),
      new Promise<false>(resolve => setTimeout(resolve, CLOSE_GRACE_MS, false).unref()),
    ]);
    if (!graceful) {
      await this.kill();
    }
  }

  #request(method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (this.#exitError) return Promise.reject(this.#exitError);
    if (signal?.aborted) return Promise.reject(new McpAbortedError(`${method} was aborted`));
    if (this.#pending) return Promise.reject(new McpProtocolError('a request is already in flight'));
    const id = this.#nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      // MCP `notifications/cancelled` carries no wire acknowledgement and `cua-driver mcp` runs requests
      // sequentially without reading stdin while a call is in flight, so leaving the child alive lets actions
      // such as `type_text` keep mutating the target. Force-stop the child and wait for exit before rejecting.
      const stop = (error: Error) => {
        cleanup();
        this.#pending = undefined;
        void this.kill().finally(() => reject(error));
      };
      const onAbort = () => stop(new McpAbortedError(`${method} was aborted`));
      const timer = setTimeout(() => stop(new McpTimeoutError(`${method} timed out after ${timeoutMs} ms`)), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#pending = {
        id,
        resolve: value => { cleanup(); this.#pending = undefined; resolve(value); },
        reject: error => { cleanup(); this.#pending = undefined; reject(error); },
      };
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  #notify(method: string, params?: unknown): void {
    this.#write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  #write(message: unknown): void {
    if (this.#exitError || !this.#child.stdin.writable) return;
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #fail(error: Error): void {
    this.#exitError ??= error;
    this.#pending?.reject(error);
  }

  #read(chunk: Buffer): void {
    let start = 0;
    for (let newline = chunk.indexOf(10); newline !== -1; newline = chunk.indexOf(10, start)) {
      this.#append(chunk.subarray(start, newline));
      if (this.#discarding) {
        this.#discarding = false;
        this.#pending?.reject(new McpProtocolError(`a backend message exceeded ${MCP_MESSAGE_MAX_BYTES} bytes`));
      } else {
        this.#line(Buffer.concat(this.#buffer).toString('utf8'));
      }
      this.#buffer = [];
      this.#buffered = 0;
      start = newline + 1;
    }
    this.#append(chunk.subarray(start));
  }

  #append(part: Buffer): void {
    if (this.#discarding || part.length === 0) return;
    if (this.#buffered + part.length > MCP_MESSAGE_MAX_BYTES) {
      this.#discarding = true;
      this.#buffer = [];
      this.#buffered = 0;
      return;
    }
    this.#buffer.push(part);
    this.#buffered += part.length;
  }

  #line(line: string): void {
    if (line.trim() === '') return;
    let message: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } };
    try {
      message = JSON.parse(line);
    } catch {
      this.#pending?.reject(new McpProtocolError('backend wrote a line that is not JSON'));
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    if (typeof message.method === 'string') {
      // A server request (the runner offers no client capabilities) is refused; a notification is ignored.
      if (message.id !== undefined) this.#write({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      return;
    }
    const pending = this.#pending;
    if (pending === undefined || message.id !== pending.id) return;
    if (message.error !== undefined) {
      const text = typeof message.error?.message === 'string' ? message.error.message : 'error';
      pending.reject(new McpProtocolError(text));
      return;
    }
    pending.resolve(message.result ?? null);
  }
}
