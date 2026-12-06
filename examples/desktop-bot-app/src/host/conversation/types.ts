import type { DreamRecord } from '@byok-sdk/bot-collaboration/host-kit';
import type { ModelChoice, RolePreset } from './catalog.ts';
import type { ThreadGroup } from '../threads/project.ts';
import type { BotView, ThreadView } from './view.ts';

/** The workspace snapshot (`board.view`, DESIGN.md §23), shared between the Host service and the bridge contract. */
export interface BoardView {
  /** The rail. */
  readonly bots: readonly BotView[];
  readonly roles: readonly RolePreset[];
  readonly models: readonly ModelChoice[];
  /** All: every listed Bot's threads that are not idle, in status groups. */
  readonly groups: readonly ThreadGroup[];
  /** How many threads need the owner (All's badge). */
  readonly needsYou: number;
  /** The selected Bot's threads in status groups (the Threads tab); absent when no Bot is selected or it is unknown. */
  readonly bot?: { readonly botId: string; readonly groups: readonly ThreadGroup[] };
  /** The selected thread's conversation; absent without a Bot, or when the Bot has no such thread. */
  readonly thread?: ThreadView;
  /** Some Bot has open work or a profile catching up: the renderer reads again while this holds. */
  readonly busy: boolean;
  /** The computer the Host runs on, by its network name without `.local` (#2704: Activity's device card). */
  readonly deviceName: string;
}

/** One Bot's memory (`bot.memory`): its Agent home's files and K8's dream record. `null` marks a value the Host cannot read. */
export interface BotMemory {
  /** `MEMORY.md`. Over `limitBytes`, the device fails the Bot's tasks before they start. */
  readonly resident: { readonly byteCount: number; readonly limitBytes: number; readonly overLimit: boolean } | null;
  /** The regular files under `notes/`. */
  readonly notes: { readonly count: number; readonly bytes: number } | null;
  /** How this Bot's last dream occurrence ended (K8's `snapshot().dreams`); null before its first. `at` is ISO 8601. */
  readonly lastDream: (Pick<DreamRecord, 'outcome' | 'reason' | 'template' | 'fallback'> & { readonly at: string }) | null;
  /**
   * When the Bot's next dream slot is due (K8's `nextDream`, ISO 8601); null while it has none: dreaming is off for the
   * device or the Bot, or the slot is not reserved yet. The slot dreams only if the Bot finished a Turn since its last dream.
   */
  readonly nextDream: string | null;
}
