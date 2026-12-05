/** One rename an action did, so a failure can undo it. */
export interface Move { readonly from: string; readonly to: string }

/** The stores one recovery action moved aside under one stamp: when (ISO 8601) and where they are now. */
export interface AsideSet {
  readonly at: string;
  readonly paths: readonly string[];
}
