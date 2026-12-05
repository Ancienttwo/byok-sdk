/**
 * The shell's handoff to Host executable recovery commands: byok-shell spawns it
 * with command-specific arguments and reads one receipt line from stdout.
 * Types and constants only.
 */
import type { AsideSet, Move } from './types.ts';

export const START_FRESH_COMMAND = 'byok-desktop-start-fresh';
export const SNAPSHOT_COMMAND = 'byok-desktop-snapshot';
export const SNAPSHOT_STATUS_COMMAND = 'byok-desktop-snapshot-status';
export const RESTORE_COMMAND = 'byok-desktop-restore';

/** A file-name-safe timestamp for aside and staging names. */
export const stampOf = (date: Date): string => date.toISOString().replaceAll(':', '-');

/** The ISO 8601 time of a {@link stampOf} stamp, or undefined for a name no recovery action wrote. */
export function stampTime(stamp: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2}\.\d{3}Z)$/.exec(stamp);
  if (!match) return undefined;
  const iso = `${match[1]}:${match[2]}:${match[3]}`;
  return !Number.isNaN(Date.parse(iso)) && new Date(iso).toISOString() === iso ? iso : undefined;
}

/**
 * `code` is the SDK's `DeviceEnrollmentClearError` code, or `start_fresh_failed`.
 * `movedBack` is false only when a store could not be moved back after the failure.
 */
export type StartFreshReceipt =
  | { readonly ok: true; readonly moved: readonly Move[] }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly movedBack: boolean };

/** Receipt of {@link SNAPSHOT_COMMAND}: returns the finalized snapshot directory on success. */
export type SnapshotReceipt =
  | { readonly ok: true; readonly target: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Receipt of {@link SNAPSHOT_STATUS_COMMAND}: the complete snapshot of the queried version with when it was taken
 * (ISO 8601), or null, and the stores earlier recovery actions moved aside, newest first.
 */
export type SnapshotStatusReceipt =
  | { readonly ok: true; readonly snapshot: { readonly version: string; readonly target: string; readonly at: string } | null; readonly aside: readonly AsideSet[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Receipt of {@link RESTORE_COMMAND}: returns the moved-aside current Host store path on success. */
export type RestoreReceipt =
  | { readonly ok: true; readonly asidePath: string }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly movedBack: boolean };
