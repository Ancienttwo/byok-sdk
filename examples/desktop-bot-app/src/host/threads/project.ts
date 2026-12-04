/**
 * The Host's thread projection for phase 1 (#2711, ADR-057 D5): which thread each Turn belongs to, each thread's facts,
 * and its status through {@link threadStatus}. K8 has no thread record yet, so a Bot's threads are its `main` and one
 * thread per cross-Bot delegation it received; a self-delegation is a continuation and stays in its thread. Phase 2
 * replaces the derivation with K8's `Thread` records and `threadStatus`; the shapes below are the bridge's.
 */
import type { CollaborationState, Delegation, Turn } from '@byok-sdk/bot-collaboration/host-kit';
import type { BotRow, TurnRecord } from '../store/types.ts';
import { THREAD_STATUSES, threadStatus, type ThreadFacts, type ThreadReason, type ThreadStatus, type OpenTurnFact } from './status.ts';

export type { ThreadReason, ThreadStatus };

/** Where a thread comes from. Phase 2 adds `owner`, `bot` and `routine` (ADR-057 D1). */
export type ThreadOrigin = 'main' | 'delegation';

/** One thread as the board, the Threads tab and a thread card show it. */
export interface ThreadSummary {
  /** Opaque to the renderer: it passes the id back and never parses it. */
  readonly id: string;
  readonly botId: string;
  readonly origin: ThreadOrigin;
  /** Null for `main`, which the renderer names. A delegation thread: its request's first line, at most 80 code points. */
  readonly title: string | null;
  /** A delegation thread: the Bot that delegated it, while K8 holds the delegation. */
  readonly from?: string;
  readonly status: ThreadStatus;
  readonly reason?: ThreadReason;
  /** The thread's latest transcript row, epoch ms; absent while it has none. */
  readonly at?: number;
}

/** One status group, only when it has threads. `total` counts the threads before {@link GROUP_LIMIT} cut them. */
export interface ThreadGroup {
  readonly status: ThreadStatus;
  readonly threads: readonly ThreadSummary[];
  readonly total: number;
}

/** What a Bot is doing now, for the conversation header's pill: its working thread, else one that needs the owner, else one that waits. */
export interface BotActivity {
  readonly status: 'working' | 'needs_you' | 'waiting';
  readonly threadId: string;
  readonly title: string | null;
}

/** A cross-Bot delegation a thread sent, shown as a card in that thread after `anchorTurnId`. */
export interface ThreadCardRef {
  readonly delegationId: string;
  readonly anchorTurnId: string;
  readonly thread: ThreadSummary;
}

/** A group lists at most this many threads (the most recent); Resolved grows with every finished delegation. */
export const GROUP_LIMIT = 50;
/** ADR-057 D1: a thread title has at most 80 code points. */
export const THREAD_TITLE_MAX = 80;

export const mainThreadId = (botId: string): string => `main:${botId}`;
const delegationThreadId = (delegationId: string): string => `delegation:${delegationId}`;

export interface ThreadSources {
  /** Every roster Bot, archived ones too: a card can name an archived Bot's thread. */
  readonly bots: readonly BotRow[];
  readonly state: Pick<CollaborationState, 'turns' | 'questions' | 'delegations'>;
  /** The store's Turn records of each Bot, in transcript order. */
  readonly records: ReadonlyMap<string, readonly TurnRecord[]>;
  /** The latest transcript time of each Turn's rows, and of each Bot's rows bound to no Turn yet. */
  readonly times: readonly { readonly botId: string; readonly turnId?: string; readonly at: number }[];
  /** Pending approvals by Turn id. */
  readonly approvals: ReadonlyMap<string, number>;
}

/** A delegation thread title: the request's first line, cut to {@link THREAD_TITLE_MAX} code points. */
export function threadTitle(request: string): string {
  const line = request.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length <= THREAD_TITLE_MAX ? line : `${chars.slice(0, THREAD_TITLE_MAX - 1).join('').trimEnd()}…`;
}

const blockedCode = (turn: Turn): string | undefined =>
  turn.status === 'blocked' || turn.held !== undefined || turn.profileFailure !== undefined
    ? turn.profileFailure?.reason ?? turn.blockedReason ?? turn.held ?? 'blocked'
    : undefined;

/**
 * One delegation thread's sources: K8's live delegation while it holds it, the target's `bot_request` Turn (its root),
 * and the reply entry of the sender's `bot_reply` Turn that reported it (its sender and verdict once K8 retained it).
 */
interface Chain {
  readonly botId: string; readonly root?: string; readonly request?: string; readonly live?: Delegation;
  /** The hop of the target's Turns in this thread: its sender's hop plus one, so never 0 (an owner-rooted Turn's). */
  readonly hop?: number;
  readonly reported?: { readonly from: string; readonly verdict: string };
}

/**
 * One projection of every thread, built once per `board.view`. Every status in it comes from {@link threadStatus}, so
 * the board, a Bot's Threads tab, a thread's header and a thread card always agree.
 */
export class ThreadIndex {
  readonly #summaries = new Map<string, ThreadSummary>();
  readonly #turnThread = new Map<string, string>();
  readonly #turns = new Map<string, Turn>();
  readonly #botOf = new Map<string, string>();
  readonly #sources: ThreadSources;

  constructor(sources: ThreadSources) {
    this.#sources = sources;
    const { state, bots, records } = sources;
    // Every Turn the Host knows: the store's records, then K8's live Turns over them.
    for (const list of records.values()) for (const record of list) this.#turns.set(record.turnId, record.projection);
    for (const turn of Object.values(state.turns)) this.#turns.set(turn.id, turn);

    const chains = new Map<string, Chain>();
    for (const delegation of Object.values(state.delegations)) {
      if (delegation.toBotId === delegation.fromBotId) continue;
      chains.set(delegation.id, { botId: delegation.toBotId, request: delegation.request, live: delegation });
    }
    for (const turn of this.#turns.values()) {
      if (turn.delegationId === undefined || chains.get(turn.delegationId)?.root !== undefined) continue;
      const known = chains.get(turn.delegationId);
      const request = known?.request ?? (turn.source === 'bot_request' ? turn.request : undefined);
      chains.set(turn.delegationId, { ...known, botId: turn.botId, root: turn.root, hop: turn.hop, ...(request === undefined ? {} : { request }) });
    }
    // The sender's report keeps every delegation it reported, also one refused at admission, which never had a
    // `bot_request` Turn: after K8 retention it is the only record of that delegation's target, request and verdict.
    for (const turn of this.#turns.values()) {
      for (const entry of turn.replies ?? []) {
        if (entry.from === turn.botId) continue;
        const known = chains.get(entry.delegationId);
        chains.set(entry.delegationId, {
          botId: entry.from, request: entry.request, ...known, reported: { from: turn.botId, verdict: entry.verdict },
        });
      }
    }
    // A Turn of a delegation thread has the thread's root and hop. Matching both keeps an A -> B -> A chain apart: A's
    // owner Turns (hop 0) and the replies they get stay in its `main`, the incoming thread's Turns have its hop.
    const chainKey = (botId: string, root: string, hop: number) => `${botId}\n${root}\n${hop}`;
    const chainsByRoot = new Map<string, string[]>();
    for (const [id, chain] of chains) {
      if (chain.root === undefined || chain.hop === undefined) continue;
      const key = chainKey(chain.botId, chain.root, chain.hop);
      chainsByRoot.set(key, [...(chainsByRoot.get(key) ?? []), id]);
    }

    const threadOfTurn = (turn: Turn, depth = 0): string => {
      const known = this.#turnThread.get(turn.id);
      if (known !== undefined) return known;
      let thread = mainThreadId(turn.botId);
      if (turn.delegationId !== undefined) thread = delegationThreadId(turn.delegationId);
      else {
        // A Bot reply belongs to the thread that sent the delegation it reports, while K8 holds that delegation.
        const reported = turn.replies?.map(entry => state.delegations[entry.delegationId]?.fromTurnId).find(id => id !== undefined);
        const origin = reported === undefined ? undefined : this.#turns.get(reported);
        const sameRoot = chainsByRoot.get(chainKey(turn.botId, turn.root, turn.hop));
        if (origin && origin.botId === turn.botId && depth < 8) thread = threadOfTurn(origin, depth + 1);
        else if (sameRoot?.length === 1) thread = delegationThreadId(sameRoot[0]!);
      }
      this.#turnThread.set(turn.id, thread);
      return thread;
    };
    for (const turn of this.#turns.values()) threadOfTurn(turn);

    const times = new Map<string, number>();
    const at = (thread: string, value: number) => times.set(thread, Math.max(times.get(thread) ?? 0, value));
    for (const row of sources.times) at(row.turnId === undefined ? mainThreadId(row.botId) : this.threadOf(row.botId, row.turnId), row.at);

    const facts = new Map<string, { -readonly [K in keyof ThreadFacts]: ThreadFacts[K] }>();
    const factsOf = (thread: string): { -readonly [K in keyof ThreadFacts]: ThreadFacts[K] } => {
      let entry = facts.get(thread);
      if (!entry) facts.set(thread, entry = { closed: false, open: [], questions: [], approvals: 0, delegations: [] });
      return entry;
    };
    const queues = new Map<string, Turn[]>();
    for (const turn of Object.values(state.turns)) {
      if (turn.conclusion !== undefined) continue;
      const fact: OpenTurnFact = { turnId: turn.id, ...(blockedCode(turn) === undefined ? {} : { blocked: blockedCode(turn)! }) };
      const thread = factsOf(threadOfTurn(turn));
      thread.open = [...thread.open, fact];
      thread.approvals += sources.approvals.get(turn.id) ?? 0;
      queues.set(turn.botId, [...(queues.get(turn.botId) ?? []), turn]);
    }
    for (const question of Object.values(state.questions)) {
      const turn = state.turns[question.turnId];
      if (question.answer !== undefined || !turn) continue;
      const thread = factsOf(threadOfTurn(turn));
      thread.questions = [...thread.questions, question.value.question];
    }
    for (const delegation of Object.values(state.delegations)) {
      if (delegation.status === 'resolved' || delegation.toBotId === delegation.fromBotId) continue;
      const from = this.#turns.get(delegation.fromTurnId);
      if (!from) continue;
      const thread = factsOf(threadOfTurn(from));
      thread.delegations = [...thread.delegations, { botId: delegation.toBotId, threadId: delegationThreadId(delegation.id) }];
    }

    const add = (botId: string, id: string, origin: ThreadOrigin, title: string | null, extra: { from?: string; closed: boolean; verdict?: string }) => {
      const thread = factsOf(id);
      thread.closed = extra.closed;
      if (extra.verdict !== undefined) thread.verdict = extra.verdict;
      const time = times.get(id);
      this.#botOf.set(id, botId);
      this.#summaries.set(id, {
        id, botId, origin, title, ...(extra.from === undefined ? {} : { from: extra.from }),
        status: 'idle', ...(time === undefined ? {} : { at: time }),
      });
    };
    for (const bot of bots) add(bot.id, mainThreadId(bot.id), 'main', null, { closed: false });
    for (const [id, chain] of chains) {
      const live = chain.live;
      const from = live?.fromBotId ?? chain.reported?.from;
      const verdict = live === undefined ? chain.reported?.verdict : live.verdict;
      add(chain.botId, delegationThreadId(id), 'delegation', threadTitle(chain.request ?? ''), {
        ...(from === undefined ? {} : { from }),
        closed: live === undefined || live.status === 'resolved',
        ...(verdict === undefined ? {} : { verdict }),
      });
    }

    // The Bot's one writer queue: another thread's open Turns that run before this thread's first.
    for (const [id, summary] of this.#summaries) {
      const thread = factsOf(id);
      const queue = queues.get(summary.botId) ?? [];
      const first = queue.findIndex(turn => this.#turnThread.get(turn.id) === id);
      if (first >= 0) {
        const others = queue.filter((turn, index) => this.#turnThread.get(turn.id) !== id && (index < first || turn.status === 'processing'));
        const lead = others.find(turn => turn.status === 'processing') ?? others[0];
        if (lead) {
          const leadThread = this.#turnThread.get(lead.id)!;
          thread.ahead = { threadId: leadThread, title: this.#summaries.get(leadThread)?.title ?? null, turns: others.length };
        }
      }
      this.#summaries.set(id, { ...summary, ...threadStatus(thread) });
    }
  }

  /** The thread of one of the Bot's Turns; `main` for a Turn the Host does not know. */
  threadOf(botId: string, turnId: string): string {
    return this.#turnThread.get(turnId) ?? mainThreadId(botId);
  }

  thread(id: string): ThreadSummary | undefined {
    return this.#summaries.get(id);
  }

  /** The Bot's threads, `main` first. */
  threads(botId: string): ThreadSummary[] {
    return [...this.#summaries.values()].filter(thread => thread.botId === botId);
  }

  /** Every listed Bot's threads, grouped; `omitIdle` leaves idle threads out (the board: a Bot's idle threads are in its Threads tab). */
  groups(botIds: readonly string[], options: { readonly omitIdle?: boolean } = {}): ThreadGroup[] {
    const listed = new Set(botIds);
    return groupThreads([...this.#summaries.values()].filter(thread => listed.has(thread.botId)), options);
  }

  /** The header pill: the Bot's working thread, else the first that needs the owner, else the first that waits. */
  activity(botId: string): BotActivity | undefined {
    const threads = this.threads(botId);
    for (const status of ['working', 'needs_you', 'waiting'] as const) {
      const thread = threads.find(candidate => candidate.status === status);
      if (thread) return { status, threadId: thread.id, title: thread.title };
    }
    return undefined;
  }

  /**
   * The cross-Bot delegations `threadId` sent, each anchored after the Turn that sent it while K8 holds it, then after
   * the Bot reply that reported it (the store keeps that record).
   */
  cards(botId: string, threadId: string): ThreadCardRef[] {
    const cards = new Map<string, ThreadCardRef>();
    for (const delegation of Object.values(this.#sources.state.delegations)) {
      if (delegation.fromBotId !== botId || delegation.toBotId === botId || this.#turnThread.get(delegation.fromTurnId) !== threadId) continue;
      const thread = this.#summaries.get(delegationThreadId(delegation.id));
      if (thread) cards.set(delegation.id, { delegationId: delegation.id, anchorTurnId: delegation.fromTurnId, thread });
    }
    for (const record of this.#sources.records.get(botId) ?? []) {
      if (this.#turnThread.get(record.turnId) !== threadId) continue;
      for (const entry of record.projection.replies ?? []) {
        const thread = this.#summaries.get(delegationThreadId(entry.delegationId));
        if (thread && !cards.has(entry.delegationId)) cards.set(entry.delegationId, { delegationId: entry.delegationId, anchorTurnId: record.turnId, thread });
      }
    }
    return [...cards.values()];
  }
}

const recent = (a: ThreadSummary, b: ThreadSummary): number =>
  (b.at ?? -1) - (a.at ?? -1) || (a.origin === b.origin ? a.id.localeCompare(b.id) : a.origin === 'main' ? -1 : 1);

/** Threads in status groups, in {@link THREAD_STATUSES} order, most recent first; empty groups are left out. */
export function groupThreads(threads: readonly ThreadSummary[], options: { readonly omitIdle?: boolean } = {}): ThreadGroup[] {
  return THREAD_STATUSES.flatMap(status => {
    if (options.omitIdle && status === 'idle') return [];
    const members = threads.filter(thread => thread.status === status).sort(recent);
    return members.length === 0 ? [] : [{ status, threads: members.slice(0, GROUP_LIMIT), total: members.length }];
  });
}
