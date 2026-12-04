import type { ResultIssue } from '@byok-sdk/protocol';
import type { ReportErrorCode } from '@byok-sdk/protocol/report-layout';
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
  | 'WIDGET_INVALID'
  | 'WIDGET_TOO_LARGE'
  | 'WIDGET_UNKNOWN_COMPONENT'
  | 'WIDGET_TURN_LIMIT'
  | 'WIDGET_NOT_FOUND'
  | 'WIDGET_TASK_INACTIVE'
  | 'SNAPSHOT_REF_UNRESOLVED'
  | 'SNAPSHOT_REF_AMBIGUOUS'
  | 'SNAPSHOT_REF_UNAVAILABLE'
  | 'SNAPSHOT_INVALID';

/**
 * The codes of a refused `compose_report` call (ADR-056 D3): the L1 report-level codes that a composition can produce,
 * the Host's own `REPORT_TURN_LIMIT`, and ADR-053's `WIDGET_TASK_INACTIVE`.
 */
export type ReportToolErrorCode =
  | Extract<ReportErrorCode, 'REPORT_SPEC_INVALID' | 'REPORT_NARRATIVE_UNSUPPORTED_NUMBER' | 'REPORT_PAYLOAD_LIMIT' | 'REPORT_NO_READY_BLOCK'>
  | 'REPORT_TURN_LIMIT'
  | 'WIDGET_TASK_INACTIVE';

/**
 * The body of a refused call of the widget toolset, returned with `isError: true`; the shape of a `submit_result`
 * rejection (ADR-053 D6). `render_widget` and `compose_report` share it.
 */
export interface ToolFailure<E extends string> {
  error: E;
  reason: string;
  /** Pointers go into the arguments, except for `SNAPSHOT_INVALID`, where they go into the referenced tool result. */
  issues: ResultIssue[];
  /** True when issues beyond the limit were dropped. */
  truncated: boolean;
}

export type ToolOutcome<T, E extends string> = { ok: true; value: T } | { ok: false; failure: ToolFailure<E> };

export type WidgetFailure = ToolFailure<WidgetErrorCode>;
export type WidgetOutcome<T> = ToolOutcome<T, WidgetErrorCode>;
export type ReportToolOutcome<T> = ToolOutcome<T, ReportToolErrorCode>;
