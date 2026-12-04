import { createHash } from 'node:crypto';
import { BotCollaboration, botLedgerOptions, TeamModeError, teamSnapshot as checkTeamSnapshot, type AgentMessageInput, type MessageServer,
  type TeamSnapshot } from '@byok-sdk/bot-collaboration';
import { historyRowFromTurn, RetentionRefused, ThreadError, type ContextTurn, type MessageRef } from '@byok-sdk/bot-collaboration/host-kit';
import type { DueWake } from '@byok-sdk/server';
import { HostLedger, type ExecutionTemplate, type Json } from '@byok-sdk/server/execution-core';
import type { HostStore } from '../store/store.ts';
import type { TaskOwner } from '../task-links.ts';
import type { BotProfile, InputEntry, Roster, TurnProjection, WidgetActionSubmission, WidgetCaller } from '../store/types.ts';

type BotServer = ConstructorParameters<typeof BotCollaboration>[0] & MessageServer;

/** The principal of every owner command of this Host: the one person at this device. Its last viewed positions decide `ready_for_review`. */
export const OWNER_PRINCIPAL = 'owner';

/** Retention keeps moved command records for K8's replay window, which K8 requires to be at least seven days. */
const RETENTION_MS = 7 * 86_400_000;

export interface ConversationOptions {
  /** The embedded server. Its `wake.consume` and `agentMessage.consume` must call this conversation's `consume` and `consumeMessage`. */
  readonly server: BotServer;
  readonly productId: string;
  /** The K8 ledger file, beside the Host store under `<hostStorageRoot>/host/`. The conversation opens and closes it. */
  readonly ledgerFile: string;
  readonly store: HostStore;
  /** K8's base template. Its `agentRef.agentId` names K8's default Bot, which every call here overrides. */
  readonly execution: ExecutionTemplate;
  /** The brand catalog as K8 `models`: a Bot's `model` is one of these keys. */
  readonly models: Readonly<Record<string, ExecutionTemplate>>;
  readonly readOnlyToolsets: readonly string[];
  /** K8's `dreaming` from the user's settings (`dreamingOption`): `false` turns dreaming off and ends open dream routines. */
  readonly dreaming: { readonly models: readonly string[] } | false;
  readonly now?: () => number;
}

/** The accepted reply of a Turn whose outcome committed, read back from the server and checked against K8's acceptance record. */
export class ReplyReadbackError extends Error {
  readonly turnId: string;
  constructor(turnId: string, reason: string) {
    super(`Reply of Turn ${turnId}: ${reason}`);
    this.turnId = turnId;
    this.name = 'ReplyReadbackError';
  }
}

function teamSnapshot(roster: Roster): TeamSnapshot {
  return { revision: roster.revision, bots: roster.bots.map(bot => ({ ...bot, mainBot: false })) };
}
function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

/**
 * K8 integration (#1499 s1.4): K8 `BotCollaboration` in `team: 'external'` mode with the Host store as team and history
 * authority. The store is written first and K8 second, so a restart can always finish a command from the store.
 */
export class Conversation {
  private readonly options: ConversationOptions;
  readonly bot: BotCollaboration;
  /** K8's current `models`: `options.models` until {@link setModels} replaces them. */
  private models: Readonly<Record<string, ExecutionTemplate>>;
  private constructor(options: ConversationOptions, bot: BotCollaboration) {
    this.options = options;
    this.bot = bot;
    this.models = options.models;
  }

  /** Opens K8, sends the store's roster, recovers K8 and finishes every send that the store holds but K8 may not. */
  static async open(options: ConversationOptions): Promise<Conversation> {
    let conversation: Conversation | undefined;
    const bound = () => {
      if (!conversation) throw new Error('Conversation is not open yet');
      return conversation;
    };
    const ledger = new HostLedger(options.ledgerFile, `product:${options.productId}`, botLedgerOptions);
    let bot: BotCollaboration;
    try {
      bot = new BotCollaboration(options.server, ledger, {
        botId: options.execution.payload.agentRef.agentId, owner: OWNER_PRINCIPAL, execution: options.execution, models: { ...options.models },
        team: 'external', dreaming: options.dreaming, readOnlyToolsets: options.readOnlyToolsets,
        // The template has no connectors, so no Turn is offered `confirmable_action` and no routine actions (#1499 s1.4).
        // A Bot splits work into its own threads and forwards owner input between them (ADR-057 D3, D4b).
        outcome: { actions: { turn: ['delegate', 'ask_user', 'open_thread', 'forward_to_thread'] } },
        connector: { start: () => { throw new Error('This Host has no connectors'); } },
        history: input => bound().history(input),
        onOutbox: signal => bound().settle(signal),
        ...(options.now ? { now: options.now } : {}),
      });
    } catch (error) {
      ledger.close();
      throw error;
    }
    conversation = new Conversation(options, bot);
    try {
      await conversation.applyRoster(options.store.roster());
      await bot.recover();
      for (const input of options.store.unboundInputs()) {
        try {
          await conversation.sendInput(input);
        } catch (error) {
          // The entry now keeps the refusal; the Host opens.
          if (!(error instanceof ThreadError)) throw error;
        }
      }
      await conversation.settle();
    } catch (error) {
      await conversation.close();
      throw error;
    }
    return conversation;
  }

  /** Server wake consumer. */
  consume(wake: DueWake, signal: AbortSignal): Promise<void> { return this.bot.consume(wake, signal); }
  /** Server Agent message consumer. */
  consumeMessage(input: AgentMessageInput): ReturnType<BotCollaboration['consumeMessage']> { return this.bot.consumeMessage(input); }

  /**
   * One user send to a thread, keyed by the renderer's action id (reused on retry). The transcript entry commits before
   * K8 sees the input; an input whose K8 commit is unknown is finished at the next open through `inputRoot`. Returns the
   * Turn id. A thread that is not the Bot's, or is closed, refuses before the store writes; one that closes after the
   * write refuses in K8, and the entry keeps K8's code (ADR-057 D4a: nothing moves to `main`).
   */
  async send(actionId: string, botId: string, threadId: string, text: string): Promise<string> {
    const thread = Object.hasOwn(this.bot.snapshot().threads, threadId) ? this.bot.snapshot().threads[threadId] : undefined;
    if (thread?.botId !== botId) throw new ThreadError('thread_bot_mismatch', 'The thread is not one of this Bot');
    if (thread.state !== 'open') throw new ThreadError('thread_closed', 'The thread is closed');
    return this.sendInput(this.options.store.recordInput(actionId, botId, threadId, text));
  }

  /** The store returns the original input on replay, even if the action is gone from the current widget. */
  async submitWidgetAction(submission: WidgetActionSubmission): Promise<string> {
    return this.sendInput(this.options.store.recordWidgetAction(submission));
  }

  /** Sends a stored input to K8 once; a refusal of its thread is recorded on the entry and thrown. */
  private async sendInput({ actionId, threadId, text, turnId: bound, refused }: InputEntry): Promise<string> {
    if (bound !== undefined) return bound;
    if (refused !== undefined) throw new ThreadError(refused as ThreadError['code'], 'K8 refused this input');
    const target = { threadId };
    let turnId: string;
    try {
      turnId = this.bot.inputRoot(actionId, target) ?? await this.bot.input(actionId, text, target);
    } catch (error) {
      if (error instanceof ThreadError) this.options.store.refuseInput(actionId, error.code);
      throw error;
    }
    this.options.store.bindInput(actionId, turnId);
    return turnId;
  }

  /** Advances one thread's context epoch. Frozen Turns, K8 cards and questions are untouched. */
  clear(actionId: string, botId: string, threadId: string): void { this.options.store.recordClear(actionId, botId, threadId); }

  /** ADR-057 D7: opens an owner thread under the renderer's request id (reused on retry). It starts no Turn. */
  openThread(botId: string, requestId: string, title: string): Promise<string> { return this.bot.openThread(botId, { requestId, title }); }

  /** ADR-057 D4a: K8 disposes of what is open in the thread. `main` and an open routine's thread refuse. */
  closeThread(threadId: string): Promise<void> { return this.bot.closeThread(threadId); }

  reopenThread(threadId: string): Promise<void> { return this.bot.reopenThread(threadId); }

  /** ADR-057 D6: the owner saw the thread up to now; its `ready_for_review` ends until another Turn ends. */
  markThreadViewed(threadId: string): Promise<number> { return this.bot.markThreadViewed(threadId); }

  /**
   * ADR-057 D4b: forwards an owner input or a Bot reply to a thread of any Bot. A Bot reply's body is the transcript's,
   * which K8 checks against the reply's `contentHash`. A repeat of the same message to the same thread is the same Turn.
   */
  forward(ref: MessageRef, target: { botId: string; threadId: string; note?: string; body?: string }): Promise<string> {
    return this.bot.forward(ref, target);
  }

  /**
   * Creates or edits a Bot: the store commits the roster, then K8 receives it. The candidate passes K8's own snapshot check
   * first, and a created or re-pointed Bot needs a catalog template, so K8 never refuses a committed roster at a later open.
   * A Bot whose template left the catalog later keeps it until it is re-pointed: K8 keeps that Bot's Turns blocked.
   */
  async saveBot(profile: BotProfile): Promise<void> {
    await this.applyRoster(this.options.store.saveBot(profile, (candidate, prior) => {
      checkTeamSnapshot(teamSnapshot(candidate));
      if (prior?.model !== profile.model && !Object.hasOwn(this.models, profile.model)) throw new Error(`Unavailable model: ${profile.model}`);
    }));
  }

  /** K8's side of a widget call from one task: its Turn while K8 has committed no cancel and no end for it. */
  widgetCaller(taskId: string, agentRef: { readonly agentId: string; readonly profileRevision: string }): WidgetCaller {
    return {
      activeTurn: () => {
        const intent = Object.values(this.bot.ledger.snapshot().intents).find(row => row.taskId === taskId);
        if (!intent || intent.conclusion !== undefined || intent.cancelReason !== undefined) return undefined;
        const frozen = intent.execution.payload.agentRef;
        if (frozen.agentId !== agentRef.agentId || frozen.profileRevision !== agentRef.profileRevision) return undefined;
        const { turns, delegations } = this.bot.snapshot();
        const turn = turns[intent.key];
        // A room seat Turn is in no thread, so nothing owns a widget it would render.
        if (!turn || turn.conclusion !== undefined || turn.botId !== agentRef.agentId || turn.threadId === undefined) return undefined;
        const active = { ...turn, threadId: turn.threadId };
        if (turn.delegationId === undefined) return active;
        // K8 records a delegation's cancel before the intent's.
        const delegation = delegations[turn.delegationId];
        return delegation && !delegation.cancel && !delegation.verdict ? active : undefined;
      },
      inputRoot: (actionId, threadId) => this.bot.inputRoot(actionId, { threadId }),
    };
  }

  /**
   * The Bot and Turn of each task K8's ledger holds, by task id. An intent's key is its Turn's id; its task id is the
   * current execution generation's, so a Turn that K8 runs again gets a new task id and the earlier one has no owner here.
   */
  taskOwners(): Map<string, TaskOwner> {
    const { turns } = this.bot.snapshot();
    const owners = new Map<string, TaskOwner>();
    for (const intent of Object.values(this.bot.ledger.snapshot().intents)) {
      const turn = turns[intent.key];
      owners.set(intent.taskId, turn ? { botId: turn.botId, turnId: turn.id } : { botId: intent.execution.payload.agentRef.agentId });
    }
    return owners;
  }

  /** K8 can retain a Bot execution when its model disappears, and open work keeps its frozen toolsets. */
  activeToolsetUses(): { botId: string; toolsets: readonly string[] }[] {
    const { intents, executions } = this.bot.ledger.snapshot();
    const { bots } = this.bot.snapshot().team;
    return [
      ...Object.values(bots).filter(bot => !bot.archived).map(bot => ({
        botId: bot.id,
        toolsets: [...(bot.toolsets ?? []), ...(bot.execution.payload.requiredToolsets ?? [])],
      })),
      ...Object.values(intents).filter(intent => intent.conclusion === undefined).map(({ execution, taskId }) => ({
        botId: execution.payload.agentRef.agentId,
        toolsets: [...(execution.payload.requiredToolsets ?? []), ...(executions[taskId]?.input.payload.requiredToolsets ?? [])],
      })),
    ];
  }

  /** A retained model or unfinished intent can still use a skill after its saved selection changes. */
  activeSkillUses(): { botId: string; skills: readonly string[] }[] {
    const { intents, executions } = this.bot.ledger.snapshot();
    const { bots } = this.bot.snapshot().team;
    return [
      ...Object.values(bots).filter(bot => !bot.archived).map(bot => ({
        botId: bot.id,
        skills: [...(bot.skills ?? []), ...(bot.execution.payload.requiredSkills ?? [])],
      })),
      ...Object.values(intents).filter(intent => intent.conclusion === undefined).map(({ execution, taskId }) => ({
        botId: execution.payload.agentRef.agentId,
        skills: [...(execution.payload.requiredSkills ?? []), ...(executions[taskId]?.input.payload.requiredSkills ?? [])],
      })),
    ];
  }

  /** Replaces K8's catalog. K8 refuses a catalog it cannot take and changes nothing; a Bot whose model left keeps its Turns blocked. */
  async setModels(models: Readonly<Record<string, ExecutionTemplate>>): Promise<void> {
    await this.bot.setModels(models);
    this.models = models;
  }

  /** Archives a Bot for good: the store commits the roster, then K8 receives it. */
  async archiveBot(id: string): Promise<void> { await this.applyRoster(this.options.store.archiveBot(id)); }

  async close(): Promise<void> {
    try {
      await this.bot.close();
    } finally {
      this.bot.ledger.close();
    }
  }

  /** Sends the roster. On `stale_team` the store wins: it moves the roster above K8's revision and sends it again. */
  private async applyRoster(roster: Roster): Promise<void> {
    if (roster.revision === 0) return;
    try {
      await this.bot.applyTeam(teamSnapshot(roster));
    } catch (error) {
      if (!(error instanceof TeamModeError) || error.code !== 'stale_team') throw error;
      await this.bot.applyTeam(teamSnapshot(this.options.store.raiseRevision(this.bot.snapshot().team.external!.revision)));
    }
  }

  /**
   * K8 `history`: the thread's ended Turns after the thread's clear epoch, with the reply the user saw; `threadId: null`
   * (a dream) reads every thread. A room seat Turn is in no thread and so in no history. Projections flush first.
   */
  private async history({ botId, threadId, turnId }: { botId: string; threadId: string | null; turnId: string }): Promise<readonly ContextTurn[]> {
    await this.bot.core.flushProjections((id, value) => this.deliver(id, value));
    return this.options.store.history(botId, threadId, turnId)
      .map(turn => historyRowFromTurn({ ...turn.projection, ...(turn.reply === undefined ? {} : { reply: turn.reply }) }));
  }

  /** Drains the projections into the store, then retains every root whose Turns ended there. */
  private async settle(signal?: AbortSignal): Promise<void> {
    await this.bot.core.flushProjections((id, value) => this.deliver(id, value));
    for (const root of this.options.store.retainableRoots()) {
      if (signal?.aborted) return;
      try {
        await this.bot.retain({ acknowledgedRoots: [root], now: (this.options.now ?? Date.now)(), retentionMs: RETENTION_MS });
      } catch (error) {
        // A root that a later Turn still uses stays until that Turn ends and is offered again.
        if (error instanceof RetentionRefused && error.code === 'protected_root') continue;
        throw error;
      }
      this.options.store.markRetained(root);
    }
  }

  /**
   * One projection. A `bot-turn:` value updates the Turn record. Its reply joins the transcript only when the intent
   * concluded `succeeded` with the reply's task id (#1499 R1); the body is the server's readback, checked against K8's
   * acceptance record. A throw keeps the projection for the next flush. K8 state holds every other projection's data.
   */
  private async deliver(id: string, value: Json): Promise<void> {
    if (!id.startsWith('bot-turn:')) return;
    const turn = value as unknown as TurnProjection;
    const intent = turn.conclusion === 'succeeded' ? this.bot.core.intent(turn.id) : undefined;
    const accepted = intent?.conclusion === 'succeeded' ? this.bot.snapshot().replies[intent.taskId] : undefined;
    if (!intent || !accepted || accepted.turnId !== turn.id) {
      this.options.store.recordTurn(turn);
      return;
    }
    const message = await this.options.server.tasks.agentMessage?.(intent.taskId, intent.execution.deviceId, intent.execution.payload.agentRef);
    if (!message) throw new ReplyReadbackError(turn.id, 'the server has no message for its task');
    if (message.disposition?.outcome !== 'accepted') throw new ReplyReadbackError(turn.id, 'the server has not accepted its message');
    const payload = message.payload;
    if (!('body' in payload) || typeof payload.body !== 'string') throw new ReplyReadbackError(turn.id, 'the message has no plaintext body');
    if (payload.messageId !== accepted.messageId || payload.contentHash !== accepted.contentHash || sha256(payload.body) !== accepted.contentHash) {
      throw new ReplyReadbackError(turn.id, 'the message does not match the accepted reply');
    }
    this.options.store.recordTurn(turn, { taskId: intent.taskId, text: payload.body });
  }
}
