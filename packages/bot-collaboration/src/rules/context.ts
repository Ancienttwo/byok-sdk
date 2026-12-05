import { buildHandoffPack, type HandoffPackBudgets, type HandoffTurn } from '@byok-sdk/protocol';
import { TURN_SOURCES, type Card, type Question, type Rejection, type Turn } from './turn.js';
import { roomContext, type RoomMessage } from './rooms.js';
import { HISTORY_MAX_ITEMS, HISTORY_MAX_BYTES, HISTORY_OMITTED_NOTICE, historyWindow, fitHistory } from './history.js';
import { crossBotRequest, delegationBlock, instructionOverhead, isCrossBot, openDelegationsContext } from './delegation.js';
import { ownerMainTurn, ROOM_SYSTEM_PROMPT, systemPrompt, type ContextRoutine, type ContextState } from './schema.js';
import { autonomyOf } from './autonomy.js';
import { forwardRefs, forwardTargets, REACTION_CONTEXT_MAX, REACTION_EXCERPT_MAX_CHARS, reactionMessageKey, THREAD_BACKGROUND_TURNS, turnReactionRefs,
  type ThreadsState } from './threads.js';
import type { UserInput } from './coalesce.js';
import type { AcceptedReply } from './delegation.js';
import { watchContextPack, type WatchContext } from './watches.js';

/**
 * The frozen ContextPack and instruction as pure rules (#739 D1). The caller gives the history; no function
 * here reads stored Turn rows. A Host can read the history from the device ledger or from an external authority.
 */
/**
 * One Bot's history, oldest first. `turns` holds the current Turn; the Turn id selects it.
 * For a frozen Bot Turn, give only this Bot's rows: its Turns, the cards and questions of its Turns,
 * and its rejected actions that no Turn consumed. `room` holds a seat Turn's room messages from an external authority.
 */
export interface ContextHistory {
  readonly turns: readonly (Turn | ContextTurn)[]; readonly cards: readonly Card[]; readonly questions: readonly Question[];
  readonly rejected: readonly Rejection[]; readonly room?: readonly RoomMessage[];
  /**
   * ADR-057 D4: the background of a thread's first Turn, trimmed first when the budget is short. A `bot` thread gets the
   * last THREAD_BACKGROUND_TURNS Turns of the thread that opened it, from the same history source; a `delegation` thread
   * gets the reply convention.
   */
  readonly background?: readonly unknown[];
  /**
   * #2751: the owner's reactions on this thread's messages changed since the previous ended Turn, newest first,
   * bounded to `REACTION_CONTEXT_MAX`.
   */
  readonly reactions?: readonly string[];
}
/**
 * One history row of a ContextPack. An external history authority gives its rows in this shape (#739 Q4a).
 * `reply` is the reply text that the user saw for this Turn (#1318). Only an external authority gives it; K8 stores no reply text.
 */
export interface ContextTurn {
  id: string; root: string;
  /** ADR-057 D4: the row's thread. A row of another thread refuses the whole history. */
  threadId: string;
  source: Turn['source']; request: string; hop: number; status: Turn['status'];
  conclusion?: string; outcomeSummary: string[]; reply?: string;
}
const SOURCES = new Set<string>(TURN_SOURCES.filter(source => source !== 'room_slot'));
const STATUSES = new Set<string>(['queued', 'processing', 'succeeded', 'failed', 'blocked', 'delivered']);
/**
 * Checks rows from an external authority. A row in another shape, or of another thread than `threadId`, refuses the whole
 * history. `threadId: null` admits any thread: a dream reads every thread of its Bot.
 */
export function contextTurns(value: unknown, threadId: string | null): ContextTurn[] {
  const fail = (): never => { throw new Error('Invalid injected history'); };
  if (!Array.isArray(value)) fail();
  return (value as unknown[]).map(row => {
    const r = (row ?? fail()) as Record<string, unknown>;
    const text = (key: string) => typeof r[key] === 'string' ? r[key] as string : fail();
    if (!SOURCES.has(text('source')) || !STATUSES.has(text('status')) || !Number.isSafeInteger(r.hop) || (r.hop as number) < 0
      || r.conclusion !== undefined && typeof r.conclusion !== 'string' || r.reply !== undefined && typeof r.reply !== 'string'
      || !Array.isArray(r.outcomeSummary) || r.outcomeSummary.some(key => typeof key !== 'string')) fail();
    if (threadId !== null && text('threadId') !== threadId) fail();
    return { id: text('id'), root: text('root'), threadId: text('threadId'), source: r.source as Turn['source'], request: text('request'), hop: r.hop as number,
      status: r.status as Turn['status'], ...(r.conclusion === undefined ? {} : { conclusion: r.conclusion as string }),
      outcomeSummary: [...r.outcomeSummary as string[]], ...(r.reply === undefined ? {} : { reply: r.reply as string }) };
  });
}
/**
 * One history row from a `bot-turn:<id>` projection value and the reply text that the user saw, for an external authority.
 * The row passes `contextTurns`.
 */
export function historyRowFromTurn(projection: Turn & { readonly owner: string; readonly reply?: string }): ContextTurn {
  const { conclusion, ...row } = contextTurn(projection);
  return { ...row, ...(conclusion === undefined ? {} : { conclusion }) };
}
function contextTurn(turn: Turn | ContextTurn): ContextTurn & { conclusion: string | undefined } {
  if (turn.threadId === undefined) throw new Error('A room seat Turn is not a history row');
  return { id: turn.id, root: turn.root, threadId: turn.threadId, source: turn.source, request: turn.request, hop: turn.hop, status: turn.status, conclusion: turn.conclusion,
    outcomeSummary: 'outcomeSummary' in turn ? [...turn.outcomeSummary]
      : turn.outcome && typeof turn.outcome === 'object' && !Array.isArray(turn.outcome) ? Object.keys(turn.outcome) : [],
    ...('reply' in turn && turn.reply !== undefined ? { reply: turn.reply } : {}) };
}
/** One history row as a turn of the handoff pack. Its text goes in `lines`, and the rest stays whole in `meta`. */
export function handoffTurn(turn: Turn | ContextTurn): HandoffTurn {
  const { id, root, threadId: _thread, source, request, hop, status, conclusion, outcomeSummary, reply } = contextTurn(turn);
  return { lines: [{ speaker: source, text: request }, ...(reply === undefined ? [] : [{ speaker: 'bot', text: reply }])],
    meta: { id, root, hop, status, ...(conclusion === undefined ? {} : { conclusion }), outcomeSummary } };
}
/** The bytes of a pack of `turns` turns with nothing in it. */
export function handoffFrameBytes(turns: number): number {
  return Buffer.byteLength(JSON.stringify({ omittedTurns: turns, earlier: [], recent: [] }), 'utf8');
}
/**
 * `crossRequest` is the framed Request section of a Cross-Bot Turn; its background is trimmed too (§3.7). `watch` is the
 * Host's watch context: a Bot Turn outside a room gets the `watches` section (ADR-059 D9).
 */
export function turnContext<R extends ContextRoutine>(state: ContextState, history: ContextHistory, turn: Turn, turnLimit = HISTORY_MAX_ITEMS,
  maxBytes = HISTORY_MAX_BYTES, crossRequest?: string, routines: readonly R[] = [], handoff = DEFAULT_HANDOFF_BUDGETS, watch?: WatchContext) {
  const team = state.team;
  const ownRejections = history.rejected;
  const shared = { teamNotes: crossRequest === undefined ? team.notes : [...team.notes],
    roster: Object.values(team.bots).filter(b => !b.archived).map(b => ({ id: b.id, name: b.name, role: b.role, mainBot: b.mainBot })),
    rejectedActions: ownRejections.slice(-turnLimit), rooms: Object.values(team.rooms).map(({ messages: _messages, visibleFrom: _visibility, ...room }) => room),
    ...threadContext(state, turn),
    ...(turn.source === 'bot_request' ? { delegation: delegationBlock(state, turn) } : {}),
    ...(ownerMainTurn(state, turn.botId, turn) ? { openDelegations: openDelegationsContext(state, turn) } : {}),
    ...(watch && turn.source !== 'room_slot' ? { watches: watchContextPack(state, turn.botId, watch) } : {}) };
  if (turn.source === 'room_slot') {
    const result = { ...shared, ...roomContext(team, turn, turnLimit, history.room) };
    result.historyWindow.maxBytes = maxBytes;
    result.historyWindow.omittedRejections = ownRejections.length - shared.rejectedActions.length;
    return fitHistory(result, result.room.messages, turn.request);
  }
  const background = history.background ? [...history.background] : undefined;
  return contextPack(history, turnLimit, turn.id, maxBytes, true, background ? { ...shared, threadBackground: background } : shared,
    { ...(crossRequest === undefined ? {} : { request: crossRequest, background: [shared.rooms, shared.teamNotes] }), ...(background ? { leading: [background] } : {}) },
    routines.filter(row => row.owner === turn.botId), handoff);
}
/**
 * ADR-057: the Turn's own thread, and the open threads that its owner inputs can be forwarded to (D4b). A room seat has no
 * thread. The thread record is the only source of its title.
 */
function threadContext(state: ContextState, turn: Turn) {
  const thread = turn.threadId === undefined ? undefined : state.threads[turn.threadId];
  if (!thread) return {};
  const targets = forwardRefs(turn).length ? forwardTargets(state, turn) : [];
  return { thread: { id: thread.id, title: thread.title, origin: thread.origin },
    ...(targets.length ? { forwardTargets: targets.map(id => ({ id, title: state.threads[id]!.title })) } : {}) };
}
/** Reply convention of a `delegation` thread's first Turn (D4): the background of a `bot_request`. */
export const DELEGATION_BACKGROUND = 'This thread answers another Bot\'s delegation. Your messageEgress reply returns to that Bot as its delegation reply.';
export interface InstructionLimits {
  turnLimit: number;
  /** The Request and the ContextPack without its Bot `history`. */
  contextMaxBytes: number;
  instructionMaxBytes: number;
  /** The Bot `history`. Default: `DEFAULT_HANDOFF_BUDGETS`. */
  handoff?: HandoffPackBudgets;
}
/**
 * The frozen instruction. A Cross-Bot Turn fits `instructionMaxBytes` as a whole.
 * `actions` narrows the Bot Turn prompt to those actions (`promptActions`). Absent: `SYSTEM_PROMPT`. `watch` adds the watch
 * guidance to every Bot Turn but a hit Turn, whose request carries its own (ADR-059 D7, D9).
 */
export function turnInstruction<R extends ContextRoutine>(state: ContextState, history: ContextHistory, turn: Turn, limits: InstructionLimits,
  routines: readonly R[] = [], actions?: readonly string[], watch?: WatchContext) {
  const basePrompt = turn.source === 'room_slot' ? ROOM_SYSTEM_PROMPT : systemPrompt(actions, turn.source === 'watch' ? undefined : watch?.connection);
  const prompt = autonomyOf(state.team.bots[turn.botId]) === 'observe'
    ? `${basePrompt}\n\nYou are in observe mode. Cross-Bot delegate actions will not be sent; they are recorded as observations.` : basePrompt;
  const cross = isCrossBot(turn);
  const request = cross ? crossBotRequest(state, turn) : turn.request;
  const context = turnContext(state, history, turn, limits.turnLimit,
    cross ? limits.instructionMaxBytes - instructionOverhead(prompt) : limits.contextMaxBytes, cross ? request : undefined, routines, limits.handoff, watch);
  return { context, instruction: `${prompt}\n\nRequest:\n${request}\n\nContextPack:\n${JSON.stringify(context)}` };
}
/** The stored Turn and row tables that a Bot's history selects from. */
export interface BotHistoryState {
  readonly threads: Readonly<ThreadsState['threads']>; readonly turns: Readonly<Record<string, Turn>>; readonly cards: Readonly<Record<string, Card>>;
  readonly questions: Readonly<Record<string, Question>>; readonly rejected: readonly Rejection[];
  readonly reactions?: Readonly<ThreadsState['reactions']>;
  readonly inputs?: Readonly<Record<string, Pick<UserInput, 'request'>>>;
  readonly replies?: Readonly<Record<string, Pick<AcceptedReply, 'turnId' | 'body'>>>;
}
function reactionExcerpt(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const chars = [...collapsed];
  return chars.length <= REACTION_EXCERPT_MAX_CHARS ? collapsed : `${chars.slice(0, REACTION_EXCERPT_MAX_CHARS - 1).join('').trimEnd()}…`;
}
/**
 * #2751: owner reaction lines on `turn`'s thread whose `seq` is greater than the previous ended Turn's `endSeq`, newest
 * first, bounded to `REACTION_CONTEXT_MAX`. Reply excerpts come from `injected` (external history) or stored reply bodies.
 */
function threadReactions(state: BotHistoryState, turn: Turn, threadTurns: readonly Turn[], injected?: readonly ContextTurn[], viewer?: string): string[] {
  if (turn.threadId === undefined || !state.reactions) return [];
  let prevEndSeq = -1;
  for (const row of threadTurns) {
    if (row.id !== turn.id && row.endSeq !== undefined && row.endSeq > prevEndSeq) prevEndSeq = row.endSeq;
  }
  const replyBodies = new Map<string, string>();
  for (const reply of Object.values(state.replies ?? {})) if (reply.body !== undefined) replyBodies.set(reply.turnId, reply.body);
  for (const row of injected ?? []) if (row.reply !== undefined) replyBodies.set(row.id, row.reply);
  const items: Array<{ seq: number; order: number; line: string }> = [];
  for (const row of threadTurns) {
    for (const ref of turnReactionRefs(row)) {
      const key = reactionMessageKey(ref);
      const byViewer = Object.hasOwn(state.reactions, key) ? state.reactions[key] : undefined;
      if (!byViewer) continue;
      const entries = viewer !== undefined ? (Object.hasOwn(byViewer, viewer) ? [byViewer[viewer]!] : []) : Object.values(byViewer);
      for (const entry of entries) {
        if (entry.seq <= prevEndSeq || entry.emoji.length === 0) continue;
        const emojis = entry.emoji.join(' ');
        if (ref.inputId !== undefined) {
          const raw = row.inputIds ? state.inputs?.[ref.inputId]?.request : row.request;
          const excerpt = raw === undefined ? '' : reactionExcerpt(raw);
          items.push({ seq: entry.seq, order: items.length,
            line: excerpt ? `Owner reacted ${emojis} to their message: "${excerpt}"` : `Owner reacted ${emojis} to their message` });
        } else {
          const raw = replyBodies.get(row.id);
          const excerpt = raw === undefined ? '' : reactionExcerpt(raw);
          items.push({ seq: entry.seq, order: items.length,
            line: excerpt ? `Owner reacted ${emojis} to your reply: "${excerpt}"` : `Owner reacted ${emojis} to your reply` });
        }
      }
    }
  }
  items.sort((a, b) => b.seq - a.seq || b.order - a.order);
  return items.slice(0, REACTION_CONTEXT_MAX).map(item => item.line);
}
/**
 * The thread that a Turn's background reads (D4): the parent thread of a `bot` thread's first Turn. Any other Turn reads
 * none; a `delegation` thread's first Turn gets `DELEGATION_BACKGROUND` instead.
 */
export function backgroundThread(state: Pick<ThreadsState, 'threads'>, turn: Pick<Turn, 'source' | 'threadId'>): string | undefined {
  return turn.source === 'thread_open' && turn.threadId !== undefined ? state.threads[turn.threadId]?.parentThreadId : undefined;
}
/**
 * One thread's history in ledger order (ADR-057 D4): the Turns, cards, questions and unconsumed rejected actions of the
 * Turn's own Bot and thread. A room seat has no thread, so it selects the seat rows of its Bot. `turn` takes its stored
 * position, or comes last when it is not stored. Select within the thread boundary before applying any count or byte window.
 * `injected` and `injectedBackground` are rows from an external authority; a row of another thread refuses the history.
 */
export function botHistory(state: BotHistoryState, turn: Turn, injected?: readonly ContextTurn[], room?: readonly RoomMessage[],
  injectedBackground?: readonly ContextTurn[], viewer?: string): ContextHistory {
  const mine = (row: Pick<Turn, 'botId' | 'threadId'> | undefined) => row?.botId === turn.botId && row.threadId === turn.threadId;
  const own = <T extends { turnId: string }>(rows: Readonly<Record<string, T>>) => Object.values(rows).filter(row => mine(state.turns[row.turnId]));
  if (injected?.some(row => row.threadId !== turn.threadId)) throw new Error('Invalid injected history');
  const parent = backgroundThread(state, turn);
  if (injectedBackground?.some(row => row.threadId !== parent)) throw new Error('Invalid injected history');
  const threadTurns = Object.values({ ...Object.fromEntries(Object.entries(state.turns).filter(([, row]) => mine(row))), [turn.id]: turn });
  const background = parent === undefined ? turn.source === 'bot_request' ? [DELEGATION_BACKGROUND] : undefined
    : (injectedBackground ?? Object.values(state.turns).filter(row => row.botId === turn.botId && row.threadId === parent))
      .slice(-THREAD_BACKGROUND_TURNS).map(handoffTurn);
  const reactions = threadReactions(state, turn, threadTurns, injected, viewer);
  return {
    // Injected rows replace the stored Turns. The current Turn always comes from this ledger.
    turns: injected ? [...injected.filter(row => row.id !== turn.id), turn] : threadTurns,
    cards: own(state.cards), questions: own(state.questions),
    rejected: state.rejected.filter(rejection => rejection.botId === turn.botId && rejection.threadId === turn.threadId && !rejection.consumedBy),
    ...(room ? { room } : {}), ...(background ? { background } : {}), ...(reactions.length ? { reactions } : {}),
  };
}
/**
 * The frozen instruction of a Bot Turn, from its own history. A Cross-Bot Turn fits `instructionMaxBytes` as a whole.
 * `injected` is the Bot's earlier history from an external authority. Cards, questions and rejected actions stay Host state.
 * `room` is a seat Turn's room messages from an external authority. `actions` narrows the prompt, as in `turnInstruction`.
 */
export function botTurnInstruction<R extends ContextRoutine>(state: ContextState & BotHistoryState, turn: Turn, limits: InstructionLimits,
  routines: readonly R[] = [], injected?: readonly ContextTurn[], room?: readonly RoomMessage[], actions?: readonly string[],
  injectedBackground?: readonly ContextTurn[], watch?: WatchContext, viewer?: string) {
  return turnInstruction(state, botHistory(state, turn, injected, room, injectedBackground, viewer), turn, limits, routines, actions, watch);
}
export const DEFAULT_CONTEXT_MAX_BYTES = HISTORY_MAX_BYTES;
export const DEFAULT_CONTEXT_TURN_LIMIT = 12;
export const DEFAULT_HANDOFF_BUDGETS: HandoffPackBudgets = { recentBytes: 40 * 1024, earlyBytes: 6 * 1024, totalBytes: 46 * 1024 };

/**
 * Snapshot views include the candidate as the newest turn of `history.recent`; an empty `recent` means it did not fit.
 * Frozen turn views keep it in Request. `maxBytes` bounds everything but `history`, which `handoff` bounds. `fit.request`
 * marks a Cross-Bot Turn, whose `history` gets only the bytes left in `maxBytes`.
 */
export function contextPack<T extends object = Record<never, never>, R = ContextRoutine>(history: ContextHistory, turnLimit = DEFAULT_CONTEXT_TURN_LIMIT,
  currentTurnId?: string, maxBytes = DEFAULT_CONTEXT_MAX_BYTES, separateRequest = false, shared: T = {} as T,
  fit: { request?: string; background?: unknown[][]; leading?: unknown[][] } = {}, routines: readonly R[] = [], handoff = DEFAULT_HANDOFF_BUDGETS) {
  if (!Number.isSafeInteger(turnLimit) || turnLimit < 1) throw new Error('Invalid ContextPack turn limit');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid ContextPack byte budget');
  const turns = history.turns;
  const current = currentTurnId === undefined ? turns.at(-1) : turns.find(turn => turn.id === currentTurnId);
  if (currentTurnId !== undefined && !current) throw new Error('Missing ContextPack candidate');
  const earlier = turns.filter(turn => turn.id !== current?.id);
  const rows = (separateRequest || !current ? earlier : [...earlier, current]).map(handoffTurn);
  const cards = [...history.cards], questions = [...history.questions];
  const pendingCard = (card: typeof cards[number]) => card.state === 'pending';
  const pendingQuestion = (question: typeof questions[number]) => question.answer === undefined && !question.closed;
  // Pending work has priority. Each category retains the K8a recent-12 bound.
  const recent = <T>(rows: T[], pending: (row: T) => boolean) => [
    ...rows.filter(row => !pending(row)), ...rows.filter(pending),
  ].slice(-Math.min(turnLimit, DEFAULT_CONTEXT_TURN_LIMIT));
  const selectedCards = recent(cards, pendingCard), selectedQuestions = recent(questions, pendingQuestion);
  const reactions = history.reactions?.length ? [...history.reactions] : undefined;
  const context = {
    ...shared,
    ...(reactions ? { reactions } : {}),
    historyWindow: { ...historyWindow('turns', 0, turnLimit, maxBytes),
      omittedCards: cards.length - selectedCards.length, omittedQuestions: questions.length - selectedQuestions.length,
      omittedPendingCards: cards.filter(pendingCard).length - selectedCards.filter(pendingCard).length,
      omittedPendingQuestions: questions.filter(pendingQuestion).length - selectedQuestions.filter(pendingQuestion).length,
      omittedRejections: history.rejected.filter(row => !row.consumedBy).length - Math.min(turnLimit, history.rejected.filter(row => !row.consumedBy).length),
    },
    rejectedActions: history.rejected.filter(row => !row.consumedBy).slice(-turnLimit),
    questions: selectedQuestions, cards: selectedCards,
    routines: [...routines],
  };
  const utf8 = (text: string) => Buffer.byteLength(text, 'utf8');
  const frame = handoffFrameBytes(rows.length);
  const cross = fit.request !== undefined;
  // The notice that `history` can add counts in `maxBytes`. A Cross-Bot Turn holds the `history` key and frame there too.
  const notice = utf8(`${HISTORY_OMITTED_NOTICE} `), key = utf8(',"history":');
  const fitted = fitHistory(context, [], fit.request ?? (separateRequest ? current!.request : ''), fit.background && [...fit.background, context.routines],
    notice + (cross ? key + frame : 0), fit.leading, reactions ? [reactions] : undefined);
  const window = fitted.historyWindow;
  // Required metadata can leave less than the frame. `metadataOverBudget` reports that, and it does not block.
  const totalBytes = cross ? Math.max(frame, Math.min(handoff.totalBytes, maxBytes - window.currentRequestBytes - utf8(JSON.stringify(fitted)) - notice - key))
    : handoff.totalBytes;
  const pack = buildHandoffPack(rows, { ...handoff, totalBytes });
  if (pack.omittedTurns > 0 && !window.notice?.startsWith(HISTORY_OMITTED_NOTICE)) {
    window.notice = [HISTORY_OMITTED_NOTICE, window.notice].filter(Boolean).join(' ');
  }
  return { ...fitted, history: pack };
}
