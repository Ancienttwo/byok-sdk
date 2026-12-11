/**
 * The shell bridge domain: what the window shows about the Host and the recovery
 * actions it offers (#1499 D3, D4; #1917). Main answers every method: it supervises
 * the Host, so it knows the state while no Host runs, and it stops the Host before
 * an action moves a store.
 */
import type { BridgeDomain } from '../domain.ts';
import type { SupervisedHostState } from '../protocol.ts';
import type { AsideSet, Move } from '../../recovery/types.ts';
import type { PageRef } from './bot.ts';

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
   * (never deleting them), copies the snapshot of this app version back and relaunches
   * the app. Refused without a complete snapshot of this version, or while another
   * recovery action runs.
   */
  'shell.restore': { params: undefined; result: { asidePath: string } };
  /**
   * Offered only while the Host is stopped on a refused store: stops the Host, moves
   * the SDK store, the Host stores (with their snapshots) and the Agent homes aside,
   * clears the old device enrollment, and relaunches the app, which pairs a new
   * device. A refusal moves everything back. Refused while another recovery action runs.
   */
  'shell.startFresh': { params: undefined; result: { moved: readonly Move[] } };
  /** Opens a native single-file picker: an MCP server executable, a Bot's uploaded file. Null when cancelled. */
  'shell.pickFile': { params: undefined; result: { path: string } | null };
  /** Opens a native single-folder picker: a skill folder, a Bot's linked folder. Null when cancelled. */
  'shell.pickFolder': { params: undefined; result: { path: string } | null };
  /**
   * #2704: opens a Bot's `MEMORY.md` in its default app (the memory tab's Edit). Main asks the Host for the path
   * (`bot.memoryFile`), so the renderer names only the Bot. The platform's own file services do it (NSH `open_path`),
   * not the `openUrl` capability, which stays https-only.
   */
  'shell.openMemory': { params: { botId: string }; result: null };
  /**
   * Opens a native save dialog with `name` suggested and writes `text` where the user chose: a report's CSV
   * (ADR-056 D17). `name` is a plain `.csv` file name; the renderer never names a folder. Null when cancelled.
   */
  'shell.saveFile': { params: { name: string; text: string }; result: { path: string } | null };
  /**
   * Writes `html`, a report's self-contained print document, as `name` in the app's print folder (the last print is
   * removed first) and opens it in the default browser, whose print dialog prints it or saves a PDF (ADR-056 D18). `name`
   * is a plain `.html` file name; the renderer never names a folder. NSH has no print API, and `openUrl` stays https-only.
   */
  'shell.print': { params: { name: string; html: string }; result: { path: string } };
  /**
   * ADR-0070 D5: asks the Host (`bot.pageFile`) for a stored page artifact version's static shell HTML path and opens
   * it in the user's default browser via `open_path`. The renderer passes only `PageRef`, never HTML or a path.
   */
  'shell.openPage': { params: PageRef; result: { path: string } };
  /**
   * ADR-0070 D5, D7: asks the Host (`bot.pageFile`) for a stored page version's shell HTML file, opens a native `.html`
   * save dialog with the Host's suggested name, and copies the shell file to the user's chosen path. Null when cancelled.
   */
  'shell.savePage': { params: PageRef; result: { path: string } | null };
  /**
   * The macOS privacy permissions computer use needs, as this app holds them now (ADR-058 D7); null on other platforms,
   * which ask for none. macOS charges them to the app, so the app process answers, never the Host.
   */
  'shell.computerAccess': { params: undefined; result: ComputerAccess | null };
  /**
   * Lists the app in the Accessibility or Screen Recording pane of System Settings and opens that pane, so the person only
   * flips its switch. Answers the permissions after the request; refused (`unsupported`) off macOS.
   */
  'shell.requestComputerAccess': { params: { kind: 'accessibility' | 'screenRecording' }; result: ComputerAccess | null };
  /**
   * Opens the system settings page where the person allows voice input (ADR-0074): Privacy & Security on macOS (Microphone
   * and Speech Recognition), Settings › Privacy › Speech on Windows. Refused (`unsupported`) elsewhere.
   */
  'shell.openVoiceSettings': { params: undefined; result: null };
}

/** What macOS allows this app now: reading and driving other apps, and capturing the screen for Preview. */
export interface ComputerAccess {
  readonly accessibility: boolean;
  readonly screenRecording: boolean;
}

export const SHELL_DOMAIN = {
  renderer: [],
  main: [
    'shell.state', 'shell.restore', 'shell.startFresh', 'shell.pickFile', 'shell.pickFolder', 'shell.openMemory', 'shell.saveFile', 'shell.print',
    'shell.openPage', 'shell.savePage',
    'shell.computerAccess', 'shell.requestComputerAccess', 'shell.openVoiceSettings',
  ],
  shellToHost: [],
} as const satisfies BridgeDomain<ShellMethods>;
