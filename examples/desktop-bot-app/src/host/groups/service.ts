/**
 * Groups as boards of topics (ADR-0073), on top of each Bot's `main` and threads. A group has no members. A post calls
 * Bots with `@`; one that calls nobody goes to the Bots already working the topic, or else to the Main Bot. Each called
 * Bot gets the post, with what it has not seen of the topic yet, as an input to its `main`: the coordinator splits the
 * work and opens threads for it, and its replies are the topic's replies. A Bot calls another Bot by writing `@name` in its
 * reply: the Host forwards that reply to the called Bot's `main` with bot authority (ADR-057 D4b), so a Bot never speaks
 * as the owner. Such calls are capped per owner post, so Bots never talk over each other. K8 knows nothing of groups: the
 * Host ties each input's and forward's Turn root to its topic.
 */
import { BridgeError } from '../../bridge/protocol.ts';
import type { Conversation } from '../k8/conversation.ts';
import { OWNER_PRINCIPAL } from '../k8/conversation.ts';
import { StoreConflictError, type HostStore } from '../store/store.ts';
import type { BotRow, GroupProfile, TopicPostRecord, TopicRow, TranscriptEntry } from '../store/types.ts';
import type { ThreadStatus } from '../threads/project.ts';
import {
  hashtags, topicTitle, topStatus, type GroupBot, type GroupSummary, type GroupView, type TopicItem, type TopicSummary, type TopicView, type TopicWorker,
} from './view.ts';

/** How many Bot-to-Bot calls one owner post may lead to in its topic. */
export const BOT_CALLS_PER_POST = 2;
/** A Bot's call is keyed by the transcript `seq` of the reply that makes it. */
const CALL_PREFIX = 'call-';

type Reply = Extract<TranscriptEntry, { kind: 'reply' }>;

export interface TopicServiceOptions {
  readonly store: HostStore;
  readonly conversation: () => Conversation;
  readonly changed: () => void;
}

export class TopicService {
  readonly #store: HostStore;
  readonly #conversation: () => Conversation;
  readonly #changed: () => void;
  #running: Promise<void> | undefined;
  #again = false;

  constructor(options: TopicServiceOptions) {
    this.#store = options.store;
    this.#conversation = options.conversation;
    this.#changed = options.changed;
  }

  /** The Main Bot: the oldest unarchived Bot (the first-run Bot). Null while there is none. */
  mainBotId(): string | null {
    return this.#bots().find(bot => !bot.archived)?.id ?? null;
  }

  list(): GroupSummary[] {
    const listed = this.#store.groups().filter(group => !group.archived).map(group => this.#summary(group.id));
    return listed.sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
  }

  view(groupId: string): GroupView {
    this.#store.group(groupId);
    const topics = this.#store.topics(groupId).map(topic => this.#topicSummary(topic, this.#tags(groupId).get(topic.id) ?? []));
    // What needs the owner leads, then pinned topics, then the latest activity; archived topics go last.
    const needsYou = (topic: TopicSummary) => Number(topic.status === 'needs_you');
    topics.sort((a, b) => Number(a.archived) - Number(b.archived) || needsYou(b) - needsYou(a) || Number(b.pinned) - Number(a.pinned) || b.at - a.at);
    const open = new Set(topics.filter(topic => !topic.archived).map(topic => topic.id));
    const bots = new Map<string, { topics: number; needsYou: number; joined: number }>();
    for (const row of this.#store.groupBots(groupId)) {
      if (!open.has(row.topicId)) continue;
      const entry = bots.get(row.botId) ?? { topics: 0, needsYou: 0, joined: 0 };
      const worker = this.#worker(row.topicId, row.botId, row.calledBy);
      bots.set(row.botId, { topics: entry.topics + 1, needsYou: entry.needsYou + (worker.status === 'needs_you' ? 1 : 0), joined: Math.max(entry.joined, row.joined) });
    }
    const groupBots: GroupBot[] = [...bots].sort(([, a], [, b]) => b.joined - a.joined)
      .map(([botId, { topics: count, needsYou }]) => ({ botId, topics: count, needsYou }));
    return { group: this.#summary(groupId), topics, bots: groupBots, mainBotId: this.mainBotId() };
  }

  /** One topic; reading it marks its replies so far as seen by the owner. */
  topic(topicId: string): TopicView {
    const replies = this.#replies(topicId);
    if (replies.length) this.#store.markTopicViewed(topicId, Math.max(...replies.map(reply => reply.seq)));
    const topic = this.#store.topic(topicId);
    const group = this.#store.groups().find(row => row.id === topic.groupId)!;
    const items: TopicItem[] = [];
    for (const post of this.#store.topicPosts(topicId)) {
      items.push(post.author === 'user'
        ? { kind: 'post', id: post.actionId, text: post.text, at: post.at, targets: post.targets, mentioned: post.mentions.length > 0 }
        : { kind: 'call', id: post.actionId, botId: post.author, targets: post.targets, at: post.at });
    }
    for (const reply of this.#replies(topicId)) items.push({ kind: 'reply', id: `reply-${reply.seq}`, botId: reply.botId, text: reply.text, at: reply.at });
    // A call is written right after the reply that makes it, so a reply sorts first at the same time.
    const rank = (item: TopicItem) => (item.kind === 'reply' ? 0 : 1);
    items.sort((a, b) => a.at - b.at || rank(a) - rank(b));
    const workers = this.#store.topicBots(topicId).map(row => this.#worker(topicId, row.botId, row.calledBy));
    return {
      topic: { ...this.#topicSummary(topic, this.#tags(topic.groupId).get(topicId) ?? []), groupId: group.id, groupName: group.name },
      items, workers, mainBotId: this.mainBotId(),
    };
  }

  saveGroup(group: GroupProfile): void {
    this.#store.saveGroup(group);
    this.#changed();
  }

  async archiveGroup(groupId: string): Promise<void> {
    const topics = this.#store.archiveGroup(groupId);
    for (const topicId of topics) await this.#closeThreads(topicId);
    this.#changed();
  }

  pin(topicId: string, pinned: boolean): void {
    this.#store.pinTopic(topicId, pinned);
    this.#changed();
  }

  async archiveTopic(topicId: string): Promise<void> {
    if (this.#store.archiveTopic(topicId)) await this.#closeThreads(topicId);
    this.#changed();
  }

  /**
   * One owner post, keyed by the renderer's action id (reused on retry): a new topic in a group, or a follow-up. The store
   * writes it with its targets first; then each target's `main` takes it.
   */
  async post(input: { actionId: string; text: string; mentions: string[] } & ({ groupId: string } | { topicId: string })): Promise<string> {
    for (const botId of input.mentions) this.#requireLive(botId);
    const tags = hashtags(input.text);
    let record: TopicPostRecord;
    if ('groupId' in input) {
      const targets = input.mentions.length ? input.mentions : [this.#requireMain()];
      record = this.#store.recordTopicPost({ actionId: input.actionId, author: 'user', text: input.text, mentions: input.mentions, targets, tags,
        groupId: input.groupId, title: topicTitle(input.text) });
    } else {
      const working = this.#store.topicBots(input.topicId).map(row => row.botId).filter(botId => this.#live(botId));
      const targets = input.mentions.length ? input.mentions : working.length ? working : [this.#requireMain()];
      record = this.#store.recordTopicPost({ actionId: input.actionId, author: 'user', text: input.text, mentions: input.mentions, targets, tags,
        topicId: input.topicId });
    }
    this.#changed();
    await this.#deliver(record);
    return record.topicId;
  }

  /** Gives the posts that some target has not taken yet again (Host start), then reads new replies for calls. */
  async recover(): Promise<void> {
    for (const post of this.#store.undeliveredTopicPosts()) await this.#deliver(post);
    await this.#scanOnce();
  }

  /** Reads the Bots' new topic replies for calls of other Bots; runs one scan at a time and again after a change during one. */
  scan(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          await this.#scanOnce();
        } while (this.#again);
      } catch (error) {
        // A scan that fails leaves `scanned` where it was, so the next change reads the same replies again.
        console.error('Topic call scan failed:', error);
      } finally {
        this.#running = undefined;
      }
    })();
  }

  /** Waits for a running scan (tests and Host close). */
  async settled(): Promise<void> {
    while (this.#running) await this.#running;
  }

  async #scanOnce(): Promise<void> {
    for (const topic of this.#store.liveTopics()) {
      const bots = this.#store.topicBots(topic.id);
      if (!bots.length) continue;
      const roots = this.#store.topicRoots(topic.id);
      for (const row of bots) {
        const replies = this.#botReplies(row.botId, roots.get(row.botId)).filter(reply => reply.seq > row.scanned);
        for (const reply of replies) {
          const mentions = this.#calls(reply.text, row.botId);
          if (mentions.length && this.#callsLeft(topic.id) > 0) {
            const record = this.#store.recordTopicPost({ actionId: `${CALL_PREFIX}${reply.seq}`, author: row.botId, text: reply.text, mentions, targets: mentions, tags: [],
              topicId: topic.id });
            await this.#deliver(record);
          }
          this.#store.markTopicScanned(topic.id, row.botId, reply.seq);
        }
      }
    }
  }

  /** Bot calls left for the topic's latest owner post. */
  #callsLeft(topicId: string): number {
    let calls = 0;
    for (const post of this.#store.topicPosts(topicId)) calls = post.author === 'user' ? 0 : calls + 1;
    return BOT_CALLS_PER_POST - calls;
  }

  /** The other live Bots that `text` calls by `@name`, longest names first so one name inside another is not matched twice. */
  #calls(text: string, self: string): string[] {
    const bots = this.#bots().filter(bot => !bot.archived && bot.id !== self).sort((a, b) => b.name.length - a.name.length);
    let rest = text;
    const called: string[] = [];
    for (const bot of bots) {
      const mark = `@${bot.name}`;
      if (rest.includes(mark)) {
        called.push(bot.id);
        rest = rest.split(mark).join(' ');
      }
    }
    return called;
  }

  /** Each target joins the topic and its `main` takes the post with what it has not seen of the topic yet. */
  async #deliver(post: TopicPostRecord): Promise<void> {
    const topic = this.#store.topic(post.topicId);
    const conversation = this.#conversation();
    for (const botId of post.targets) {
      if (!this.#live(botId)) continue;
      this.#store.joinTopic(topic.id, botId, post.author);
      const main = conversation.mainThreadId(botId);
      if (post.author === 'user') {
        const actionId = `${post.actionId}:${botId}`;
        this.#store.recordTopicInput(actionId, topic.id, botId);
        await conversation.send(actionId, botId, main, this.#input(topic, post, botId));
        continue;
      }
      // A Bot's call forwards its reply: the called Bot reads it with bot authority, never as the owner's word.
      const reply = this.#store.entry(Number(post.actionId.slice(CALL_PREFIX.length)));
      if (reply?.kind !== 'reply') throw new Error(`Topic call ${post.actionId} has no reply`);
      const turnId = await conversation.forward({ turnId: reply.turnId }, { botId, threadId: main, note: this.#input(topic, post, botId), body: reply.text });
      this.#store.recordTopicForward(turnId, topic.id, botId);
    }
    this.#store.markTopicPostDelivered(post.actionId);
    this.#changed();
  }

  /**
   * The input a called Bot's `main` takes: the group, what it has not seen of the topic up to the post (other Bots'
   * replies and the owner's posts since the last post it was given), and the post. It depends only on what was written
   * before the post, so a retry after a lost reply sends the input already written.
   */
  #input(topic: TopicRow, post: TopicPostRecord, botId: string): string {
    const group = this.#store.group(topic.groupId);
    const name = (id: string) => (id === 'user' ? 'Owner' : this.#bots().find(bot => bot.id === id)?.name ?? id);
    const roots = this.#store.topicRoots(topic.id);
    const posts = this.#store.topicPosts(topic.id);
    const seen = posts.reduce((at, prior) => (prior.seq < post.seq && prior.targets.includes(botId) ? Math.max(at, prior.at) : at), 0);
    const joined = this.#store.topicBots(topic.id).find(row => row.botId === botId)!.joined;
    const earlier: Array<{ at: number; line: string }> = [];
    for (const prior of posts) {
      if (prior.author === 'user' && prior.seq !== post.seq && prior.at > seen && prior.at <= post.at) earlier.push({ at: prior.at, line: `- Owner: ${prior.text}` });
    }
    for (const [other, otherRoots] of roots) {
      if (other === botId) continue;
      for (const reply of this.#botReplies(other, otherRoots)) {
        // A call's own reply is the forwarded message, so it is not repeated here.
        if (reply.at > seen && reply.at <= post.at && `${CALL_PREFIX}${reply.seq}` !== post.actionId) earlier.push({ at: reply.at, line: `- ${name(other)}: ${reply.text}` });
      }
    }
    earlier.sort((a, b) => a.at - b.at);
    const why = post.author !== 'user' ? `${name(post.author)} called you by name in its reply.`
      : post.mentions.includes(botId) ? 'The owner called you by name.'
        : joined >= post.at ? 'The owner called nobody by name, so the topic comes to you as the Main Bot.' : 'You are working this topic.';
    return [
      `[Group topic] Group "${group.name}", topic "${topic.title}".`,
      ...(group.announcement ? [`Group announcement: ${group.announcement}`] : []),
      `${why} Your replies to this input are posted in the topic for everyone to read. Split the work and dispatch it to your threads as usual.`,
      `To bring in another Bot, write @ followed by its exact roster name in your reply; it then reads the whole topic. At most ${BOT_CALLS_PER_POST} such calls follow each owner post, so call only when needed.`,
      ...(earlier.length ? ['', 'Topic so far, since you last saw it:', ...earlier.map(entry => entry.line)] : []),
      '',
      post.author === 'user' ? 'New post from the owner:' : `${name(post.author)}'s reply that calls you is the forwarded message.`,
      ...(post.author === 'user' ? [post.text] : []),
    ].join('\n');
  }

  /** The replies of `botId`'s `main` in the topic: those of Turns under the topic's roots. */
  #botReplies(botId: string, roots: ReadonlySet<string> | undefined): Reply[] {
    if (!roots?.size) return [];
    const rootOf = new Map(this.#store.turns(botId).map(turn => [turn.turnId, turn.root]));
    const main = this.#conversation().mainThreadId(botId);
    return this.#store.transcript(main).filter((entry): entry is Reply => entry.kind === 'reply' && roots.has(rootOf.get(entry.turnId) ?? ''));
  }

  #replies(topicId: string): Reply[] {
    return [...this.#store.topicRoots(topicId)].flatMap(([botId, roots]) => this.#botReplies(botId, roots));
  }

  /** One called Bot: the threads its Turns under the topic's roots opened, and the most pressing status. */
  #worker(topicId: string, botId: string, calledBy: string): TopicWorker {
    const roots = this.#store.topicRoots(topicId).get(botId) ?? new Set<string>();
    const conversation = this.#conversation();
    const main = conversation.mainThreadId(botId);
    const state = conversation.bot.snapshot();
    const turns = this.#store.turns(botId).filter(turn => roots.has(turn.root));
    const threadIds = [...new Set(turns.map(turn => turn.threadId).filter((id): id is string => id !== undefined && id !== main))];
    const threads = threadIds.flatMap(threadId => {
      const thread = state.threads[threadId];
      return thread ? [{ threadId, title: thread.title, status: conversation.bot.threadStatus(threadId, OWNER_PRINCIPAL).status as ThreadStatus }] : [];
    });
    const mainBusy = Object.values(state.turns).some(turn => turn.botId === botId && turn.threadId === main && turn.conclusion === undefined && roots.has(turn.root));
    const replied = turns.some(turn => turn.threadId === main && turn.reply !== undefined);
    const own: ThreadStatus = mainBusy || (!roots.size && this.#live(botId)) ? 'working' : replied ? 'ready_for_review' : 'idle';
    return { botId, calledBy, status: topStatus([own, ...threads.map(thread => thread.status)]), threads };
  }

  #topicSummary(topic: TopicRow, tags: readonly string[]): TopicSummary {
    const posts = this.#store.topicPosts(topic.id);
    const replies = this.#replies(topic.id);
    const userPosts = posts.filter(post => post.author === 'user');
    const latestPost = userPosts.at(-1)!;
    const latestReply = replies.reduce<Reply | undefined>((latest, reply) => (latest === undefined || reply.at >= latest.at ? reply : latest), undefined);
    const latest = latestReply && latestReply.at >= latestPost.at ? { from: latestReply.botId, text: latestReply.text, at: latestReply.at }
      : { from: 'user', text: latestPost.text, at: latestPost.at };
    const rows = this.#store.topicBots(topic.id);
    const workers = topic.archived ? [] : rows.map(row => this.#worker(topic.id, row.botId, row.calledBy));
    const unread = !topic.archived && replies.some(reply => reply.seq > topic.viewed);
    return {
      id: topic.id, title: topic.title, tags, pinned: topic.pinned, archived: topic.archived, created: topic.created,
      at: latest.at, latest: { from: latest.from, text: latest.text }, bots: rows.map(row => row.botId),
      status: topic.archived ? 'resolved' : topStatus(workers.map(worker => worker.status)), replies: replies.length, unread,
      toMain: userPosts[0]!.mentions.length === 0,
    };
  }

  #summary(groupId: string): GroupSummary {
    const group = this.#store.groups().find(row => row.id === groupId)!;
    const topics = this.#store.topics(groupId).filter(topic => !topic.archived).map(topic => this.#topicSummary(topic, []));
    return {
      id: group.id, name: group.name, announcement: group.announcement, topics: topics.length,
      at: topics.reduce<number | null>((at, topic) => Math.max(at ?? 0, topic.at), null), unread: topics.some(topic => topic.unread),
    };
  }

  #tags(groupId: string): Map<string, string[]> { return this.#store.topicTags(groupId); }

  async #closeThreads(topicId: string): Promise<void> {
    const conversation = this.#conversation();
    for (const row of this.#store.topicBots(topicId)) {
      for (const thread of this.#worker(topicId, row.botId, row.calledBy).threads) {
        if (conversation.bot.snapshot().threads[thread.threadId]?.state === 'open') await conversation.closeThread(thread.threadId);
      }
    }
  }

  #bots(): BotRow[] { return this.#store.bots(); }
  #live(botId: string): boolean { return this.#bots().some(bot => bot.id === botId && !bot.archived); }
  #requireLive(botId: string): void {
    if (!this.#live(botId)) throw new BridgeError('invalid_params', `Unknown or archived Bot ${botId}`);
  }
  #requireMain(): string {
    const main = this.mainBotId();
    if (main === null) throw new StoreConflictError('There is no Bot to take the topic');
    return main;
  }
}

