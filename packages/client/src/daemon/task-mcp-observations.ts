import type { AgentEvent } from '@byok-sdk/protocol';
import { DEFAULT_MAX_INLINE_EVENT_BYTES, safeStringify } from './event-spill.js';
import type { ResolvedMcpServers } from './task-runner/mcp-contexts.js';

export interface DaemonTaskMcpServerBinding {
  readonly toolsetId: string;
  readonly exposure: 'direct' | 'search';
}

export type DaemonTaskMcpObservation =
  | {
      readonly type: 'tool_use';
      readonly mcp: { readonly server: string; readonly tool: string };
      readonly toolCallId?: string;
      readonly input?: unknown;
      readonly payloadOmitted?: true;
    }
  | {
      readonly type: 'tool_result';
      readonly mcp: { readonly server: string; readonly tool: string };
      readonly toolCallId?: string;
      readonly isError?: boolean;
      readonly output?: unknown;
      readonly payloadOmitted?: true;
    };

export type DaemonTaskMcpObservations =
  | {
      readonly status: 'active';
      /** Starts at 0 at activation; increments monotonically on each recorded entry. */
      readonly revision: number;
      readonly toolsetServers: Readonly<Record<string, DaemonTaskMcpServerBinding>>;
      readonly entries: readonly DaemonTaskMcpObservation[];
    }
  | { readonly status: 'incomplete' }
  | { readonly status: 'unavailable' };

const MAX_ENTRIES = 1000;
const MAX_BYTES = 4 * 1024 * 1024;

export class TaskMcpObservationIndex {
  private status: DaemonTaskMcpObservations['status'] = 'active';
  private readonly toolsetServers: Readonly<Record<string, DaemonTaskMcpServerBinding>>;
  private readonly maxEventBytes: number;
  private readonly entries: DaemonTaskMcpObservation[] = [];
  private bytes = 0;
  private readonly waiters = new Set<() => void>();

  constructor(resolvedMcp: ResolvedMcpServers | undefined, maxInlineEventBytes: number) {
    const bindings = Object.create(null) as Record<string, DaemonTaskMcpServerBinding>;
    if (resolvedMcp?.ok) {
      for (const [server, toolsetId] of resolvedMcp.toolsetIdByServer) {
        bindings[server] = Object.freeze({
          toolsetId,
          exposure: Object.hasOwn(resolvedMcp.servers, server) ? 'direct' : 'search',
        });
      }
    }
    this.toolsetServers = Object.freeze(bindings);
    this.maxEventBytes = Math.min(maxInlineEventBytes, DEFAULT_MAX_INLINE_EVENT_BYTES);
  }

  read(): DaemonTaskMcpObservations {
    if (this.status !== 'active') return { status: this.status };
    return {
      status: 'active',
      revision: this.entries.length,
      toolsetServers: this.toolsetServers,
      entries: this.entries.slice(),
    };
  }

  wait(afterRevision: number, signal: AbortSignal): Promise<void> {
    if (this.status !== 'active' || this.entries.length > afterRevision) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        this.waiters.delete(wake);
        signal.removeEventListener('abort', onAbort);
      };
      const wake = () => { cleanup(); resolve(); };
      const onAbort = () => { cleanup(); reject(signal.reason); };
      this.waiters.add(wake);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  record(event: AgentEvent): void {
    if (this.status !== 'active' || (event.type !== 'tool_use' && event.type !== 'tool_result')
      || event.agentPath !== undefined || event.mcp === undefined
      || this.toolsetServers[event.mcp.server]?.exposure !== 'direct') return;

    const { server, tool } = event.mcp;
    const identity = { mcp: { server, tool }, ...(event.toolCallId === undefined ? {} : { toolCallId: event.toolCallId }) };
    const serialized = safeStringify(event);
    // Use the same encoding as spill sizing, and retain only the payload from
    // the JSON copy so adapter mutations cannot change a recorded entry.
    const payload = serialized !== undefined && event.spill === undefined
      && Buffer.byteLength(serialized, 'utf8') <= this.maxEventBytes
      ? JSON.parse(serialized) as { input?: unknown; output?: unknown } | null
      : null;
    const omitted = payload === null ? { payloadOmitted: true as const } : {};
    const entry: DaemonTaskMcpObservation = event.type === 'tool_use'
      ? {
          type: 'tool_use', ...identity, ...omitted,
          ...(payload?.input === undefined ? {} : { input: payload.input }),
        }
      : {
          type: 'tool_result', ...identity, ...omitted,
          ...(event.isError === undefined ? {} : { isError: event.isError }),
          ...(payload?.output === undefined ? {} : { output: payload.output }),
        };
    const bytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    if (this.entries.length === MAX_ENTRIES || this.bytes + bytes > MAX_BYTES) {
      this.clear('incomplete');
      return;
    }
    this.entries.push(entry);
    this.bytes += bytes;
    this.wakeWaiters();
  }

  close(): void {
    this.clear('unavailable');
  }

  private clear(status: 'incomplete' | 'unavailable'): void {
    this.status = status;
    this.entries.length = 0;
    this.bytes = 0;
    this.wakeWaiters();
  }

  private wakeWaiters(): void {
    for (const wake of this.waiters) wake();
  }
}
