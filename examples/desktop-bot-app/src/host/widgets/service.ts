import { HostMcpTaskAssertionError, verifyHostMcpTaskAssertion, type ByokServer } from '@byok-sdk/server';
import type { RenderWidgetResult, WidgetOutcome } from '../../widgets/types.ts';
import { validateWidgetArgs } from '../../widgets/validate.ts';
import type { Conversation } from '../k8/conversation.ts';
import { widgetTaskInactive, type HostStore } from '../store/store.ts';
import { WIDGET_CATALOG, WIDGET_ROUTE, WIDGET_TOOLSET_AUDIENCE, WIDGET_TOOLSET_ID } from './protocol.ts';

export type WidgetHandler = (request: Request) => Promise<Response>;

/** A refusal outside the tool result. The child maps 401 to one JSON-RPC error and every other status to another. */
const refused = (status: number, error: string): Response => Response.json({ error }, { status });

/**
 * The widget route of the loopback listener. The k8 domain binds its handler once the conversation is open. Until
 * then, the route answers 503 at once: the listener waits for its requests when it closes, so a waiting one could
 * block the cleanup of a failed start.
 */
export function lateWidgetRoute(): { readonly matches: (request: Request) => boolean; readonly handle: WidgetHandler; bind(handler: WidgetHandler): void } {
  let bound: WidgetHandler = async () => refused(503, 'unavailable');
  return {
    matches: request => request.method === 'POST' && new URL(request.url).pathname === WIDGET_ROUTE,
    handle: request => bound(request),
    bind: handler => { bound = handler; },
  };
}

interface Envelope { readonly assertion: unknown; readonly arguments: unknown }

/** Exactly `{ assertion, arguments }`. Any parse error counts as a bad envelope, a `RangeError` too. */
async function envelopeOf(request: Request): Promise<Envelope | undefined> {
  const body: unknown = await request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Object.keys(body).length !== 2) return undefined;
  return Object.hasOwn(body, 'assertion') && Object.hasOwn(body, 'arguments') ? body as Envelope : undefined;
}

export interface WidgetServiceOptions {
  readonly server: ByokServer;
  /** The listener's URL. Its origin is the issuer of every accepted assertion. */
  readonly serverUrl: string;
  readonly conversation: Pick<Conversation, 'widgetCaller'>;
  readonly store: Pick<HostStore, 'writeWidget'>;
  readonly changed: () => void;
  /** Aborts when the Host starts to shut down, which can be long before `close()`. */
  readonly shutdownSignal?: AbortSignal | undefined;
}

/**
 * Authorizes, validates and writes `render_widget` calls. It never logs, and an error never echoes an assertion, a
 * nonce, a context path, a raw body or an argument value. A schema refusal returns the structured issues of
 * `validateWidgetArgs`, whose JSON Pointers can contain keys from the arguments.
 */
export class WidgetService {
  readonly #options: WidgetServiceOptions;
  readonly #calls = new Set<Promise<Response>>();
  #closing = false;

  constructor(options: WidgetServiceOptions) {
    this.#options = options;
  }

  readonly handle: WidgetHandler = request => {
    if (this.#closing || this.#options.shutdownSignal?.aborted) return Promise.resolve(refused(503, 'unavailable'));
    const call = this.#answer(request).catch(() => refused(500, 'internal'));
    this.#calls.add(call);
    return call.finally(() => this.#calls.delete(call));
  };

  /** Refuses new calls and waits for the admitted ones, so the conversation and the store can close after it. */
  async close(): Promise<void> {
    this.#closing = true;
    await Promise.all(this.#calls);
  }

  async #answer(request: Request): Promise<Response> {
    const envelope = await envelopeOf(request);
    if (!envelope) return refused(400, 'bad_envelope');
    let outcome: WidgetOutcome<RenderWidgetResult>;
    try {
      outcome = await this.#render(envelope);
    } catch (error) {
      if (!(error instanceof HostMcpTaskAssertionError)) throw error;
      if (error.code !== 'task_inactive' && error.code !== 'toolset_not_offered') return refused(401, 'unauthorized');
      outcome = widgetTaskInactive();
    }
    if (outcome.ok) this.#options.changed();
    return Response.json(outcome);
  }

  async #render(envelope: Envelope): Promise<WidgetOutcome<RenderWidgetResult>> {
    const { server, serverUrl, conversation, store } = this.#options;
    const { taskId, agentRef } = await verifyHostMcpTaskAssertion(server, {
      assertion: envelope.assertion, issuer: new URL(serverUrl).origin, audience: WIDGET_TOOLSET_AUDIENCE, toolset: WIDGET_TOOLSET_ID,
    });
    const args = validateWidgetArgs(envelope.arguments, WIDGET_CATALOG);
    if (!args.ok) return args;
    const attempt = await server.tasks.attempt(taskId);
    if (!attempt || attempt.cancellation !== undefined || (attempt.status !== 'claimed' && attempt.status !== 'running')) return widgetTaskInactive();
    // No await from here to the commit: the store checks K8 and writes in one synchronous step.
    return store.writeWidget(args.value, conversation.widgetCaller(taskId, agentRef));
  }
}
