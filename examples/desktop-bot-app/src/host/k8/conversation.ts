import { createHash } from 'node:crypto';
import { BotCollaboration, botLedgerOptions, TeamModeError, teamSnapshot as checkTeamSnapshot, type AgentMessageInput, type MessageServer,
  type TeamSnapshot } from '@byok-sdk/bot-collaboration';
import { historyRowFromTurn, RetentionRefused, type CardConnector, type ContextTurn, type OutcomeOffer } from '@byok-sdk/bot-collaboration/host-kit';
import type { DueWake } from '@byok-sdk/server';
import { HostLedger, type ExecutionTemplate, type Json } from '@byok-sdk/server/execution-core';
import type { CardPort } from '../effects/connector.ts';
import type { EffectsOffer } from '../effects/offer.ts';
import type { HostStore } from '../store/store.ts';
import type { TaskOwner } from '../task-links.ts';
import type { BotProfile, InputEntry, Roster, TurnProjection, WidgetActionSubmission, WidgetCaller } from '../store/types.ts';

type BotServer = ConstructorParameters<typeof BotCollaboration>[0] & MessageServer;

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
  /**
   * The Host's external operations (ADR-058): what K8 offers a Bot Turn, and the connector of its confirmed cards, given
   * K8's side of it. K8 may start a card while it recovers, so the port answers from the moment K8 exists.
   */
  readonly effects: { readonly offer: EffectsOffer; connector(port: CardPort): CardConnector };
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
const confirmableActions = (offer: OutcomeOffer): ReadonlySet<string> => new Set(offer.confirmable?.map(spec => spec.action));
/** The Bot and Turn of a card, while its Bot is not archived. */
function cardOwner(bot: BotCollaboration, cardId: string): { botId: string; turnId: string } | undefined {
  const { cards, turns, team } = bot.snapshot();
  const card = cards[cardId];
  const turn = card && turns[card.turnId];
  if (!turn || team.bots[turn.botId]?.archived) return undefined;
  return { botId: turn.botId, turnId: turn.id };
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
  /**
   * The confirmable actions of the offer K8 holds. K8 refuses a draft choice for an action its offer lacks, and the
   * settings change before the offer does, so the choices name only these.
   */
  private offered: ReadonlySet<string> = new Set();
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
    const offer = options.effects.offer.offer();
    const ledger = new HostLedger(options.ledgerFile, `product:${options.productId}`, botLedgerOptions);
    let bot: BotCollaboration;
    try {
      bot = new BotCollaboration(options.server, ledger, {
        botId: options.execution.payload.agentRef.agentId, execution: options.execution, models: { ...options.models },
        team: 'external', dreaming: options.dreaming, readOnlyToolsets: options.readOnlyToolsets,
        // No routine actions (#1499 s1.4); `confirmable_action` only with the external operations the settings register.
        outcome: offer,
        draftChoices: botId => {
          const offered = bound().offered;
          return Object.fromEntries(Object.entries(options.effects.offer.choices(botId)).filter(([action]) => offered.has(action)));
        },
        connector: options.effects.connector({
          owner: cardId => cardOwner(bound().bot, cardId),
          settle: (cardId, outcome) => bound().bot.settleCard(cardId, outcome),
        }),
        history: input => bound().history(input),
        onOutbox: signal => bound().settle(signal),
        ...(options.now ? { now: options.now } : {}),
      });
    } catch (error) {
      ledger.close();
      throw error;
    }
    conversation = new Conversation(options, bot);
    conversation.offered = confirmableActions(offer);
    try {
      await conversation.applyRoster(options.store.roster());
      await bot.recover();
      for (const input of options.store.unboundInputs()) {
        const turnId = bot.inputRoot(input.actionId, { threadId: bot.mainThreadId(input.botId) })
          ?? await bot.input(input.actionId, input.text, { threadId: bot.mainThreadId(input.botId) });
        options.store.bindInput(input.actionId, turnId);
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
   * One user send, keyed by the renderer's action id (reused on retry). The transcript entry commits before K8 sees the
   * input; an input whose K8 commit is unknown is finished at the next open through `inputRoot`. Returns the Turn id.
   */
  async send(actionId: string, botId: string, text: string): Promise<string> {
    return this.sendInput(this.options.store.recordInput(actionId, botId, text));
  }

  /** The store returns the original input on replay, even if the action is gone from the current widget. */
  async submitWidgetAction(submission: WidgetActionSubmission): Promise<string> {
    return this.sendInput(this.options.store.recordWidgetAction(submission));
  }

  private async sendInput({ actionId, botId, text, turnId: bound }: InputEntry): Promise<string> {
    if (bound !== undefined) return bound;
    // Threads come to the desktop with #2711; until then every input goes to the Bot's main thread.
    const turnId = await this.bot.input(actionId, text, { threadId: this.bot.mainThreadId(botId) });
    this.options.store.bindInput(actionId, turnId);
    return turnId;
  }

  /** Advances the Bot's context epoch. Frozen Turns, K8 cards and questions are untouched. */
  clear(actionId: string, botId: string): void { this.options.store.recordClear(actionId, botId); }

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
        if (!turn || turn.conclusion !== undefined || turn.botId !== agentRef.agentId) return undefined;
        if (turn.delegationId === undefined) return turn;
        // K8 records a delegation's cancel before the intent's.
        const delegation = delegations[turn.delegationId];
        return delegation && !delegation.cancel && !delegation.verdict ? turn : undefined;
      },
      inputRoot: (actionId, botId) => this.bot.inputRoot(actionId, { threadId: this.bot.mainThreadId(botId) }),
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

  /** The Host's offer changed (external operations settings): Turns frozen from now on take it. */
  async offerChanged(): Promise<void> {
    const offer = this.options.effects.offer.offer();
    await this.bot.setOffer(offer);
    this.offered = confirmableActions(offer);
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
   * K8 `history`: the thread's ended Turns after the Bot's clear epoch, with the reply the user saw; `threadId: null` (a dream)
   * reads every thread. A Turn recorded without a thread (a room seat, or one from before threads) is no thread's history.
   * Projections flush first.
   */
  private async history({ botId, threadId, turnId }: { botId: string; threadId: string | null; turnId: string }): Promise<readonly ContextTurn[]> {
    await this.bot.core.flushProjections((id, value) => this.deliver(id, value));
    return this.options.store.history(botId, turnId)
      .filter(turn => turn.projection.threadId !== undefined && (threadId === null || turn.projection.threadId === threadId))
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
