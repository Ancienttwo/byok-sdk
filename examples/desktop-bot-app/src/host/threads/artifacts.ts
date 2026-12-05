/**
 * A thread's artifacts (#2733, DESIGN.md §29): its widgets (`w<n>`) and reports (`r<n>`). One order serves the
 * transcript, the thread's carousel and the Bot's Library: a Turn's artifacts sit after its anchor entry (ADR-053 D2),
 * its widgets by id, then its report (ADR-056 D5). Newest first is the reverse of that order.
 */
import type { WidgetItemId } from '../../widgets/spec.ts';
import type { ReportItemId } from '../store/types.ts';

/** The key of an artifact in its thread's transcript, which `thread.items` holds and the detail panel opens. */
export type ArtifactKey = WidgetItemId | ReportItemId;

/**
 * How far after its anchor entry an artifact sits in the transcript: past the Turn's status row and prompt, a widget
 * before its Turn's report, both before the Turn's thread cards, question and reply.
 */
export const ARTIFACT_SLOT = { widget: 0.125, report: 0.1875 } as const;

/** What the order reads of one artifact. */
export interface ArtifactPlace {
  readonly anchor: number;
  readonly key: ArtifactKey;
}

const slotOf = (key: ArtifactKey): number => (key.startsWith('w') ? ARTIFACT_SLOT.widget : ARTIFACT_SLOT.report);

/** Newest first: the later anchor, then a report before its Turn's widgets, then the higher id. */
export const compareNewestFirst = (a: ArtifactPlace, b: ArtifactPlace): number =>
  b.anchor - a.anchor || slotOf(b.key) - slotOf(a.key) || Number(b.key.slice(1)) - Number(a.key.slice(1));

export const newestFirst = <T extends ArtifactPlace>(artifacts: readonly T[]): T[] => [...artifacts].sort(compareNewestFirst);
