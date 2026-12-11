import type { Turn } from '@byok-sdk/bot-collaboration/host-kit';
import type { JsonValue } from '@byok-sdk/core';
import type { ReportPayload } from '@byok-sdk/protocol/report-layout';
import type { PageItemId, PageVersionSummary } from '../../pages/types.ts';
import type { HostItem } from '../../widgets/types.ts';

/** One Bot of the roster. The Host store is the team authority; K8 receives the roster as `applyTeam` snapshots. */
export interface BotProfile {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly persona: string;
  /** A model catalog entry id from the brand config, never a runtime model name. */
  readonly model: string;
  /** The role preset id this Bot was created from; absent when not created from a preset. */
  readonly preset?: string;
  readonly toolsets?: readonly string[];
  /** Reserved for per-Bot skill selection. */
  readonly skills?: readonly string[];
  /** Opts the Bot out of dreaming. Absent: it follows the Host-wide setting. */
  readonly dreaming?: false;
}

/** A roster row. Archive is irreversible: K8 refuses an archived Bot in any later snapshot. */
export interface BotRow extends BotProfile {
  readonly archived: boolean;
}

/** The roster at one revision: the store's team revision, its unarchived Bots and its unarchived rooms, oldest first. */
export interface Roster {
  readonly revision: number;
  readonly bots: readonly BotProfile[];
  readonly rooms: readonly RoomProfile[];
}

/**
 * One room of the roster (#2713): a group channel of Bots. The Host store is its authority; K8 receives it in the team
 * snapshot (`rooms: 'external'`). Archive is irreversible: K8 archives a room that a later snapshot no longer lists.
 */
export interface RoomProfile {
  readonly id: string;
  readonly name: string;
  /** Roster Bot ids, distinct, in the order the owner chose them. */
  readonly members: readonly string[];
  /** Shown to every member seat; absent when empty. */
  readonly announcement?: string;
}

/**
 * One Bot resource (#2713): a linked folder or an uploaded file the Bot's file tools may reach. A folder is the owner's
 * own directory at its canonical path; a file is the Host's copy in the Bot's files directory and is read-only.
 */
/**
 * A device-wide connection a Bot may be allowed to use (ADR-059 D14). The owner connects it once in Settings › Connectors;
 * each Bot's Profile only switches it on or off for that Bot.
 */
export const BOT_CONNECTORS = ['cloudflare', 'google_drive'] as const;
export type BotConnector = (typeof BOT_CONNECTORS)[number];

export interface BotResource {
  readonly id: string;
  readonly kind: 'folder' | 'file';
  /** The folder's or the uploaded file's own name, for display. */
  readonly name: string;
  /** Canonical absolute path: the linked folder, or the Host's copy of the file. */
  readonly path: string;
  /** `write` lets the Bot edit a linked folder; a file is always `read`. */
  readonly access: 'read' | 'write';
  readonly added: number;
}

/** A room row: archived rooms included, for the UI. */
export interface RoomRow extends RoomProfile {
  readonly archived: boolean;
}

/** Who a room post addresses: the members it mentions, or every member. */
export type RoomMentions = readonly string[] | 'all';

/**
 * One room message in commit order (`seq`). An owner post is `from: 'user'` and keyed by the renderer's action id; its
 * `roundId` is K8's once K8 committed it. A Bot post comes from K8's `room-message:` projection, keyed by its seat id.
 */
export interface RoomMessageRecord {
  readonly seq: number;
  readonly roomId: string;
  readonly id: string;
  readonly from: string;
  readonly text: string;
  readonly late: boolean;
  readonly at: number;
  readonly actionId?: string;
  readonly mentions?: RoomMentions;
  readonly roundId?: string;
}

/**
 * One transcript entry, in commit order (`seq`), under its K8 thread (ADR-057).
 * - `input`: a user send to the thread it names, keyed by the renderer's action id. `turnId` is absent until K8 committed the input.
 * - `reply`: an accepted reply body, written only after its Turn's outcome committed `succeeded` (#1499 R1); its Turn's thread.
 * - `clear`: the thread's context epoch marker, keyed by its action id. Later ContextPacks of the thread omit every row before it.
 */
export type TranscriptEntry =
  | {
    readonly seq: number; readonly kind: 'input'; readonly botId: string; readonly threadId: string; readonly actionId: string; readonly text: string;
    readonly turnId?: string; readonly at: number;
    /** K8's refusal code: K8 never took the input, and no restart sends it again. */
    readonly refused?: string;
  }
  | { readonly seq: number; readonly kind: 'reply'; readonly botId: string; readonly threadId: string; readonly turnId: string; readonly taskId: string; readonly text: string; readonly at: number }
  | { readonly seq: number; readonly kind: 'clear'; readonly botId: string; readonly threadId: string; readonly actionId: string; readonly at: number };

export type InputEntry = Extract<TranscriptEntry, { kind: 'input' }>;

/** The identity and values of a widget action, before validation against the current item. */
export interface WidgetActionSubmission {
  readonly botId: string;
  readonly widgetId: string;
  readonly action: string;
  readonly actionKey: string;
  readonly values: unknown;
}

/** A `bot-turn:<id>` projection value, as K8 publishes it. */
export type TurnProjection = Turn & { readonly owner: string; readonly reason?: string };

/** The Host's record of one Turn: its latest projection and, once accepted, the reply that the user saw. */
export interface TurnRecord {
  readonly turnId: string;
  readonly botId: string;
  /** The Turn's K8 thread; absent exactly for a room seat Turn. */
  readonly threadId?: string;
  readonly root: string;
  /** Position in the transcript order: the input's `seq` for an input Turn. History after a clear compares it with the epoch. */
  readonly seq: number;
  readonly projection: TurnProjection;
  /** The reply body written to the transcript; absent for a Turn that ended without a visible reply. */
  readonly reply?: string;
}

/** One widget: its current item, and the transcript position that its first rev fixed (ADR-053 D2). */
export interface WidgetRecord {
  readonly anchor: number;
  /** The thread of the Turn that rendered its first rev: it shows, folds and is replaced only there (ADR-057). */
  readonly threadId: string;
  /** The Turn that rendered its first rev: the widget shows in that Turn's thread. */
  readonly turnId: string;
  readonly item: HostItem;
}

/** A widget as a report block may cite it (ADR-056 D3). */
export interface WidgetSource {
  readonly turnId: string;
  /** A clear above its anchor folded it (ADR-053 O5). */
  readonly folded: boolean;
  readonly item: HostItem;
}

/** `r` and the Host's report counter in decimal, without zero padding: the transcript key and the L1 `reportId`. */
export type ReportItemId = `r${number}`;

/** The copy that one ready attempt pins (ADR-056 D5). `ref` is that attempt's `snapshot.ref`. */
export interface ReportItemCopy {
  readonly ref: string;
  readonly item: JsonValue;
}

/** What a composition hands the store once the report has its id. */
export interface StagedReport {
  readonly payload: ReportPayload;
  /** The short subject codes of the report's envelope summary. */
  readonly subjects: readonly string[];
  readonly items: readonly ReportItemCopy[];
}

/** One accepted report (ADR-056 D5): its L1 payload (spec and attempts, no block data), its rev and the pinned copies. */
export interface ReportRecord extends StagedReport {
  readonly id: ReportItemId;
  readonly botId: string;
  /** Its Turn's thread, as for a widget. */
  readonly threadId: string;
  readonly turnId: string;
  /** The anchor base of its Turn, as for a widget (ADR-053 D2). */
  readonly anchor: number;
  /** 1 when composed, one more for each accepted patch or single-block retry. */
  readonly rev: number;
}

/** What `thread.report` answers (ADR-056 D7): the L1 payload and the copies that its ready attempts pin. */
export type ReportRead = Pick<ReportRecord, 'rev' | 'payload' | 'items'>;
export type ReportWriteResult = Pick<ReportRecord, 'id' | 'rev'>;

/** The K8 facts of a widget toolset call. Both functions are synchronous. */
export interface WidgetCaller {
  /**
   * The Turn that the calling task runs, or `undefined` once K8 committed a cancel or an end, or for a room seat Turn,
   * which has no thread to own a widget.
   */
  activeTurn(): (Pick<Turn, 'id' | 'botId' | 'source'> & { readonly threadId: string }) | undefined;
  /** K8's `inputRoot`: the Turn that an input committed. It can open a `k8.sqlite` transaction and wait for its lock. */
  inputRoot(actionId: string, threadId: string): string | undefined;
}

/** The K8 facts of a pages toolset call (same synchronous contract as a widget caller). */
export interface PageCaller {
  activeTurn(): (Pick<Turn, 'id' | 'botId' | 'source'> & { readonly threadId: string }) | undefined;
  inputRoot(actionId: string, threadId: string): string | undefined;
}

/** Metadata of one stored web page artifact and all of its immutable versions (ADR-0070 D4). */
export interface PageRecord {
  readonly id: PageItemId;
  readonly pageId: number;
  readonly botId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly anchor: number;
  readonly title: string;
  readonly version: number;
  readonly versions: readonly PageVersionSummary[];
}

/** The card a screenshot belongs to: the Bot, the Turn that proposed the card, and the card (ADR-058 D8). */
export interface EffectShotOwner {
  readonly botId: string;
  readonly turnId: string;
  readonly cardId: string;
}

/** One canonical PNG the runner encoded (ADR-058 D8). The Host stores and serves the bytes and never decodes them. */
export interface EffectShot {
  readonly step: number;
  readonly png: Uint8Array;
  readonly width: number;
  readonly height: number;
}
