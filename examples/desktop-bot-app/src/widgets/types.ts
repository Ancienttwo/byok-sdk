import type { ResultIssue } from '@byok-sdk/protocol';
import type {
  BaseComponent, BasePropsMap, FinanceComponent, FinancePropsMap, FinanceSnapshotMap, ISODate, WidgetItemId,
} from './spec.ts';

/** What the Host writes for a widget and answers to the model (ADR-053 D6, D7.1). */

interface ItemCommon {
  kind: 'widget';
  specVersion: 1;
  id: WidgetItemId;
  /** Host-stamped: 1 for a new widget, one more for each `replaces`. */
  rev: number;
  /** The actionIds whose submission is confirmed; present when there is at least one. */
  acceptedActions?: string[];
}

export type BaseItem = {
  [K in BaseComponent]: ItemCommon & {
    component: K;
    props: BasePropsMap[K];
    snapshot: null;
    state: 'ready' | 'partial' | 'empty';
    /** Only for a `table` in state `partial`. */
    page?: { shown: number; total: number };
  }
}[BaseComponent];

export type FinanceItem = {
  [K in FinanceComponent]: ItemCommon & {
    component: K;
    props: FinancePropsMap[K];
    snapshot: FinanceSnapshotMap[K];
    state: 'ready' | 'empty' | 'degraded';
    source: { label: string; asOf: ISODate };
  }
}[FinanceComponent];

export type HostItem = BaseItem | FinanceItem;

/** The `structuredContent` of an accepted call. */
export interface RenderWidgetResult {
  id: WidgetItemId;
  rev: number;
}

export type WidgetErrorCode =
  | 'widget_invalid'
  | 'widget_too_large'
  | 'widget_unknown_component'
  | 'widget_turn_limit'
  | 'widget_not_found'
  | 'widget_task_inactive'
  | 'snapshot_ref_unresolved'
  | 'snapshot_ref_ambiguous'
  | 'snapshot_ref_unavailable'
  | 'snapshot_invalid';

/** The body of a refused call, returned with `isError: true`; the shape of a `submit_result` rejection. */
export interface WidgetFailure {
  error: WidgetErrorCode;
  reason: string;
  /** Pointers go into the arguments, except for `snapshot_invalid`, where they go into the referenced tool result. */
  issues: ResultIssue[];
  /** True when issues beyond the limit were dropped. */
  truncated: boolean;
}

export type WidgetOutcome<T> = { ok: true; value: T } | { ok: false; failure: WidgetFailure };
