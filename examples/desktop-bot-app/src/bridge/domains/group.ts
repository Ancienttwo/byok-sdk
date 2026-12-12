/**
 * The group bridge domain (ADR-0080): groups are boards of topics under the Bots in the rail. A group has no members:
 * the owner calls any Bot into a topic with `@`, and a topic that calls nobody goes to the Main Bot. Each called Bot gets
 * the topic on its `main`, which splits the work into threads, so K8 knows nothing of groups. The Host handlers live in `src/host/k8/domain.ts`.
 */
import type { GroupSummary, GroupView, SimilarTopic, TopicView } from '../../host/groups/view.ts';
import type { BridgeDomain } from '../domain.ts';

/** A group name has at most this many code points, as a thread title (ADR-057 D1). */
export const GROUP_NAME_MAX = 80;
/** An announcement has at most this many code points: every called Bot reads it. */
export const GROUP_ANNOUNCEMENT_MAX = 1000;
/** A post calls at most this many Bots. */
export const TOPIC_MENTIONS_MAX = 8;
/** A post has at most this many hashtags. */
export const TOPIC_TAGS_MAX = 8;

export interface GroupMethods {
  /** The groups that are not archived, the most recently active first. */
  'group.list': { params: undefined; result: GroupSummary[] };
  /** One group and its topics: those that need the owner first, then pinned, then the most recently active; archived last. An unknown or archived group is refused. */
  'group.view': { params: { groupId: string }; result: GroupView };
  /** Creates a group under a renderer-made id (reused on retry) or edits one. */
  'group.save': { params: { id: string; name: string; announcement?: string }; result: null };
  /** Archives a group for good with its topics; the threads of the Bots working them close. */
  'group.archive': { params: { id: string }; result: null };
  /** One topic: the owner's posts, the Bots' replies and calls in time order, and the Bots working it. */
  'group.topic': { params: { topicId: string }; result: TopicView };
  /**
   * One owner post keyed by the renderer's action id, reused on retry: a new topic in `groupId`, or a follow-up in
   * `topicId`. `mentions` are the Bots it calls; none calls the Bots already working the topic, or else the Main Bot.
   */
  'group.post': {
    params: { actionId: string; text: string; mentions: string[] } & ({ groupId: string } | { topicId: string });
    result: { topicId: string };
  };
  /** Pins or unpins a topic. */
  'group.pinTopic': { params: { topicId: string; pinned: boolean }; result: null };
  /** Archives a topic for good; the threads of the Bots working it close. */
  'group.archiveTopic': { params: { topicId: string }; result: null };
  /** Up to 3 topics of a group similar to draft `text` (archived included), best match first. */
  'group.similar': { params: { groupId: string; text: string }; result: SimilarTopic[] };
}

export const GROUP_DOMAIN = {
  renderer: ['group.list', 'group.view', 'group.save', 'group.archive', 'group.topic', 'group.post', 'group.pinTopic', 'group.archiveTopic', 'group.similar'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<GroupMethods>;
