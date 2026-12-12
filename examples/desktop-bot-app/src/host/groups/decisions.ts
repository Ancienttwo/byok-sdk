/**
 * Per-topic decision log derivation (#3049 item 2): projects every answered K8 question,
 * decision card (`ask_user.single_choice`), confirmation card (`confirmable_action`), and
 * resolved tool approval under a topic's roots across all Bots working the topic, oldest first.
 */
import { turnForIntent, turnIntentKey, type Card, type CollaborationState, type Turn } from '@byok-sdk/bot-collaboration/host-kit';
import type { TaskApprovalSnapshot } from '@byok-sdk/server';
import { taskId, type LedgerState } from '@byok-sdk/server/execution-core';
import { hash } from '@byok-sdk/server/execution-core/canonical';

export type TopicDecisionKind = 'choice' | 'text' | 'approve' | 'decline';
export type TopicDecisionBy = 'owner' | 'expiry' | 'rule';

/** One answered question, decision card, confirmation card, or tool approval under a topic's roots. */
export interface TopicDecision {
  readonly at: number;
  readonly botId: string;
  readonly kind: TopicDecisionKind;
  readonly question: string;
  /** Chosen option label (`choice`), typed text (`text`), or `'approve'` / `'decline'` for approvals. */
  readonly answer: string;
  readonly by: TopicDecisionBy;
  readonly consequence?: string;
  readonly note?: string;
}

type Question = CollaborationState['questions'][string];
type DecisionLedger = Pick<LedgerState, 'intents' | 'executions'>;
type DecisionState = Pick<CollaborationState, 'turns' | 'questions' | 'cards'>;

export interface TopicDecisionsInput {
  readonly ledger: DecisionLedger;
  readonly state: DecisionState;
  readonly rootsByBot: ReadonlyMap<string, ReadonlySet<string>>;
  readonly approvalsByTask?: ReadonlyMap<string, TaskApprovalSnapshot>;
}

export interface TopicTaskOwner {
  readonly botId: string;
  readonly endedAt?: number;
}

/** Confirmation card TTL in K8 (`packages/bot-collaboration/src/rules/outcome.ts`). */
const CARD_TTL_MS = 86_400_000;

/**
 * Who answered a K8 question. Reads K8's `answeredBy` once Job A lands; until then always `'owner'`.
 * Flip here when Job A adds `Question.answeredBy`.
 */
function questionAnsweredBy(_question: Question): TopicDecisionBy {
  return 'owner';
}

function parseIso(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function turnStartAt(turn: Turn | undefined, ledger: DecisionLedger): number | undefined {
  if (!turn) return undefined;
  const intent = ledger.intents[hash(turnIntentKey(turn))];
  const attempt = intent && ledger.executions[intent.taskId]?.attempt;
  return parseIso(attempt?.offeredAt) ?? parseIso(attempt?.claimedAt) ?? turn.endedAt;
}

/**
 * Expands each Bot's topic roots through answered questions on any thread of that Bot
 * (including child threads opened under the topic), so chained questions, confirmation cards,
 * and tool approvals inside an `answer` continuation stay under the topic.
 */
export function expandTopicRoots(
  state: Pick<CollaborationState, 'turns' | 'questions'>,
  rootsByBot: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, Set<string>> {
  const expanded = new Map<string, Set<string>>();
  for (const [botId, roots] of rootsByBot) expanded.set(botId, new Set(roots));
  let grew = true;
  while (grew) {
    grew = false;
    for (const question of Object.values(state.questions)) {
      if (question.answer === undefined) continue;
      const origin = state.turns[question.turnId];
      if (!origin) continue;
      const roots = expanded.get(origin.botId);
      if (!roots?.has(origin.root)) continue;
      const answerRoot = hash(['answer', question.id]);
      if (!roots.has(answerRoot)) {
        roots.add(answerRoot);
        grew = true;
      }
    }
  }
  return expanded;
}

/** Task ids executed for Turns under the topic's (expanded) roots, mapped to their Bot and Turn end time. */
export function topicTaskTurns(
  ledger: DecisionLedger,
  state: Pick<CollaborationState, 'turns'>,
  rootsByBot: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, TopicTaskOwner> {
  const tasks = new Map<string, TopicTaskOwner>();
  for (const intent of Object.values(ledger.intents)) {
    const turn = turnForIntent(state.turns, intent.key);
    if (!turn || !rootsByBot.get(turn.botId)?.has(turn.root)) continue;
    const owner: TopicTaskOwner = {
      botId: turn.botId,
      ...(turn.endedAt === undefined ? {} : { endedAt: turn.endedAt }),
    };
    for (let gen = 0; gen <= intent.generation; gen++) {
      const id = gen === intent.generation ? intent.taskId : taskId(intent.key, gen);
      if (gen === intent.generation || Object.hasOwn(ledger.executions, id)) tasks.set(id, owner);
    }
  }
  return tasks;
}

function questionDecision(question: Question, origin: Turn, state: DecisionState, ledger: DecisionLedger): TopicDecision {
  const answer = question.answer!;
  const answerTurn = state.turns[hash(['answer', question.id])];
  const at = turnStartAt(answerTurn, ledger) ?? origin.endedAt ?? turnStartAt(origin, ledger) ?? 0;
  const by = questionAnsweredBy(question);
  if (question.value.answerKind === 'single_choice') {
    const option = question.value.options.find(candidate => candidate.id === answer)!;
    return {
      at, botId: origin.botId, kind: 'choice', question: question.value.question, answer: option.label, by,
      ...(option.consequence === undefined ? {} : { consequence: option.consequence }),
    };
  }
  return { at, botId: origin.botId, kind: 'text', question: question.value.question, answer, by };
}

function cardDecision(card: Card, origin: Turn, state: DecisionState, ledger: DecisionLedger): TopicDecision {
  const resultTurn = state.turns[hash(['action_result', card.id])];
  const at = turnStartAt(resultTurn, ledger) ?? origin.endedAt ?? Math.max(0, card.expiresAt - CARD_TTL_MS);
  const kind = card.state === 'confirmed' ? 'approve' : 'decline';
  return { at, botId: origin.botId, kind, question: card.action.summary, answer: kind, by: 'owner' };
}

/** Derives the topic's answered decisions across all Bots under the topic's roots, oldest first. */
export function topicDecisions(input: TopicDecisionsInput): TopicDecision[] {
  const { ledger, state, approvalsByTask } = input;
  const expanded = expandTopicRoots(state, input.rootsByBot);
  const inTopic = (turn: Turn | undefined): turn is Turn =>
    turn !== undefined && expanded.get(turn.botId)?.has(turn.root) === true;

  const entries: Array<{ readonly decision: TopicDecision; readonly tie: string }> = [];

  for (const question of Object.values(state.questions)) {
    if (question.answer === undefined) continue;
    const origin = state.turns[question.turnId];
    if (!inTopic(origin)) continue;
    entries.push({ decision: questionDecision(question, origin, state, ledger), tie: `q:${question.id}` });
  }

  for (const card of Object.values(state.cards)) {
    if (card.state !== 'confirmed' && card.state !== 'rejected') continue;
    const origin = state.turns[card.turnId];
    if (!inTopic(origin)) continue;
    entries.push({ decision: cardDecision(card, origin, state, ledger), tie: `c:${card.id}` });
  }

  if (approvalsByTask && approvalsByTask.size > 0) {
    const taskTurns = topicTaskTurns(ledger, state, expanded);
    for (const [id, owner] of taskTurns) {
      const snapshot = approvalsByTask.get(id);
      if (!snapshot) continue;
      for (const [index, item] of snapshot.items.entries()) {
        if (item.status !== 'approved' && item.status !== 'rejected') continue;
        const kind = item.status === 'approved' ? 'approve' : 'decline';
        const at = parseIso(item.resolvedAt) ?? owner.endedAt ?? 0;
        entries.push({
          decision: { at, botId: owner.botId, kind, question: item.summary ?? '', answer: kind, by: 'owner' },
          tie: `a:${id}:${item.approvalId ?? index}`,
        });
      }
    }
  }

  entries.sort((a, b) => a.decision.at - b.decision.at || a.tie.localeCompare(b.tie));
  return entries.map(entry => entry.decision);
}
