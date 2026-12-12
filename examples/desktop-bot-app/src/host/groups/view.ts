/**
 * Group and topic views and params (ADR-0080). A group is a board of topics with no members; the Bots working a topic are
 * the ones called into it. Each works it from its `main`, which opens threads for the work; statuses are K8's.
 */
import { BridgeError } from '../../bridge/protocol.ts';
import { GROUP_ANNOUNCEMENT_MAX, GROUP_NAME_MAX, TOPIC_MENTIONS_MAX, TOPIC_TAGS_MAX } from '../../bridge/domains/group.ts';
import { THREAD_STATUSES, type ThreadStatus } from '../threads/project.ts';
import type { GroupProfile } from '../store/types.ts';
import type { TopicBudget, TopicReason } from './budget.ts';

export { budgetParams, type TopicBudget, type TopicNeedsYou, type TopicReason } from './budget.ts';
import type { TopicDecision, TopicDecisionBy, TopicDecisionKind } from './decisions.ts';
import type { SimilarTopic } from './similar.ts';

export type { SimilarTopic, TopicDecision, TopicDecisionBy, TopicDecisionKind };

/** One group in the rail. */
export interface GroupSummary {
  readonly id: string;
  readonly name: string;
  readonly announcement: string;
  /** Unarchived topics. */
  readonly topics: number;
  /** The latest post or reply time, epoch ms; null while the group has none. */
  readonly at: number | null;
  /** A Bot replied in one of its topics and the owner has not looked yet. */
  readonly unread: boolean;
}

/** One topic of a group's list. */
export interface TopicSummary {
  readonly id: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly created: number;
  /** The latest post or reply time, epoch ms. */
  readonly at: number;
  /** The latest post or reply: `user` for the owner, else the Bot's id. */
  readonly latest: { readonly from: string; readonly text: string };
  /** The Bots working it, in the order they were called. */
  readonly bots: readonly string[];
  /** The most pressing status of their threads, in {@link THREAD_STATUSES} order. */
  readonly status: ThreadStatus;
  /** Present when the topic itself needs the owner (e.g. spend reached 80 % of its budget). */
  readonly reason?: TopicReason;
  /** Token budget and spend summed across the topic's roots, or null when no budget is set. */
  readonly budget: TopicBudget | null;
  readonly replies: number;
  readonly unread: boolean;
  /** The first post called nobody, so it went to the Main Bot. */
  readonly toMain: boolean;
}

/** One Bot as seen from a group or a topic: the topics it works there and how many need the owner. */
export interface GroupBot {
  readonly botId: string;
  readonly topics: number;
  readonly needsYou: number;
}

export interface GroupView {
  readonly group: GroupSummary;
  readonly topics: readonly TopicSummary[];
  /** The Bots working the group's unarchived topics, the most recently called first. */
  readonly bots: readonly GroupBot[];
  /** The Main Bot: a post that calls nobody goes to it. Null while there is no Bot. */
  readonly mainBotId: string | null;
}

/** One item of a topic, in time order. */
export type TopicItem =
  | { readonly kind: 'post'; readonly id: string; readonly text: string; readonly at: number; readonly targets: readonly string[]; readonly mentioned: boolean }
  | { readonly kind: 'reply'; readonly id: string; readonly botId: string; readonly text: string; readonly at: number }
  | { readonly kind: 'call'; readonly id: string; readonly botId: string; readonly targets: readonly string[]; readonly at: number }
  | { readonly kind: 'synthesis'; readonly id: string; readonly targets: readonly string[]; readonly at: number }
  | { readonly kind: 'verify'; readonly id: string; readonly targets: readonly string[]; readonly at: number };

/** One thread a called Bot opened for the topic. */
export interface TopicThread {
  readonly threadId: string;
  readonly title: string;
  readonly status: ThreadStatus;
  /** The thread's newest transcript row, else its creation time, epoch ms. */
  readonly lastAt: number;
}

/**
 * One Bot called into a topic. It works the topic from its `main`, which splits the work into threads; `status` is the
 * most pressing of its `main` (working while a Turn of the topic runs there) and those threads.
 */
export interface TopicWorker {
  readonly botId: string;
  /** Who called it in first: `user` for the owner (or the Main Bot default), `host` for Host-dispatched checks, else the calling Bot's id. */
  readonly calledBy: string;
  readonly status: ThreadStatus;
  /** Newest row of the Bot's `main` under the topic roots (or its latest call/join time), epoch ms. */
  readonly lastAt: number;
  readonly threads: readonly TopicThread[];
}

export interface TopicView {
  readonly topic: TopicSummary & { readonly groupId: string; readonly groupName: string };
  readonly items: readonly TopicItem[];
  readonly workers: readonly TopicWorker[];
  /** Answered questions, decision cards, confirmation cards and tool approvals under the topic's roots, oldest first. */
  readonly decisions: readonly TopicDecision[];
  /** Time of the newest item the owner had seen before this open; null on the first open or when nothing new arrived since. */
  readonly lastSeenAt: number | null;
  readonly mainBotId: string | null;
}

/** The most pressing of `statuses`, in the order the groups show; `idle` for none. */
export function topStatus(statuses: readonly ThreadStatus[]): ThreadStatus {
  return THREAD_STATUSES.find(status => statuses.includes(status)) ?? 'idle';
}

/** The hashtags of a post, distinct, at most {@link TOPIC_TAGS_MAX}: letters, digits, `_` and `-` after `#`. */
export function hashtags(text: string): string[] {
  const tags = [...text.matchAll(/(?:^|[^\p{L}\p{N}_&])#([\p{L}\p{N}_-]{1,32})/gu)].map(match => match[1]!.toLowerCase());
  return [...new Set(tags)].slice(0, TOPIC_TAGS_MAX);
}

/** A topic's title: the first line of its first post, at most {@link GROUP_NAME_MAX} code points. */
export function topicTitle(text: string): string {
  const line = text.split('\n').map(part => part.trim()).find(part => part !== '') ?? '';
  const points = [...line];
  return points.length > GROUP_NAME_MAX ? `${points.slice(0, GROUP_NAME_MAX - 1).join('')}…` : line;
}

const record = (params: unknown, method: string): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new BridgeError('invalid_params', `${method} needs an object`);
  return params as Record<string, unknown>;
};
const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new BridgeError('invalid_params', `${name} must be a non-empty string`);
  return value;
};
const codePoints = (value: string): number => [...value].length;

/** The params of `group.save`: a group profile within its bounds. */
export function groupProfile(params: unknown): GroupProfile {
  const value = record(params, 'group.save');
  const id = text(value.id, 'id');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new BridgeError('invalid_params', 'A group id is 1 to 128 letters, digits, dots, dashes or underscores');
  const name = text(value.name, 'name').trim();
  if (codePoints(name) > GROUP_NAME_MAX) throw new BridgeError('invalid_params', `A group name has at most ${GROUP_NAME_MAX} characters`);
  if (value.announcement !== undefined && typeof value.announcement !== 'string') throw new BridgeError('invalid_params', 'announcement must be a string');
  const announcement = (value.announcement ?? '').trim();
  if (codePoints(announcement) > GROUP_ANNOUNCEMENT_MAX) throw new BridgeError('invalid_params', `An announcement has at most ${GROUP_ANNOUNCEMENT_MAX} characters`);
  return { id, name, announcement };
}

/** The params of `group.post`: a new topic in a group, or a follow-up in a topic. */
export function topicPost(params: unknown): { actionId: string; text: string; mentions: string[] } & ({ groupId: string } | { topicId: string }) {
  const value = record(params, 'group.post');
  const mentions = value.mentions;
  if (!Array.isArray(mentions) || mentions.length > TOPIC_MENTIONS_MAX || !mentions.every(id => typeof id === 'string' && id !== '')
    || new Set(mentions).size !== mentions.length) {
    throw new BridgeError('invalid_params', `mentions must be at most ${TOPIC_MENTIONS_MAX} distinct Bot ids`);
  }
  const base = { actionId: text(value.actionId, 'actionId'), text: text(value.text, 'text'), mentions: mentions as string[] };
  if ((value.groupId === undefined) === (value.topicId === undefined)) throw new BridgeError('invalid_params', 'group.post needs exactly one of groupId and topicId');
  return value.groupId !== undefined ? { ...base, groupId: text(value.groupId, 'groupId') } : { ...base, topicId: text(value.topicId, 'topicId') };
}

/** One string param of a group or topic method. */
export function idParam(params: unknown, method: string, key: 'groupId' | 'topicId' | 'id'): string {
  return text(record(params, method)[key], key);
}

/** The params of `group.pinTopic`. */
export function pinParams(params: unknown): { topicId: string; pinned: boolean } {
  const value = record(params, 'group.pinTopic');
  if (typeof value.pinned !== 'boolean') throw new BridgeError('invalid_params', 'pinned must be a boolean');
  return { topicId: text(value.topicId, 'topicId'), pinned: value.pinned };
}

/** The params of `group.similar`: a group and draft text to check for similar topics. */
export function similarParams(params: unknown): { groupId: string; text: string } {
  const value = record(params, 'group.similar');
  if (typeof value.text !== 'string') throw new BridgeError('invalid_params', 'text must be a string');
  return { groupId: text(value.groupId, 'groupId'), text: value.text };
}
