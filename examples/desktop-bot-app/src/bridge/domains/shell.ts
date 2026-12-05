/**
 * The shell bridge domain: what the window shows about the Host and the recovery
 * actions it offers (#1499 D3, D4; #1917). Main answers every method: it supervises
 * the Host, so it knows the state while no Host runs, and it stops the Host before
 * an action moves a store.
 */
import type { BridgeDomain } from '../domain.ts';
import type { SupervisedHostState } from '../protocol.ts';
import type { AsideSet, Move } from '../../recovery/types.ts';

export interface ShellView {
  /** Main's last view of the Host; null until the first Host state arrived. */
  readonly host: SupervisedHostState | null;
  /**
   * The complete snapshot this app version wrote before an update, which restore puts back while the Host is stopped,
   * with when it was taken (ISO 8601); null when there is none.
   */
  readonly restore: { readonly version: string; readonly at: string } | null;
  /** Why the snapshot could not be read; the Host state above still holds. */
  readonly restoreError: string | null;
  /** The stores earlier restores and start freshes moved aside, newest first; empty when the read failed (#2704). */
  readonly aside: readonly AsideSet[];
}

export interface ShellMethods {
  'shell.state': { params: undefined; result: ShellView };
  /**
   * Offered only while the Host is stopped: stops it, moves the current stores aside
   * (never deleting them), copies the snapshot of this app version back and restarts
   * the Host. Refused without a complete snapshot of this version, or while another
   * recovery action runs.
   */
  'shell.restore': { params: undefined; result: { asidePath: string } };
  /**
   * Offered only while the Host is stopped on a refused store: stops the Host, moves
   * the SDK store, the Host stores (with their snapshots) and the Agent homes aside,
   * clears the old device enrollment, and restarts the Host, which pairs a new
   * device. If the move-aside fails, the command attempts to roll back before the
   * Host restarts. Refused while another recovery action runs.
   */
  'shell.startFresh': { params: undefined; result: { moved: readonly Move[] } };
  /** Opens a native single-file picker: an MCP server executable, a Bot's uploaded file. Null when cancelled. */
  'shell.pickFile': { params: undefined; result: { path: string } | null };
  /** Opens a native single-folder picker: a skill folder, a Bot's linked folder. Null when cancelled. */
  'shell.pickFolder': { params: undefined; result: { path: string } | null };
}

export const SHELL_DOMAIN = {
  renderer: [],
  main: ['shell.state', 'shell.restore', 'shell.startFresh', 'shell.pickFile', 'shell.pickFolder'],
  shellToHost: [],
} as const satisfies BridgeDomain<ShellMethods>;
