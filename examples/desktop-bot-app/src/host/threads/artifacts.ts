/**
 * A thread's artifacts (#2733, DESIGN.md §29, ADR-0070 D4): its widgets (`w<n>`), reports (`r<n>`) and web pages
 * (`g<n>`). One order serves the transcript, the thread's carousel and the Bot's Library: a Turn's artifacts sit after
 * its anchor entry (ADR-053 D2), widgets by id, then reports (ADR-056 D5), then pages (ADR-0070 D4). Newest first is
 * the reverse of that order.
 */
import type { PageItemId } from '../../pages/types.ts';
import type { WidgetItemId } from '../../widgets/spec.ts';
import type { ReportItemId } from '../store/types.ts';

/** The key of an artifact in its thread's transcript, which `thread.items` holds and the detail panel or browser opens. */
export type ArtifactKey = WidgetItemId | ReportItemId | PageItemId;

/**
 * How far after its anchor entry an artifact sits in the transcript: past the Turn's status row and prompt, widgets
 * before reports before pages, all before the Turn's thread cards (0.2), question (0.25) and reply.
 */
export const ARTIFACT_SLOT = { widget: 0.125, report: 0.1875, page: 0.1953125 } as const;

/** What the order reads of one artifact. */
export interface ArtifactPlace {
  readonly anchor: number;
  readonly key: ArtifactKey;
}

const slotOf = (key: ArtifactKey): number => (
  key.startsWith('w') ? ARTIFACT_SLOT.widget
    : key.startsWith('r') ? ARTIFACT_SLOT.report
      : ARTIFACT_SLOT.page
);

/** Newest first: the later anchor, then pages before reports before widgets of the same Turn, then the higher id. */
export const compareNewestFirst = (a: ArtifactPlace, b: ArtifactPlace): number =>
  b.anchor - a.anchor || slotOf(b.key) - slotOf(a.key) || Number(b.key.slice(1)) - Number(a.key.slice(1));

export const newestFirst = <T extends ArtifactPlace>(artifacts: readonly T[]): T[] => [...artifacts].sort(compareNewestFirst);
