/**
 * Periodic cross-topic conflict check (item 8 of #3049). Every {@link CONFLICT_CHECK_MS} (2 hours), when at least two
 * unarchived topics had activity since the last check, the Host sends a snapshot of those topics to the Main Bot's
 * `main` on its own hidden root (not tied to a topic). The Main Bot's input and plain replies on that root are filtered
 * out of the conversation view; any `ask_user` question from it still reaches the owner as usual.
 */
import { randomUUID } from 'node:crypto';
import type { BotRuntimeAccess } from '@byok-sdk/bot-collaboration';
import { stateOf, turnForIntent, type CollaborationState } from '@byok-sdk/bot-collaboration/host-kit';
import type { ByokServer, TaskTimelineSnapshot } from '@byok-sdk/server';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { OWNER_PRINCIPAL, type Conversation } from '../k8/conversation.ts';
import type { HostStore } from '../store/store.ts';

/** How often the Host checks for conflicts across active topics; no user setting. */
export const CONFLICT_CHECK_MS = 2 * 60 * 60 * 1000;
/** Quota usage ratio at or above which a provider is flagged as low. */
export const LOW_QUOTA_RATIO = 0.8;

const FILES_PER_TOPIC_MAX = 50;
const FILE_PATH_KEYS = [
  'path', 'file', 'file_path', 'filePath', 'target_file', 'targetFile', 'filename', 'old_path', 'new_path', 'TargetFile', 'AbsolutePath',
] as const;
const FILE_LIST_KEYS = ['paths', 'files', 'file_paths', 'filePaths'] as const;

export interface ConflictCheckerOptions {
  readonly store: HostStore;
  readonly conversation: () => Conversation;
  readonly server: Pick<ByokServer, 'tasks'>;
  readonly runtime?: Pick<BotRuntimeAccess, 'accounts'>;
  readonly changed: () => void;
  readonly now?: () => number;
  readonly intervalMs?: number;
}

export interface ConflictCheckResult {
  readonly checked: boolean;
  readonly activeTopics: number;
  readonly turnId?: string;
}

export interface ProviderQuotaIssue {
  readonly provider: string;
  readonly status: 'low' | 'exhausted';
  readonly detail: string;
}

export interface ActiveTopicDigest {
  readonly topicId: string;
  readonly title: string;
  readonly groupName: string;
  readonly bots: readonly string[];
  readonly openThreads: readonly { readonly title: string; readonly bot: string; readonly status: string; readonly provider?: string }[];
  readonly files: readonly string[];
  readonly providers: readonly string[];
}

function isFilePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed !== '' && !trimmed.startsWith('http://') && !trimmed.startsWith('https://');
}

/** Extracts touched file paths from a task's folded activity timeline tool calls. */
export function filesFromTimeline(timeline: TaskTimelineSnapshot | undefined): string[] {
  if (!timeline) return [];
  const files = new Set<string>();
  for (const item of timeline.items) {
    if (item.kind !== 'tool' || item.input === null || typeof item.input !== 'object' || Array.isArray(item.input)) continue;
    const input = item.input as Record<string, unknown>;
    for (const key of FILE_PATH_KEYS) {
      const value = input[key];
      if (isFilePath(value)) files.add(value.trim());
    }
    for (const key of FILE_LIST_KEYS) {
      const list = input[key];
      if (!Array.isArray(list)) continue;
      for (const entry of list) if (isFilePath(entry)) files.add(entry.trim());
    }
  }
  return [...files];
}

function providerQuotaIssues(
  state: CollaborationState,
  conversation: Conversation,
  runtime: Pick<BotRuntimeAccess, 'accounts'> | undefined,
  now: number,
): Map<string, ProviderQuotaIssue> {
  const issues = new Map<string, ProviderQuotaIssue>();
  const exhaustedMarks = state.providers?.exhausted ?? {};
  const usage = state.providers?.usage ?? {};
  const templates = conversation.modelTemplates();
  for (const [key, template] of Object.entries(templates)) {
    const { target } = template.payload;
    if (target.lane !== 'harness') continue;
    const runtimeId = target.harnessId;
    const modelId = 'modelId' in target.selection ? target.selection.modelId : undefined;
    const accounts: (string | null)[] = [
      null,
      ...(runtime?.accounts?.(template.deviceId, runtimeId).filter(row => !row.paused).map(row => row.id) ?? []),
    ];
    let exhaustedCount = 0;
    let earliestReset: number | undefined;
    const availableLoads: number[] = [];
    for (const account of accounts) {
      const mark = exhaustedMarks[hash([template.deviceId, key, account])];
      if (mark && mark.until > now) {
        exhaustedCount += 1;
        earliestReset = earliestReset === undefined ? mark.until : Math.min(earliestReset, mark.until);
        continue;
      }
      const read = usage[hash([template.deviceId, runtimeId, account])];
      if (read?.kind !== 'available') continue;
      let worstRatio = 0;
      for (const window of read.windows) {
        if (window.scope !== undefined && window.scope.kind !== 'account' && window.scope.name !== modelId) continue;
        if (window.usedRatio > worstRatio) worstRatio = window.usedRatio;
      }
      if (read.rateLimited || worstRatio >= 1) {
        exhaustedCount += 1;
      } else {
        availableLoads.push(worstRatio);
      }
    }
    if (exhaustedCount === accounts.length) {
      issues.set(key, {
        provider: key,
        status: 'exhausted',
        detail: earliestReset === undefined ? 'exhausted (100% used)' : `exhausted until ${new Date(earliestReset).toISOString()}`,
      });
    } else if (exhaustedCount > 0) {
      issues.set(key, { provider: key, status: 'low', detail: `low (${exhaustedCount}/${accounts.length} accounts exhausted)` });
    } else if (availableLoads.length > 0) {
      const bestLoad = Math.min(...availableLoads);
      if (bestLoad >= LOW_QUOTA_RATIO) {
        issues.set(key, { provider: key, status: 'low', detail: `low (${Math.round(bestLoad * 100)}% used)` });
      }
    }
  }
  for (const mark of Object.values(exhaustedMarks)) {
    if (mark.until <= now || Object.hasOwn(templates, mark.provider) || issues.has(mark.provider)) continue;
    issues.set(mark.provider, {
      provider: mark.provider,
      status: 'exhausted',
      detail: `exhausted until ${new Date(mark.until).toISOString()}`,
    });
  }
  return issues;
}

function coordinatorProvider(state: CollaborationState, botId: string, fallbackModel: string): string {
  const cfg = state.providers?.configuration;
  return cfg?.bots?.[botId]?.coordinator ?? cfg?.coordinator ?? fallbackModel;
}

/** Formats the conflict-check input given to the Main Bot's `main` on its hidden root. */
export function conflictCheckPrompt(
  topics: readonly ActiveTopicDigest[],
  quotaIssues: ReadonlyMap<string, ProviderQuotaIssue>,
): string {
  const lines = [
    '[Cross-topic conflict check]',
    'Review the active topics below for:',
    '1. The same files touched by different topics',
    '2. Premises or decisions that contradict across topics',
    '3. Competition for the same low or exhausted provider quota',
    '',
    'If there is a conflict, ask the owner with ask_user naming the conflicting topics. Otherwise reply with one word (e.g. "OK").',
    '',
    'Active topics:',
  ];
  for (const topic of topics) {
    lines.push(`- Topic "${topic.title}" (group "${topic.groupName}"):`);
    lines.push(`  Bots: ${topic.bots.length ? topic.bots.join(', ') : 'none'}`);
    lines.push(`  Open threads: ${topic.openThreads.length
      ? topic.openThreads.map(t => `"${t.title}" (${t.bot}, ${t.status}${t.provider ? `, provider: ${t.provider}` : ''})`).join('; ')
      : 'none'}`);
    lines.push(`  Files touched: ${topic.files.length ? topic.files.join(', ') : 'none recorded'}`);
    const providers = topic.providers.map(provider => {
      const issue = quotaIssues.get(provider);
      return issue ? `${provider} (${issue.detail})` : provider;
    });
    lines.push(`  Providers in use: ${providers.length ? providers.join(', ') : 'none'}`);
  }
  const flagged = [...quotaIssues.values()].sort((a, b) => a.provider.localeCompare(b.provider));
  if (flagged.length) {
    lines.push('', 'Low or exhausted providers:');
    for (const issue of flagged) lines.push(`- ${issue.provider}: ${issue.detail}`);
  }
  return lines.join('\n');
}

export class ConflictChecker {
  readonly #store: HostStore;
  readonly #conversation: () => Conversation;
  readonly #server: Pick<ByokServer, 'tasks'>;
  readonly #runtime?: Pick<BotRuntimeAccess, 'accounts'>;
  readonly #changed: () => void;
  readonly #now: () => number;
  readonly #intervalMs: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<ConflictCheckResult> | undefined;
  #stopped = false;

  constructor(options: ConflictCheckerOptions) {
    this.#store = options.store;
    this.#conversation = options.conversation;
    this.#server = options.server;
    this.#runtime = options.runtime;
    this.#changed = options.changed;
    this.#now = options.now ?? Date.now;
    this.#intervalMs = options.intervalMs ?? CONFLICT_CHECK_MS;
  }

  start(): void {
    if (this.#timer !== undefined || this.#stopped) return;
    this.#timer = setInterval(() => {
      void this.checkNow().catch(error => {
        console.error('Cross-topic conflict check failed:', error);
      });
    }, this.#intervalMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await this.settled();
  }

  async settled(): Promise<void> {
    while (this.#running) await this.#running.catch(() => {});
  }

  /** Runs one conflict check pass immediately (used by the 2-hour timer and tests). */
  checkNow(): Promise<ConflictCheckResult> {
    if (this.#running) return this.#running;
    const run = this.#runOnce().finally(() => {
      if (this.#running === run) this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  async #runOnce(): Promise<ConflictCheckResult> {
    if (this.#stopped) return { checked: false, activeTopics: 0 };
    const mainBot = this.#store.bots().find(bot => !bot.archived);
    if (!mainBot) return { checked: false, activeTopics: 0 };

    const conversation = this.#conversation();
    const ledger = conversation.bot.ledger.snapshot();
    const state = stateOf(ledger.application);

    // Do not overlap a second conflict check while a prior conflict-check Turn is still running.
    const existingHidden = conversation.hiddenRoots(mainBot.id);
    if (Object.values(state.turns).some(turn => turn.botId === mainBot.id && turn.conclusion === undefined && existingHidden.get(turn.root) === 'conflict_check')) {
      return { checked: false, activeTopics: 0 };
    }

    const lastCheckAt = this.#store.conflictCheckAt();
    const now = this.#now();
    const groupsById = new Map(this.#store.groups().map(group => [group.id, group.name] as const));
    const botsById = new Map(this.#store.bots().map(bot => [bot.id, bot] as const));
    const botName = (id: string) => botsById.get(id)?.name ?? id;
    const threadTimes = this.#store.threadTimes();

    const tasksByTurn = new Map<string, Set<string>>();
    for (const intent of Object.values(ledger.intents)) {
      const turnId = turnForIntent(state.turns, intent.key)?.id ?? intent.key;
      const set = tasksByTurn.get(turnId) ?? new Set<string>();
      set.add(intent.taskId);
      tasksByTurn.set(turnId, set);
    }

    const active: ActiveTopicDigest[] = [];
    for (const topic of this.#store.liveTopics()) {
      const posts = this.#store.topicPosts(topic.id);
      const topicBots = this.#store.topicBots(topic.id);
      const rootsByBot = this.#store.topicRoots(topic.id);
      for (const row of topicBots) {
        const live = new Set<string>();
        for (const [root, ownerTopicId] of conversation.topicRoots(row.botId)) {
          if (ownerTopicId === topic.id) live.add(root);
        }
        if (live.size) rootsByBot.set(row.botId, live);
      }

      let activityAt = topic.created;
      for (const post of posts) if (post.at > activityAt) activityAt = post.at;

      const turnIds = new Set<string>();
      const taskIds = new Set<string>();
      const files = new Set<string>();
      const providers = new Set<string>();
      const openThreads: Array<{ title: string; bot: string; status: string; provider?: string }> = [];
      const seenThreads = new Set<string>();

      for (const row of topicBots) {
        const roots = rootsByBot.get(row.botId);
        if (!roots?.size) continue;
        const main = conversation.mainThreadId(row.botId);
        const storedTurns = this.#store.turns(row.botId).filter(turn => roots.has(turn.root));
        const liveTurns = Object.values(state.turns).filter(turn => turn.botId === row.botId && roots.has(turn.root));
        const rootOf = new Map(this.#store.turns(row.botId).map(turn => [turn.turnId, turn.root]));
        for (const entry of this.#store.transcript(main)) {
          if (entry.kind === 'reply' && roots.has(rootOf.get(entry.turnId) ?? '')) {
            if (entry.at > activityAt) activityAt = entry.at;
            taskIds.add(entry.taskId);
          }
        }
        let sawThreadOrTurnProvider = false;
        for (const turn of storedTurns) {
          turnIds.add(turn.turnId);
          if (turn.projection.endedAt !== undefined && turn.projection.endedAt > activityAt) activityAt = turn.projection.endedAt;
          if (turn.projection.provider !== undefined) {
            providers.add(turn.projection.provider);
            sawThreadOrTurnProvider = true;
          }
          for (const path of turn.projection.memoryWarning ?? []) files.add(path);
        }
        for (const turn of liveTurns) {
          turnIds.add(turn.id);
          if (turn.endedAt !== undefined && turn.endedAt > activityAt) activityAt = turn.endedAt;
          if (turn.provider !== undefined) {
            providers.add(turn.provider);
            sawThreadOrTurnProvider = true;
          }
          for (const path of turn.memoryWarning ?? []) files.add(path);
        }

        const childIds = [...new Set([
          ...storedTurns.map(turn => turn.threadId),
          ...liveTurns.map(turn => turn.threadId),
        ].filter((id): id is string => id !== undefined && id !== main))];

        for (const threadId of childIds) {
          if (seenThreads.has(threadId)) continue;
          seenThreads.add(threadId);
          const thread = state.threads[threadId];
          const threadAt = Math.max(threadTimes.get(threadId) ?? 0, thread?.createdAt ?? 0);
          if (threadAt > activityAt) activityAt = threadAt;
          if (thread?.provider !== undefined) {
            providers.add(thread.provider);
            sawThreadOrTurnProvider = true;
          }
          for (const entry of this.#store.transcript(threadId)) {
            if (entry.kind === 'reply') {
              if (entry.at > activityAt) activityAt = entry.at;
              taskIds.add(entry.taskId);
            }
          }
          if (thread?.state === 'open') {
            openThreads.push({
              title: thread.title,
              bot: botName(row.botId),
              status: conversation.bot.threadStatus(threadId, OWNER_PRINCIPAL).status,
              ...(thread.provider === undefined ? {} : { provider: thread.provider }),
            });
          }
        }
        if (!sawThreadOrTurnProvider) {
          const bot = botsById.get(row.botId);
          if (bot) providers.add(coordinatorProvider(state, row.botId, bot.model));
        }
      }

      if (activityAt <= lastCheckAt) continue;

      for (const turnId of turnIds) {
        for (const taskId of tasksByTurn.get(turnId) ?? []) taskIds.add(taskId);
      }
      const timelines = await Promise.all([...taskIds].map(taskId => this.#server.tasks.timeline(taskId)));
      for (const timeline of timelines) {
        for (const file of filesFromTimeline(timeline)) files.add(file);
      }

      active.push({
        topicId: topic.id,
        title: topic.title,
        groupName: groupsById.get(topic.groupId) ?? topic.groupId,
        bots: topicBots.map(row => botName(row.botId)),
        openThreads,
        files: [...files].sort().slice(0, FILES_PER_TOPIC_MAX),
        providers: [...providers].sort(),
      });
    }

    if (active.length < 2) return { checked: false, activeTopics: active.length };

    const quotaIssues = providerQuotaIssues(state, conversation, this.#runtime, now);
    const prompt = conflictCheckPrompt(active, quotaIssues);
    const actionId = `conflict-check-${now}-${randomUUID().slice(0, 8)}`;
    const mainThread = conversation.mainThreadId(mainBot.id);
    this.#store.recordHiddenRoot(actionId, mainBot.id, 'conflict_check');
    const turnId = await conversation.send(actionId, mainBot.id, mainThread, prompt);
    this.#store.setConflictCheckAt(now);
    this.#changed();
    return { checked: true, activeTopics: active.length, turnId };
  }
}
