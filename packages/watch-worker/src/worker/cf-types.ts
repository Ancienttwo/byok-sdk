/**
 * The workerd surface the Worker runtime uses, declared structurally.
 *
 * The package does not depend on `@cloudflare/workers-types` or import
 * `cloudflare:workers`: `WatchHub` is a plain class `constructor(ctx, env)`
 * with `fetch`, `alarm` and the hibernation WebSocket handlers, which workerd
 * accepts for SQLite storage, alarms and `acceptWebSocket` alike. Only what the
 * runtime calls is declared, so the Node unit tests can stand in a fake for
 * each member (ADR-059 D5).
 */

/** A SQLite value as `storage.sql.exec` binds and returns it. */
export type SqlValue = string | number | null;
export type SqlRow = Record<string, SqlValue>;

/** The cursor of one `sql.exec` statement. `rowsWritten` is what Cloudflare bills as row writes. */
export interface SqlCursor<Row extends SqlRow = SqlRow> extends Iterable<Row> {
  toArray(): Row[];
  readonly rowsWritten: number;
}

export interface SqlStorage {
  exec<Row extends SqlRow = SqlRow>(query: string, ...bindings: SqlValue[]): SqlCursor<Row>;
}

/** A WebSocket end as workerd hands it to the hibernation handlers. */
export interface HubSocket {
  send(message: string): void;
  close(code?: number, reason?: string): void;
}

export interface DurableObjectStorage {
  readonly sql: SqlStorage;
  /** Runs `fn` as one SQLite transaction; a throw rolls it back. */
  transactionSync<T>(fn: () => T): T;
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DurableObjectState {
  readonly storage: DurableObjectStorage;
  /** Hibernation API: the object may be evicted while the socket stays open. */
  acceptWebSocket(socket: HubSocket): void;
  getWebSockets(): HubSocket[];
  /** Hibernation API: answers matching keepalive pings at the edge without waking the Durable Object. */
  setWebSocketAutoResponse?(pair: unknown): void;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

/** The Worker's bindings, vars and secrets: names in `../env.ts`, data secrets by catalog name. */
export type WatchWorkerEnv = Readonly<Record<string, unknown>>;

/** workerd's `Response` init, which also carries the client end of an accepted WebSocket. */
export type UpgradeResponseInit = ResponseInit & { webSocket: HubSocket };

/** workerd's global `WebSocketPair`: index 0 is the client end, 1 the server end. */
type WebSocketPairConstructor = new () => { 0: HubSocket; 1: HubSocket };

/** A new WebSocket pair from the workerd global; only the Durable Object's doorbell route calls it. */
export function webSocketPair(): [client: HubSocket, server: HubSocket] {
  const Pair = (globalThis as unknown as { WebSocketPair: WebSocketPairConstructor }).WebSocketPair;
  const pair = new Pair();
  return [pair[0], pair[1]];
}

type WebSocketAutoResponsePairConstructor = new (request: string, response: string) => unknown;

/** Registers zero-wake ping/pong keepalive handling when running on workerd's hibernation API. */
export function configurePingPongAutoResponse(ctx: DurableObjectState): void {
  if (typeof ctx.setWebSocketAutoResponse !== 'function') return;
  const Pair = (globalThis as unknown as { WebSocketRequestResponsePair?: WebSocketAutoResponsePairConstructor }).WebSocketRequestResponsePair;
  if (typeof Pair === 'function') {
    ctx.setWebSocketAutoResponse(new Pair('{"type":"ping"}', '{"type":"pong"}'));
  }
}
