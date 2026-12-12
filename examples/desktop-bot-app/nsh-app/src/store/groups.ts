import { batch, resource, signal, untracked } from "nsh";
import type { BridgeMethods } from "../../../src/bridge/protocol.ts";
import type { GroupSummary, GroupView, SimilarTopic, TopicView } from "../../../src/host/groups/view.ts";
import { bridge } from "../bridge.ts";
import { BUSY_REREAD_MS, hostReady, stateHintCount } from "./host.ts";
import {
  allBotsPanel,
  leavePanelThread,
  navigate,
  route,
  selectedGroupId,
  selectedTopicId,
  setBoardShown,
  setBotSheet,
  setOverviewPanelBot,
  setSelectedGroupId,
  setSelectedTopicId,
} from "./navigation.ts";

/** The group dialog's draft: `creating` is a new group whose id the renderer made (reused on a retried save). */
export interface GroupSheet {
  readonly creating: boolean;
  readonly group: { readonly id: string; readonly name: string; readonly announcement: string };
}

const groupsReloadSignal = signal(0);
const groupRereadSignal = signal(0);
let groupRereadTimer: ReturnType<typeof setTimeout> | undefined;
/** The open group dialog: a new group, or the edit of one. */
const groupSheetSignal = signal<GroupSheet | null>(null);
/** The post being sent per group or topic, so a retry after a lost reply reuses its action id and adds no second post. */
const pendingGroupPosts = new Map<string, { readonly actionId: string; readonly text: string }>();

/** The groups of the sidebar, read while Bots mode shows, and again on each Host state hint and after a group change. */
export const groupList = resource(
  () => (hostReady() && route().mode === "bots" ? { tick: stateHintCount() + groupsReloadSignal() } : false),
  async (): Promise<GroupSummary[]> => await bridge.call("group.list", undefined),
);

/** Reads again after {@link BUSY_REREAD_MS} while a Bot works, so its reply shows without a state hint. */
function rereadWhile(busy: boolean, aborted: boolean): void {
  if (!aborted && busy) groupRereadTimer = setTimeout(() => groupRereadSignal.update((n) => n + 1), BUSY_REREAD_MS);
}

/** The selected group's `group.view` while its topic list shows. The value names its group. */
export const groupRead = resource(
  () => {
    const groupId = selectedGroupId();
    return hostReady() && route().mode === "bots" && groupId !== null && selectedTopicId() === null
      ? { groupId, tick: stateHintCount() + groupsReloadSignal() + groupRereadSignal() }
      : false;
  },
  async (source, info) => {
    clearTimeout(groupRereadTimer);
    const view = await bridge.call("group.view", { groupId: source.groupId });
    rereadWhile(view.topics.some((topic) => topic.status === "working"), info.signal.aborted);
    return { groupId: source.groupId, view };
  },
);

/** The selected group's view when the last read is its own. */
export function selectedGroupView(): GroupView | undefined {
  const read = groupRead();
  return read !== undefined && read.groupId === selectedGroupId() ? read.view : undefined;
}

/** The selected topic's `group.topic` (reading it marks its replies seen). The value names its topic. */
export const topicRead = resource(
  () => {
    const topicId = selectedTopicId();
    return hostReady() && route().mode === "bots" && selectedGroupId() !== null && topicId !== null
      ? { topicId, tick: stateHintCount() + groupsReloadSignal() + groupRereadSignal() }
      : false;
  },
  async (source, info) => {
    clearTimeout(groupRereadTimer);
    const view = await bridge.call("group.topic", { topicId: source.topicId });
    rereadWhile(view.workers.some((worker) => worker.status === "working"), info.signal.aborted);
    return { topicId: source.topicId, view };
  },
);

/** The selected topic's view when the last read is its own. */
export function selectedTopicView(): TopicView | undefined {
  const read = topicRead();
  return read !== undefined && read.topicId === selectedTopicId() ? read.view : undefined;
}

/** Reads the groups and the open group or topic again (Retry, and after a change). */
export function reloadGroups(): void {
  groupsReloadSignal.update((n) => n + 1);
}

/** Shows one group's topics in the centre: All or the Bot's page leaves, and any Bot sheet closes. */
export function openGroup(groupId: string): void {
  batch(() => {
    // From a Bot's page the panel's thread was that Bot's, so it leaves; over the overview or a group it stays.
    if (!untracked(allBotsPanel)) {
      leavePanelThread();
      setOverviewPanelBot(null);
    }
    if (route().mode !== "bots") navigate({ mode: "bots" });
    setBotSheet(null);
    setBoardShown(false);
    setSelectedGroupId(groupId);
    setSelectedTopicId(null);
  });
}

/** Shows one topic of the selected group in the centre. */
export function openTopic(topicId: string): void {
  setSelectedTopicId(topicId);
}

/** Goes back from a topic to its group's topic list. */
export function closeTopic(): void {
  batch(() => {
    setSelectedTopicId(null);
    reloadGroups();
  });
}

/**
 * Posts the owner's message: a new topic in a group, or a follow-up in a topic. `mentions` are the Bots it calls. Returns
 * the topic; a new topic opens.
 */
export async function postToGroup(target: { readonly groupId: string } | { readonly topicId: string }, text: string, mentions: readonly string[]): Promise<string> {
  const key = "groupId" in target ? `group:${target.groupId}` : `topic:${target.topicId}`;
  const pending = pendingGroupPosts.get(key);
  const post = pending !== undefined && pending.text === text ? pending : { actionId: crypto.randomUUID(), text };
  pendingGroupPosts.set(key, post);
  const { topicId } = await bridge.call("group.post", { actionId: post.actionId, text, mentions: [...mentions], ...target });
  if (pendingGroupPosts.get(key) === post) pendingGroupPosts.delete(key);
  batch(() => {
    if ("groupId" in target && untracked(selectedGroupId) === target.groupId) setSelectedTopicId(topicId);
    reloadGroups();
  });
  return topicId;
}

/** Pins or unpins a topic. */
export async function pinTopic(topicId: string, pinned: boolean): Promise<void> {
  await bridge.call("group.pinTopic", { topicId, pinned });
  reloadGroups();
}

/** Up to three topics of a group that read like `text` (the Host scores titles and first posts), best first. */
export async function similarTopics(groupId: string, text: string): Promise<readonly SimilarTopic[]> {
  return bridge.call("group.similar", { groupId, text });
}

/** Sets a topic's token budget, or clears it with `null`; raising or clearing it lets held posts go out. */
export async function setTopicBudget(topicId: string, budget: number | null): Promise<void> {
  await bridge.call("topic.setBudget", { topicId, budget });
  reloadGroups();
}

/** Archives a topic for good: the threads working it close, and the group's topic list shows. */
export async function archiveTopic(topicId: string): Promise<void> {
  await bridge.call("group.archiveTopic", { topicId });
  batch(() => {
    if (untracked(selectedTopicId) === topicId) setSelectedTopicId(null);
    reloadGroups();
  });
}

/** The open group dialog, or null. */
export const groupSheet = () => groupSheetSignal();

/** Opens the group dialog on a new group, or on the edit of a listed one. */
export function openGroupSheet(request: { readonly mode: "new" } | { readonly mode: "edit"; readonly groupId: string }): void {
  if (untracked(groupSheetSignal) !== null) return;
  if (request.mode === "new") {
    groupSheetSignal.set({ creating: true, group: { id: crypto.randomUUID(), name: "", announcement: "" } });
    return;
  }
  const group = untracked(() => groupList()?.find((candidate) => candidate.id === request.groupId));
  if (group === undefined) return;
  groupSheetSignal.set({ creating: false, group: { id: group.id, name: group.name, announcement: group.announcement } });
}

/** Closes the group dialog `entry`; a saved new group shows in the centre. A replaced entry changes nothing. */
export function closeGroupSheet(entry: GroupSheet, saved: boolean): void {
  if (untracked(groupSheetSignal) !== entry) return;
  batch(() => {
    groupSheetSignal.set(null);
    if (saved) {
      reloadGroups();
      if (entry.creating) openGroup(entry.group.id);
    }
  });
}

/** Saves the group dialog's group (`group.save`). */
export async function saveGroup(group: BridgeMethods["group.save"]["params"]): Promise<null> {
  return await bridge.call("group.save", group);
}

/** Archives a group for good with its topics; All shows instead. */
export async function archiveGroup(groupId: string): Promise<void> {
  await bridge.call("group.archive", { id: groupId });
  batch(() => {
    if (untracked(selectedGroupId) === groupId) {
      setSelectedGroupId(null);
      setSelectedTopicId(null);
      setBoardShown(true);
    }
    reloadGroups();
  });
}
