import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { HostMcpTaskAssertionError, verifyHostMcpTaskAssertion, type ByokServer } from '@byok-sdk/server';
import { BridgeError } from '../../bridge/protocol.ts';
import { PAGE_MIME_TYPE } from '../../pages/limits.ts';
import {
  applyPageEdits, validateCreatePageInput, validateReadPageInput, validateUpdatePageInput,
} from '../../pages/spec.ts';
import {
  buildPageShellHtml, extractPageHtmlFromShell, suggestedPageFileName, type PageShellHostInfo,
} from '../../pages/shell.ts';
import { refusePage, type PageOutcome, type PageReadResult, type PageWriteResult } from '../../pages/types.ts';
import { StoreConflictError, type HostStore } from '../store/store.ts';
import type { PageCaller } from '../store/types.ts';
import { PAGE_TOOL_ROUTES, PAGE_TOOLSET_AUDIENCE, PAGE_TOOLSET_ID, type PageToolRoute } from './protocol.ts';

export type PageHandler = (request: Request) => Promise<Response>;

const refused = (status: number, error: string): Response => Response.json({ error }, { status });

export type PageToolsetHandlers = Readonly<Record<PageToolRoute, PageHandler>>;

/**
 * The pages toolset's routes on the loopback listener. Bound once the k8 domain opens; until then they answer 503
 * immediately so a waiting request cannot stall shutdown after a failed start.
 */
export function latePageRoute(): {
  readonly matches: (request: Request) => boolean;
  readonly handle: PageHandler;
  bind(handlers: PageToolsetHandlers): void;
} {
  const unavailable: PageHandler = async () => refused(503, 'unavailable');
  const routes: ReadonlySet<string> = new Set(Object.values(PAGE_TOOL_ROUTES));
  let bound: PageToolsetHandlers | undefined;
  const pathOf = (request: Request) => new URL(request.url).pathname as PageToolRoute;
  return {
    matches: request => request.method === 'POST' && routes.has(pathOf(request)),
    handle: request => (bound?.[pathOf(request)] ?? unavailable)(request),
    bind: handlers => { bound = handlers; },
  };
}

interface Envelope {
  readonly assertion: unknown;
  readonly arguments: unknown;
}

async function envelopeOf(request: Request): Promise<Envelope | undefined> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Object.keys(body).length !== 2) return undefined;
  return Object.hasOwn(body, 'assertion') && Object.hasOwn(body, 'arguments') ? body as Envelope : undefined;
}

export const pageTaskInactive = () =>
  refusePage('PAGE_TASK_INACTIVE', 'task-inactive', '', 'This task can no longer use the pages toolset');

/** Immutable shell file path for one stored page version: `<hostStorageRoot>/host/pages/<botId>/<pageId>/v<N>.html`. */
export function pageVersionFilePath(hostStorageRoot: string, botId: string, pageId: number, version: number): string {
  if (botId === '' || botId === '.' || botId === '..' || /[/\\\0]/.test(botId)) {
    throw new Error('Invalid botId for page storage path');
  }
  if (!Number.isSafeInteger(pageId) || pageId < 1 || !Number.isSafeInteger(version) || version < 1) {
    throw new Error('Invalid pageId or version for page storage path');
  }
  const pagesRoot = path.resolve(hostStorageRoot, 'host', 'pages');
  const target = path.resolve(pagesRoot, botId, String(pageId), `v${version}.html`);
  const rel = path.relative(pagesRoot, target);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Page storage path escapes pages root');
  }
  return target;
}

function writeVersionFileOnce(filePath: string, content: string): { readonly bytes: number; rollback(): void } {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const buffer = Buffer.from(content, 'utf8');
  let created = false;
  try {
    writeFileSync(filePath, buffer, { flag: 'wx', mode: 0o600 });
    created = true;
  } catch (error) {
    if (created) {
      try { unlinkSync(filePath); } catch { /* best-effort cleanup */ }
    }
    throw error;
  }
  return {
    bytes: buffer.byteLength,
    rollback: () => {
      try { unlinkSync(filePath); } catch { /* best-effort cleanup */ }
    },
  };
}

export interface PageServiceOptions {
  readonly server: ByokServer;
  readonly serverUrl: string;
  readonly hostStorageRoot: string;
  readonly hostInfo: PageShellHostInfo;
  readonly locale?: () => string;
  readonly callerOf: (taskId: string, agentRef: { readonly agentId: string; readonly profileRevision: string }) => PageCaller;
  readonly store: Pick<HostStore, 'bots' | 'createPage' | 'updatePage' | 'pages' | 'page'>;
  readonly changed: () => void;
  readonly shutdownSignal?: AbortSignal | undefined;
}

function parsePageRef(params: unknown): { readonly botId: string; readonly pageId: number; readonly version?: number } {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new BridgeError('invalid_params', 'bot.pageFile needs { botId, pageId, version? }');
  }
  const record = params as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some(key => key !== 'botId' && key !== 'pageId' && key !== 'version')) {
    throw new BridgeError('invalid_params', 'bot.pageFile takes only botId, pageId, and optional version');
  }
  const { botId, pageId, version } = record;
  if (typeof botId !== 'string' || botId === '') {
    throw new BridgeError('invalid_params', 'bot.pageFile: botId must be a non-empty string');
  }
  if (typeof pageId !== 'number' || !Number.isSafeInteger(pageId) || pageId < 1) {
    throw new BridgeError('invalid_params', 'bot.pageFile: pageId must be a positive integer');
  }
  if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)) {
    throw new BridgeError('invalid_params', 'bot.pageFile: version must be a positive integer');
  }
  return version === undefined ? { botId, pageId } : { botId, pageId, version };
}

/**
 * Authorizes and dispatches `create_page`, `update_page`, `read_page`, and the shell-only `bot.pageFile` read
 * (ADR-0070 D3, D4, D5).
 */
export class PageService {
  readonly #options: PageServiceOptions;
  readonly #calls = new Set<Promise<Response>>();
  #closing = false;

  constructor(options: PageServiceOptions) {
    this.#options = options;
  }

  readonly create: PageHandler = request => this.#admit(request, envelope => this.#create(envelope));
  readonly update: PageHandler = request => this.#admit(request, envelope => this.#update(envelope));
  readonly read: PageHandler = request => this.#admit(request, envelope => this.#read(envelope), false);

  async close(): Promise<void> {
    this.#closing = true;
    await Promise.all(this.#calls);
  }

  #admit<T>(request: Request, run: (envelope: Envelope) => Promise<PageOutcome<T>>, writes = true): Promise<Response> {
    if (this.#closing || this.#options.shutdownSignal?.aborted) return Promise.resolve(refused(503, 'unavailable'));
    const call = this.#answer(request, run, writes).catch(() => refused(500, 'internal'));
    this.#calls.add(call);
    return call.finally(() => this.#calls.delete(call));
  }

  async #answer<T>(request: Request, run: (envelope: Envelope) => Promise<PageOutcome<T>>, writes: boolean): Promise<Response> {
    const envelope = await envelopeOf(request);
    if (!envelope) return refused(400, 'bad_envelope');
    let outcome: PageOutcome<T>;
    try {
      outcome = await run(envelope);
    } catch (error) {
      if (!(error instanceof HostMcpTaskAssertionError)) throw error;
      if (error.code !== 'task_inactive' && error.code !== 'toolset_not_offered') return refused(401, 'unauthorized');
      outcome = pageTaskInactive();
    }
    if (writes && outcome.ok) this.#options.changed();
    return Response.json(outcome);
  }

  async #authorize(envelope: Envelope): Promise<PageCaller | undefined> {
    const { server, serverUrl, callerOf } = this.#options;
    const { taskId, agentRef } = await verifyHostMcpTaskAssertion(server, {
      assertion: envelope.assertion,
      issuer: new URL(serverUrl).origin,
      audience: PAGE_TOOLSET_AUDIENCE,
      toolset: PAGE_TOOLSET_ID,
    });
    const caller = callerOf(taskId, agentRef);
    const attempt = await server.tasks.attempt(taskId);
    if (!attempt || attempt.cancellation !== undefined || (attempt.status !== 'claimed' && attempt.status !== 'running')) {
      return undefined;
    }
    return caller;
  }

  #shellFor(title: string, version: number, html: string): string {
    const locale = this.#options.locale?.();
    return buildPageShellHtml({
      title,
      version,
      html,
      hostInfo: this.#options.hostInfo,
      ...(locale === undefined ? {} : { locale }),
    });
  }

  async #create(envelope: Envelope): Promise<PageOutcome<PageWriteResult>> {
    const caller = await this.#authorize(envelope);
    if (!caller) return pageTaskInactive();
    const args = validateCreatePageInput(envelope.arguments);
    if (!args.ok) return args;
    const shellHtml = this.#shellFor(args.value.title, 1, args.value.html);
    const bytes = Buffer.byteLength(shellHtml, 'utf8');
    return this.#options.store.createPage(caller, { title: args.value.title, bytes }, (botId, pageId) => {
      const target = pageVersionFilePath(this.#options.hostStorageRoot, botId, pageId, 1);
      return writeVersionFileOnce(target, shellHtml);
    });
  }

  async #update(envelope: Envelope): Promise<PageOutcome<PageWriteResult>> {
    const caller = await this.#authorize(envelope);
    if (!caller) return pageTaskInactive();
    const args = validateUpdatePageInput(envelope.arguments);
    if (!args.ok) return args;
    return this.#options.store.updatePage(caller, {
      pageId: args.value.pageId,
      baseVersion: args.value.baseVersion,
      ...(args.value.note === undefined ? {} : { note: args.value.note }),
    }, page => {
      let nextHtml: string;
      if (args.value.html !== undefined) {
        nextHtml = args.value.html;
      } else {
        const basePath = pageVersionFilePath(this.#options.hostStorageRoot, page.botId, page.pageId, page.version);
        const baseHtml = extractPageHtmlFromShell(readFileSync(basePath, 'utf8'));
        const applied = applyPageEdits(baseHtml, args.value.edits!);
        if (!applied.ok) return applied;
        nextHtml = applied.value;
      }
      const nextVersion = page.version + 1;
      const shellHtml = this.#shellFor(page.title, nextVersion, nextHtml);
      const bytes = Buffer.byteLength(shellHtml, 'utf8');
      const target = pageVersionFilePath(this.#options.hostStorageRoot, page.botId, page.pageId, nextVersion);
      return {
        ok: true,
        value: {
          bytes,
          write: () => writeVersionFileOnce(target, shellHtml),
        },
      };
    });
  }

  async #read(envelope: Envelope): Promise<PageOutcome<PageReadResult>> {
    const caller = await this.#authorize(envelope);
    if (!caller) return pageTaskInactive();
    const args = validateReadPageInput(envelope.arguments);
    if (!args.ok) return args;
    const turn = caller.activeTurn();
    if (!turn) return pageTaskInactive();
    if (args.value.pageId === undefined) {
      const pages = this.#options.store.pages(turn.botId)
        .sort((a, b) => b.anchor - a.anchor || b.pageId - a.pageId)
        .map(({ pageId, title, version }) => ({ pageId, title, version }));
      return { ok: true, value: { pages } };
    }
    const page = this.#options.store.page(turn.botId, args.value.pageId);
    if (!page) {
      return refusePage('PAGE_NOT_FOUND', 'page-not-found', '/pageId', 'No page owned by this Bot has this pageId; call read_page without pageId to list pages');
    }
    const filePath = pageVersionFilePath(this.#options.hostStorageRoot, page.botId, page.pageId, page.version);
    const html = extractPageHtmlFromShell(readFileSync(filePath, 'utf8'));
    return {
      ok: true,
      value: {
        pageId: page.pageId,
        title: page.title,
        version: page.version,
        mimeType: PAGE_MIME_TYPE,
        html,
      },
    };
  }

  /**
   * Shell-only (`bot.pageFile`, ADR-0070 D5): resolves the stored shell HTML path and suggested `.html` save name for
   * one page version. An archived Bot still answers so its saved pages stay openable and exportable.
   */
  async pageFile(params: unknown): Promise<{ path: string; name: string }> {
    const { botId, pageId, version } = parsePageRef(params);
    if (!this.#options.store.bots().some(bot => bot.id === botId)) {
      throw new StoreConflictError(`Unknown Bot ${botId}`);
    }
    const page = this.#options.store.page(botId, pageId);
    if (!page) {
      throw new BridgeError('invalid_params', `Bot ${botId} has no page ${pageId}`);
    }
    const targetVersion = version ?? page.version;
    if (!page.versions.some(entry => entry.version === targetVersion)) {
      throw new BridgeError('invalid_params', `Page ${pageId} has no version ${targetVersion}`);
    }
    const filePath = pageVersionFilePath(this.#options.hostStorageRoot, botId, pageId, targetVersion);
    let stat;
    try {
      stat = await lstat(filePath);
    } catch {
      throw new BridgeError('method_failed', `Page ${pageId} version ${targetVersion} file is missing`);
    }
    if (!stat.isFile()) {
      throw new BridgeError('method_failed', `Page ${pageId} version ${targetVersion} is not a regular file`);
    }
    return {
      path: filePath,
      name: suggestedPageFileName(page.title, page.pageId, targetVersion),
    };
  }
}
