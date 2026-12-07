/** The watch views the bridge carries (ADR-059 D9, D10). No field holds a credential: the inbox key stays in the Host. */
import type { WatchCheckError, WatchHealth, WatchUpgradeImpact } from '@byok-sdk/protocol/watch';
import type { WatchSecretState, WatchState } from '@byok-sdk/bot-collaboration/host-kit';

export type WatchConnectionView =
  | { readonly state: 'none' }
  /**
   * A connect began and may have created the Worker `scriptName` (the Host stopped during it, or it failed after the
   * upload): only a disconnect clears it, once the owner has deleted that Worker in the dashboard.
   */
  | { readonly state: 'interrupted'; readonly accountId: string; readonly scriptName: string }
  | {
    readonly state: 'connected' | 'upgrade_needed';
    readonly accountId: string;
    readonly url: string;
    readonly scriptName: string;
    readonly generation: number;
    /** The resident per-Worker Editor token was proven (ADR-058 D7). */
    readonly editorVerified: boolean;
  };

export interface WatchRowView {
  readonly id: string;
  readonly botId: string;
  readonly threadId: string;
  readonly title: string;
  readonly version: number;
  readonly state: WatchState;
  /** From the last `/v1/status`; null before one was read. */
  readonly health: WatchHealth | null;
  readonly lastCheckedAt: number | null;
  readonly nextCheckAt: number | null;
  readonly lastValue: number | null;
  readonly lastAsOf: number | null;
  readonly lastError: WatchCheckError | null;
  readonly pendingHits: number;
  /** Hit Turns in the watch's thread. */
  readonly hitTurns: number;
  /** The ledger holds it but the Worker's current generation does not yet: it gets no check until it is written back (D5). */
  readonly restoring: boolean;
  readonly unit: string;
}

export interface WatchPushEndpointView {
  readonly sourceId: string;
  readonly label: string;
  readonly vendor: string;
  readonly url: string;
}

export interface WatchView {
  readonly connection: WatchConnectionView;
  /** Which Cloudflare tokens custody holds, by presence only. */
  readonly credentials: { readonly adminToken: boolean; readonly editorToken: boolean };
  readonly secrets: readonly { readonly name: string; readonly state: WatchSecretState; readonly optional?: boolean }[];
  /** Public Worker inbound URLs for `signed_vendor_push` sources while connected (ADR-063 D2.3). */
  readonly pushEndpoints: readonly WatchPushEndpointView[];
  readonly watches: readonly WatchRowView[];
  /** D10, ADR-063 D4.3: deterministic pull estimate + unpredictable push watch count; `today` is the Worker's own count. */
  readonly usage: {
    readonly projected: {
      readonly checksPerDay: number; readonly rowWritesPerDay: number; readonly requestsPerDay: number;
      readonly pushWatchCount: number;
      readonly rowWritesShare: number; readonly requestsShare: number; readonly warn: boolean;
    };
    readonly today: { readonly day: string; readonly checks: number; readonly rowWrites: number; readonly alarms: number } | null;
    readonly freeTier: { readonly requestsPerDay: number; readonly rowWritesPerDay: number; readonly workerRequestsPerDay: number };
  };
  readonly statusReadAt: number | null;
  readonly lastError: { readonly code: string; readonly message: string; readonly at: number } | null;
  /** Standing-watch impact against this build's catalog while `connection.state === 'upgrade_needed'`; null otherwise. */
  readonly upgradeImpact: WatchUpgradeImpact | null;
  /** The dashboard pages where the owner deletes the Worker and revokes the tokens (ADR-058 D7). */
  readonly links: { readonly workers: string; readonly userApiTokens: string; readonly accountApiTokens: string };
}
