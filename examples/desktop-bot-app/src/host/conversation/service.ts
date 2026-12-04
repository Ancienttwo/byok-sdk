import path from 'node:path';
import type { TurnCancelResult } from '@byok-sdk/bot-collaboration/host-kit';
import { RequiredSkillsSchema } from '@byok-sdk/protocol';
import { buildReportEnvelope, REPORT_LAYOUT_SCHEMA_VERSION } from '@byok-sdk/protocol/report-layout';
import type { ByokServer } from '@byok-sdk/server';
import type { BotSkillRefusal, BotToolsetRefusal } from '../../bridge/domains/bot.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { Conversation } from '../k8/conversation.ts';
import type { CheckBotSkills } from '../settings/skills-controller.ts';
import { StoreConflictError, UserBotToolsetsSchema, WidgetActionInputError, type HostStore } from '../store/store.ts';
import type { BotProfile, TurnRecord } from '../store/types.ts';
import type { PendingApprovals } from '../task-links.ts';
import type { ConversationBrand, ModelChoice, RolePreset } from './catalog.ts';
import { DraftFollowers, type DraftTarget } from './drafts.ts';
import { readMemoryFiles } from './memory.ts';
import { groupThreads, mainThreadId, ThreadIndex } from '../threads/project.ts';
import type { BoardView, BotMemory } from './types.ts';
import {
  botPreview, botViews, conversationItems, showsEnd, turnEnd, type BotPreview, type ReportPlacement, type ThreadView, type WorkingTask,
} from './view.ts';

export type { BoardView };

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value === '') throw new BridgeError('invalid_params', `${name} must be a non-empty string`);
  return value;
};
const record = (params: unknown, method: string): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new BridgeError('invalid_params', `${method} needs an object`);
  return params as Record<string, unknown>;
};

function selectedToolsets(input: unknown): readonly string[] {
  if (Array.isArray(input) && input.length === 0) return [];
  const result = UserBotToolsetsSchema.safeParse(input);
  if (!result.success) throw new BridgeError('invalid_params', result.error.issues[0]!.message);
  return result.data;
}

function selectedSkills(input: unknown): readonly string[] {
  if (Array.isArray(input) && input.length === 0) return [];
  const result = RequiredSkillsSchema.safeParse(input);
  if (!result.success) throw new BridgeError('invalid_params', result.error.issues[0]!.message);
  return result.data;
}

/**
 * The Bot of an owner command on one thread. Phase 1: only a Bot's `main` takes owner input and clears; a delegation
 * thread is answered by the Bot that delegated it (#2711). The thread is always named, never implied.
 */
function ownerThread(value: Record<string, unknown>, method: string): string {
  const botId = text(value.botId, 'botId');
  const threadId = text(value.threadId, 'threadId');
  if (threadId !== mainThreadId(botId)) throw new BridgeError('invalid_params', `${method}: thread ${threadId} takes no owner input`);
  return botId;
}

type CheckToolsets = (ids: readonly string[], revision?: string) => BotToolsetRefusal | undefined;

/**
 * The Host side of the conversation UI: validates the renderer's params once, runs the store-first commands of
 * {@link Conversation} and K8's owner commands, and projects the view model. Every change the view reads (commands,
 * consumed wakes and messages, drafts) calls `changed`, the Host's view-change signal, and the renderer reads again.
 */
export class ConversationService {
  readonly #conversation: Conversation;
  readonly #store: HostStore;
  readonly #server: Pick<ByokServer, 'tasks'>;
  readonly #roles: readonly RolePreset[];
  readonly #models: () => readonly ModelChoice[];
  readonly #drafts: DraftFollowers;
  /** The server's terminal of each ended Turn's task, by Turn id, read once: a terminal never changes. */
  readonly #terminals = new Map<string, { readonly reason?: string; readonly at: number }>();
  /** Each task's creation time, by task id: it never changes. */
  readonly #created = new Map<string, number>();
  readonly #pendingApprovals: () => Promise<PendingApprovals>;
  readonly #changed: () => void;
  readonly #agentHomes: string;
  readonly #checkToolsets: CheckToolsets;
  readonly #archived: (botId: string) => Promise<void>;

  constructor(options: {
    conversation: Conversation; store: HostStore; server: Pick<ByokServer, 'tasks'>; brand: Pick<ConversationBrand, 'roles'>;
    /** The catalog's current choices: it changes when the keys profiles do. */
    models: () => readonly ModelChoice[]; changed: () => void;
    /** The directory of the Agent homes, one per Bot id. */
    agentHomes: string;
    checkToolsets: CheckToolsets;
    /** The pending approvals of the activity domain's tracked tasks (`TaskLinks.approvals`). */
    pendingApprovals: () => Promise<PendingApprovals>;
    /** After a Bot's archive committed: its Host-side leftovers go (the external-operations session, profile and screenshots). */
    archived: (botId: string) => Promise<void>;
  }) {
    this.#archived = options.archived;
    this.#pendingApprovals = options.pendingApprovals;
    this.#changed = options.changed;
    this.#agentHomes = options.agentHomes;
    this.#conversation = options.conversation;
    this.#store = options.store;
    this.#server = options.server;
    this.#roles = options.brand.roles;
    this.#checkToolsets = options.checkToolsets;
    this.#models = options.models;
    this.#drafts = new DraftFollowers(options.server, () => this.changed());
  }

  /** Something the view reads changed. */
  changed(): void {
    this.#changed();
  }

  close(): void {
    this.#drafts.close();
  }

  /**
   * The workspace (`board.view`, DESIGN.md §23): the rail, the board's thread groups, and with a Bot selected its
   * thread groups and one thread's conversation (`threadId` null: its `main`). One snapshot of K8 and the store feeds
   * them all, so the rail, the groups, the header and the thread cards never disagree.
   */
  async view(params: unknown): Promise<BoardView> {
    const { botId, threadId } = record(params, 'board.view');
    if ((botId !== null && typeof botId !== 'string') || (threadId !== null && typeof threadId !== 'string') || (botId === null && threadId !== null)) {
      throw new BridgeError('invalid_params', 'board.view needs { botId: string | null, threadId: string | null }, threadId null without a Bot');
    }
    const state = this.#conversation.bot.snapshot();
    const asked = new Set(Object.values(state.questions).map(question => question.turnId));
    const approvals = await this.#pendingApprovals();
    const owners = this.#conversation.taskOwners();
    const approvalsByTurn = new Map<string, number>();
    for (const [taskId, list] of approvals.byTask) {
      const turnId = owners.get(taskId)?.turnId;
      if (turnId !== undefined) approvalsByTurn.set(turnId, (approvalsByTurn.get(turnId) ?? 0) + list.length);
    }
    const rows = this.#store.bots();
    const records = new Map(rows.map(row => [row.id, this.#store.turns(row.id)] as const));
    const index = new ThreadIndex({ bots: rows, state, records, times: this.#store.entryTimes(), approvals: approvalsByTurn });
    const activities = new Map(rows.flatMap(row => {
      const activity = index.activity(row.id);
      return activity === undefined ? [] : [[row.id, activity] as const];
    }));
    const bots = botViews(rows, state, {
      previews: await this.#previews(asked), pendingApprovals: approvals.byBot,
      mainThreadIds: new Map(rows.map(row => [row.id, mainThreadId(row.id)])), activities,
    });
    const listed = bots.filter(bot => !bot.archived).map(bot => bot.id);
    const groups = index.groups(listed, { omitIdle: true });
    const selected = bots.find(bot => bot.id === botId);
    const thread = selected ? index.thread(threadId ?? selected.mainThreadId) : undefined;
    const open = thread ? Object.values(state.turns).filter(turn =>
      turn.botId === thread.botId && turn.conclusion === undefined && index.threadOf(turn.botId, turn.id) === thread.id) : [];
    const intents = open.flatMap(turn => {
      const intent = this.#conversation.bot.core.intent(turn.id);
      return intent ? [{ turn, intent }] : [];
    });
    // Drafts follow the selected thread's running Turns only.
    this.#drafts.follow(intents.flatMap(({ turn, intent }) => {
      if (intent.phase !== 'inflight') return [];
      const target: DraftTarget = { turnId: turn.id, taskId: intent.taskId, deviceId: intent.execution.deviceId, agentRef: intent.execution.payload.agentRef };
      return [target];
    }));
    let view: ThreadView | undefined;
    if (selected && thread && thread.botId === selected.id) {
      const mine = (turnId: string) => index.threadOf(selected.id, turnId) === thread.id;
      const main = thread.origin === 'main';
      const ended = (records.get(selected.id) ?? []).filter(turn => mine(turn.turnId));
      const taskReasons = new Map<string, string>();
      for (const { turnId } of ended.filter(turn => turn.projection.conclusion !== 'succeeded')) {
        const reason = (await this.#terminal(turnId))?.reason;
        if (reason !== undefined) taskReasons.set(turnId, reason);
      }
      const tasks = new Map<string, WorkingTask>();
      for (const { turn, intent } of intents) {
        const startedAt = await this.#startedAt(intent.taskId);
        tasks.set(turn.id, {
          taskId: intent.taskId, deviceId: intent.execution.deviceId, ...(startedAt === undefined ? {} : { startedAt }),
          approvals: approvals.byTask.get(intent.taskId) ?? [],
        });
      }
      // Owner input and clears are `main`'s in phase 1; a reply is its Turn's thread's.
      const entries = this.#store.transcript(selected.id).filter(entry => entry.kind === 'reply' ? mine(entry.turnId) : main);
      view = conversationItems(thread, {
        entries, ended, open, widgets: this.#store.widgets(selected.id).filter(widget => mine(widget.turnId)),
        reports: await this.#reports(selected.id, mine),
        questions: Object.values(state.questions).filter(question => state.turns[question.turnId]?.botId === selected.id && mine(question.turnId)),
        drafts: this.#drafts.drafts(), taskReasons, tasks, cards: index.cards(selected.id, thread.id),
      });
    }
    return {
      bots, roles: this.#roles, models: this.#models(), groups,
      needsYou: groups.find(group => group.status === 'needs_you')?.total ?? 0,
      ...(selected ? { bot: { botId: selected.id, groups: groupThreads(index.threads(selected.id)) } } : {}),
      ...(view ? { thread: view } : {}),
      busy: bots.some(bot => bot.state === 'working' || bot.state === 'profile_updating' || bot.state === 'runtime_unavailable'),
    };
  }

  /** Creates a Bot under the renderer's id (reused on retry) or edits one. K8's snapshot rules and the catalog judge it. */
  async saveBot(params: unknown, checkSkills: CheckBotSkills): Promise<null | BotToolsetRefusal | BotSkillRefusal> {
    const value = record(params, 'bot.save');
    const profile: BotProfile = {
      id: text(value.id, 'id'), name: text(value.name, 'name'), role: text(value.role, 'role'), persona: text(value.persona, 'persona'), model: text(value.model, 'model'),
    };
    const selection = value.toolsets === undefined ? undefined : selectedToolsets(value.toolsets);
    const revision = selection === undefined ? undefined : text(value.toolsetsRevision, 'toolsetsRevision');
    const prior = this.#store.roster().bots.find(bot => bot.id === profile.id);
    const model = this.#models().find(choice => choice.id === profile.model);
    const effective = selection ?? prior?.toolsets ?? [];
    if (effective.length > 0 && model?.mcpToolsets !== true) {
      return { ok: false, code: 'mcp_toolset_model_unsupported', message: `Model ${profile.model} does not support MCP toolsets` };
    }
    if (effective.length > 0 || revision !== undefined) {
      const refusal = this.#checkToolsets(effective, revision);
      if (refusal) return refusal;
    }
    const skills = value.skills === undefined ? undefined : selectedSkills(value.skills);
    const skillsRevision = skills === undefined && value.skillsRevision === undefined
      ? undefined : text(value.skillsRevision, 'skillsRevision');
    const effectiveSkills = skills ?? prior?.skills ?? [];
    if (effectiveSkills.length > 0 && model?.skills !== true) {
      return { ok: false, code: 'skill_model_unsupported', message: `Model ${profile.model} does not support skills` };
    }
    if (effectiveSkills.length > 0 || skillsRevision !== undefined) {
      const refusal = checkSkills(effectiveSkills, skillsRevision);
      if (refusal) return refusal;
    }
    if (value.dreaming !== undefined && typeof value.dreaming !== 'boolean') throw new BridgeError('invalid_params', 'dreaming must be a boolean');
    const dreaming = value.dreaming ?? prior?.dreaming;
    await this.#conversation.saveBot({
      ...profile,
      ...(selection === undefined ? {} : { toolsets: selection }),
      ...(skills === undefined ? {} : { skills }),
      ...(dreaming === false ? { dreaming: false as const } : {}),
    });
    this.changed();
    return null;
  }

  async archiveBot(params: unknown): Promise<null> {
    const id = text(record(params, 'bot.archive').id, 'id');
    await this.#conversation.archiveBot(id);
    await this.#archived(id);
    this.changed();
    return null;
  }

  async send(params: unknown): Promise<{ turnId: string }> {
    const value = record(params, 'thread.send');
    const botId = ownerThread(value, 'thread.send');
    const turnId = await this.#conversation.send(text(value.actionId, 'actionId'), botId, text(value.text, 'text'));
    this.changed();
    return { turnId };
  }

  clear(params: unknown): null {
    const value = record(params, 'thread.clear');
    this.#conversation.clear(text(value.actionId, 'actionId'), ownerThread(value, 'thread.clear'));
    this.changed();
    return null;
  }

  async cancel(params: unknown): Promise<TurnCancelResult & { drainError?: { message: string } }> {
    const result = await this.#conversation.bot.cancelTurn(text(record(params, 'thread.cancel').turnId, 'turnId'));
    if ('drainError' in result) {
      console.error('Cancellation committed; drain failed. Failed jobs remain pending for retry on the next drain.', result.drainError);
    }
    this.changed();
    // Only the cancellation outcome and a fixed summary cross the renderer boundary.
    return {
      turnId: result.turnId, result: result.result,
      ...(result.conclusion === undefined ? {} : { conclusion: result.conclusion }),
      ...('drainError' in result ? { drainError: { message: 'Cancellation completed. Some background work will be retried.' } } : {}),
    };
  }

  async cancelCard(params: unknown): Promise<null> {
    await this.#conversation.bot.cancelCard(text(record(params, 'thread.cancelCard').cardId, 'cardId'));
    this.changed();
    return null;
  }

  async act(params: unknown): Promise<{ turnId: string } | null> {
    const value = record(params, 'thread.act');
    if (Object.keys(value).length !== 5 || !Object.hasOwn(value, 'values')) {
      throw new BridgeError('invalid_params', 'thread.act needs botId, itemKey, action, actionKey and values');
    }
    const botId = text(value.botId, 'botId');
    const itemKey = text(value.itemKey, 'itemKey');
    const action = text(value.action, 'action');
    const actionKey = text(value.actionKey, 'actionKey');

    if (itemKey.startsWith('q')) {
      const values = record(value.values, 'Question action values');
      if (action !== 'answer' || Object.keys(values).length !== 1) {
        throw new BridgeError('invalid_params', 'A question action must be answer with { answer }');
      }
      await this.#conversation.bot.answer(text(itemKey.slice(1), 'questionId'), text(values.answer, 'answer'));
      this.changed();
      return null;
    }
    if (itemKey.startsWith('w')) {
      let turnId: string;
      try {
        turnId = await this.#conversation.submitWidgetAction({ botId, widgetId: itemKey, action, actionKey, values: value.values });
      } catch (error) {
        if (error instanceof WidgetActionInputError) throw new BridgeError('invalid_params', error.message);
        throw error;
      }
      this.changed();
      return { turnId };
    }
    throw new BridgeError('invalid_params', 'Unknown conversation item kind');
  }

  /** A Bot's memory files in its Agent home and its last dream. An archived Bot keeps its home, so it answers too. */
  async memory(params: unknown): Promise<BotMemory> {
    const botId = text(record(params, 'bot.memory').botId, 'botId');
    if (!this.#store.bots().some(bot => bot.id === botId)) throw new StoreConflictError(`Unknown Bot ${botId}`);
    const last = this.#conversation.bot.snapshot().dreams?.bots[botId]?.last;
    return {
      ...(await readMemoryFiles(path.join(this.#agentHomes, botId))),
      lastDream: last === undefined ? null : {
        outcome: last.outcome, at: new Date(last.at).toISOString(),
        ...(last.reason === undefined ? {} : { reason: last.reason }),
        ...(last.template === undefined ? {} : { template: last.template, fallback: last.fallback }),
      },
      nextDream: null,
    };
  }

  /**
   * The Bot's reports with their L1 envelopes, built from the stored payloads (ADR-056 D5). Compose and retry store only
   * a payload whose envelope L1 builds, so a refusal here is a Host defect: it is logged, and that one report is placed
   * without an envelope so that the rest of the conversation is still shown. Only the reports of the shown thread's
   * Turns are built.
   */
  async #reports(botId: string, keep: (turnId: string) => boolean): Promise<ReportPlacement[]> {
    return Promise.all(this.#store.reports(botId).filter(report => keep(report.turnId)).map(async report => {
      const envelope = await buildReportEnvelope(report.payload, report.subjects).catch((error: unknown) => {
        console.error(`Report ${report.id} of Bot ${botId} is stored with a payload whose envelope L1 refuses; it is shown without one.`, error);
        return null;
      });
      return { anchor: report.anchor, item: { kind: 'report' as const, key: report.id, rev: report.rev, schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, envelope } };
    }));
  }

  /** Each Bot's rail preview: its latest entry, or a later Turn that ended with a status row once its end time is known. */
  async #previews(asked: ReadonlySet<string>): Promise<Map<string, BotPreview>> {
    const { entries, turns } = this.#store.latest();
    const latest = new Map(entries.map(entry => [entry.botId, entry]));
    // `turns` is in conversation order, so the last status row of a Bot wins.
    const ended = new Map<string, TurnRecord>();
    for (const record of turns) if (showsEnd(record, asked)) ended.set(record.botId, record);
    const previews = new Map<string, BotPreview>();
    for (const botId of new Set([...latest.keys(), ...ended.keys()])) {
      const record = ended.get(botId);
      const at = record && (await this.#terminal(record.turnId))?.at;
      const preview = botPreview(latest.get(botId), record && at !== undefined ? { conclusion: turnEnd(record, undefined).conclusion, at } : undefined);
      if (preview) previews.set(botId, preview);
    }
    return previews;
  }

  /**
   * The server's terminal of an ended Turn's task: its display reason and when it ended (epoch ms). Kept once the task
   * has its result; `undefined` while it has none or K8 no longer holds the Turn's intent.
   */
  async #terminal(turnId: string): Promise<{ readonly reason?: string; readonly at: number } | undefined> {
    const known = this.#terminals.get(turnId);
    if (known) return known;
    const intent = this.#conversation.bot.core.intent(turnId);
    if (!intent) return undefined;
    const task = await this.#server.tasks.get(intent.taskId);
    if (task?.result === undefined) return undefined;
    const terminal = { ...(task.result.reason === undefined ? {} : { reason: task.result.reason }), at: Date.parse(task.updatedAt) };
    this.#terminals.set(turnId, terminal);
    return terminal;
  }

  /** When the server created a task (epoch ms), or `undefined` before it is offered. */
  async #startedAt(taskId: string): Promise<number | undefined> {
    const known = this.#created.get(taskId);
    if (known !== undefined) return known;
    const task = await this.#server.tasks.get(taskId);
    if (!task) return undefined;
    const at = Date.parse(task.createdAt);
    this.#created.set(taskId, at);
    return at;
  }
}
