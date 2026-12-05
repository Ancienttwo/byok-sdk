/**
 * The Host's external operations (ADR-058): the settings, the session leases, the offer and the connector. The Host
 * composes it once (`compose.ts`); the k8 domain binds K8 and the store to it, and the effects domain serves its views.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { CardConnector } from '@byok-sdk/bot-collaboration/host-kit';
import type { SessionConfig } from '../../effects/protocol.ts';
import { browserSessionName, runtimeRoot } from '../../effects/private-dir.ts';
import type { HostStore } from '../store/store.ts';
import { cleanupBrowserSession, cleanupLeftoverBrowserSessions, removeEmptyPrivateRuntimeRoot } from './browser-cleanup.ts';
import { effectsConnector, type CardPort } from './connector.ts';
import { effectsOffer, type EffectsOffer } from './offer.ts';
import type { RunnerCommand } from './runner-process.ts';
import { EffectSessions, type EffectSessionsOptions, type SessionKey } from './sessions.ts';
import { checkSettings, hostProbe, type EffectsSettingsStore, type ExecutableProbe } from './settings.ts';
import type { CloseSessionParams, EffectShotView, EffectsSaveResult, EffectsSettings, EffectsView } from './types.ts';

/** Where a Bot's browser keeps its profile and run state, and the desktop session its run state (ADR-058 D6). */
export function effectsLayout(hostStorageRoot: string, runtimeBase?: string, platform: NodeJS.Platform = process.platform) {
  const root = path.join(hostStorageRoot, 'host', 'effects');
  const short = runtimeRoot(hostStorageRoot, platform, runtimeBase);
  const bot = (botId: string) => path.join(root, 'browser', `bot-${botId}`);
  return {
    /** Everything of one Bot's browser: deleted when the Bot is archived. */
    botDir: bot,
    profileDir: (botId: string) => path.join(bot(botId), 'profile'),
    browserStateDir: (botId: string) => path.join(bot(botId), 'run'),
    desktopStateDir: path.join(root, 'desktop', 'run'),
    /** The browser's short socket and temp dir (protocol.ts `runtimeDir`): under `/tmp` on POSIX, removed with the session. */
    browserRuntimeDir: (botId: string) => short === undefined ? path.join(bot(botId), 'run', 'rt') : path.join(short, browserSessionName(botId)),
    /** The Host's short runtime root (POSIX), removed at Host close once every session ended. */
    runtimeRoot: short,
  };
}

/** What the k8 domain binds once K8 and the Host store are open. */
export interface EffectsBinding {
  readonly store: Pick<HostStore, 'recordShots' | 'shot' | 'deleteShots'>;
  /** The offer changed (settings saved): Turns frozen after it take the new offer (`Conversation.offerChanged`). */
  offerChanged(): Promise<void>;
}

export interface EffectsServiceOptions {
  readonly hostStorageRoot: string;
  /** How the Host re-enters its own executable as the runner role. */
  readonly runner: RunnerCommand;
  readonly store: EffectsSettingsStore;
  /** The settings read at Host start. */
  readonly settings: EffectsSettings;
  /** The Host's views changed. */
  changed(): void;
  readonly probe?: ExecutableProbe;
  /** The directory the short runtime root goes in (POSIX); default `/tmp`. The tests keep it under their own temp root. */
  readonly runtimeBase?: string;
  /** Windows: SDK native asset root holding koffi.node (`resolveSdkHosting().daemon.nativeAssetRoot`). */
  readonly nativeAssetRoot?: string;
  /** Session timing and bounds; the tests shorten them. */
  readonly sessions?: Omit<EffectSessionsOptions, 'runner' | 'config' | 'changed'>;
}

export class EffectsService {
  readonly #options: EffectsServiceOptions;
  readonly #layout: ReturnType<typeof effectsLayout>;
  readonly #sessions: EffectSessions;
  readonly offer: EffectsOffer;
  #settings: EffectsSettings;
  #binding: EffectsBinding | undefined;
  #closed = false;
  /** Settings saves, one at a time. */
  #saving: Promise<unknown> = Promise.resolve();

  constructor(options: EffectsServiceOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#layout = effectsLayout(options.hostStorageRoot, options.runtimeBase, options.sessions?.platform);
    this.#sessions = new EffectSessions({
      ...(options.nativeAssetRoot === undefined ? {} : { nativeAssetRoot: options.nativeAssetRoot }),
      ...options.sessions,
      runner: options.runner,
      config: key => this.#config(key),
      changed: () => options.changed(),
    });
    this.offer = effectsOffer({
      settings: () => this.#settings,
      latestObservation: key => this.#sessions.latestObservation(key),
    });
  }

  /**
   * Binds the store and K8's offer hook, and returns the connector K8 takes once it gives its side of it. Asks
   * `agent-browser` CLI to close any leftover sessions under this Host's verified `runtimeRoot` first, then removes
   * leftovers of archived Bots.
   */
  async bind(binding: EffectsBinding, archived: readonly string[]): Promise<(port: CardPort) => CardConnector> {
    if (this.#binding) throw new Error('External operations are already bound');
    this.#binding = binding;
    await cleanupLeftoverBrowserSessions({
      runtimeRoot: this.#layout.runtimeRoot,
      ...(this.#settings.browser ? { executable: this.#settings.browser.agentBrowser } : {}),
      ...(this.#options.sessions?.platform === undefined ? {} : { platform: this.#options.sessions.platform }),
      ...(this.#options.sessions?.env === undefined ? {} : { env: this.#options.sessions.env }),
      ...(this.#options.sessions?.cleanupGraceMs === undefined ? {} : { graceMs: this.#options.sessions.cleanupGraceMs }),
    }).catch((error: unknown) => {
      console.error('Could not clean up leftover external browser sessions:', error);
    });
    for (const botId of archived) await this.#forget(botId);
    return port => effectsConnector({
      sessions: this.#sessions, settings: () => this.#settings, closed: () => this.#closed, changed: () => this.#options.changed(),
      recordShots: (owner, shots) => this.#bound().store.recordShots(owner, shots), probe: this.#options.probe ?? hostProbe,
    }, port);
  }

  view(): EffectsView {
    const sessions = this.#sessions.view();
    return { settings: this.#settings, browserSessions: sessions.browser, desktopSession: sessions.desktop };
  }

  /** The card ids that wait behind another card of their session (ADR-058 D6), for the card's phase and its thread's status. */
  queuedCards(): ReadonlySet<string> {
    const sessions = this.#sessions.view();
    return new Set([...Object.values(sessions.browser), ...(sessions.desktop ? [sessions.desktop] : [])]
      .flatMap(session => session.running === null ? [] : session.queued));
  }

  /**
   * Checks and saves the whole settings document. A backend whose paths changed or went away ends its sessions, which run
   * the old executables, and the offer is recomputed.
   */
  saveSettings(next: EffectsSettings): Promise<EffectsSaveResult> {
    const save = this.#saving.then(async (): Promise<EffectsSaveResult> => {
      const refusal = await checkSettings(next, this.#options.probe ?? hostProbe);
      if (refusal) return refusal;
      const prior = this.#settings;
      await this.#options.store.write(next);
      this.#settings = next;
      const same = (a: object | undefined, b: object | undefined) => JSON.stringify(a) === JSON.stringify(b);
      if (!same(prior.browser, next.browser)) await this.#sessions.endKind('browser', 'The browser settings changed');
      if (!same(prior.desktop, next.desktop)) await this.#sessions.endKind('desktop', 'The desktop settings changed');
      if (Boolean(prior.browser) !== Boolean(next.browser) || Boolean(prior.desktop) !== Boolean(next.desktop)) await this.#binding?.offerChanged();
      this.#options.changed();
      return { ok: true, view: this.view() };
    });
    this.#saving = save.catch(() => {});
    return save;
  }

  /** The owner closes a session from Preview (ADR-058 D5). Closing one that is not live does nothing. */
  async closeSession(params: CloseSessionParams): Promise<void> {
    await this.#sessions.end('desktop' in params ? { kind: 'desktop' } : { kind: 'browser', botId: params.botId }, 'The owner closed the session');
  }

  /** One stored screenshot by id, or null once it was deleted. */
  shot(id: string): EffectShotView | null {
    const shot = this.#bound().store.shot(id);
    return shot ? { png: Buffer.from(shot.png).toString('base64'), width: shot.width, height: shot.height } : null;
  }

  /** A Bot was archived: its browser session ends, and its profile and screenshots are deleted (ADR-058 D5, D6). */
  async botArchived(botId: string): Promise<void> {
    await this.#forget(botId);
  }

  /** Host close: no card settles from now on, and every session ends before K8 closes. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#sessions.close();
    // Remove `runtimeRoot` only if verified private and empty (a session whose daemon did not answer keeps its dir).
    await removeEmptyPrivateRuntimeRoot(this.#layout.runtimeRoot, this.#options.sessions?.platform);
  }

  async #forget(botId: string): Promise<void> {
    await this.#sessions.end({ kind: 'browser', botId }, 'The Bot was archived');
    await rm(this.#layout.botDir(botId), { recursive: true, force: true });
    if (this.#layout.runtimeRoot !== undefined) {
      await cleanupBrowserSession({
        session: browserSessionName(botId),
        runtimeDir: this.#layout.browserRuntimeDir(botId),
        ...(this.#settings.browser ? { executable: this.#settings.browser.agentBrowser } : {}),
        ...(this.#options.sessions?.platform === undefined ? {} : { platform: this.#options.sessions.platform }),
        ...(this.#options.sessions?.env === undefined ? {} : { env: this.#options.sessions.env }),
        ...(this.#options.sessions?.cleanupGraceMs === undefined ? {} : { graceMs: this.#options.sessions.cleanupGraceMs }),
      }).catch(() => undefined);
    }
    this.#bound().store.deleteShots(botId);
  }

  #bound(): EffectsBinding {
    if (!this.#binding) throw new Error('External operations are not bound yet');
    return this.#binding;
  }

  /** A session's fixed configuration, derived only from the Bot id, the Host layout and the registered paths (ADR-058 D6). */
  #config(key: SessionKey): SessionConfig {
    if (key.kind === 'browser') {
      const browser = this.#settings.browser;
      if (!browser) throw new Error('Browser operations are not set up on this device');
      return {
        backend: 'agent-browser', executable: browser.agentBrowser, chromeExecutable: browser.chrome, session: browserSessionName(key.botId),
        profileDir: this.#layout.profileDir(key.botId), stateDir: this.#layout.browserStateDir(key.botId),
        runtimeDir: this.#layout.browserRuntimeDir(key.botId),
      };
    }
    const desktop = this.#settings.desktop;
    if (!desktop) throw new Error('Desktop operations are not set up on this device');
    return { backend: 'agent-desktop', executable: desktop.agentDesktop, stateDir: this.#layout.desktopStateDir };
  }
}
