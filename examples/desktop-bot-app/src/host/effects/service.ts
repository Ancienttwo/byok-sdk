/**
 * The Host's external operations (ADR-058): the settings, the session leases, the offer and the connector. The Host
 * composes it once (`compose.ts`); the k8 domain binds K8 and the store to it, and the effects domain serves its views.
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { BotOptions } from '@byok-sdk/bot-collaboration';
import type { SessionConfig } from '../../effects/protocol.ts';
import { browserSessionName, runtimeRoot } from '../../effects/private-dir.ts';
import type { HostStore } from '../store/store.ts';
import { cleanupBrowserSession, cleanupLeftoverBrowserSessions, removeEmptyPrivateRuntimeRoot } from './browser-cleanup.ts';
import { effectsConnector, type CardPort } from './connector.ts';
import { effectsOffer, type EffectsOffer } from './offer.ts';
import type { RunnerCommand } from './runner-process.ts';
import { EffectSessions, type EffectSessionsOptions, type SessionKey } from './sessions.ts';
import type { EffectsSettingsStore } from './settings.ts';
import { EffectsTools } from './tools.ts';
import type { CloseSessionParams, EffectShotView, EffectsBackend, EffectsSettings, EffectsView, SetEnabledParams } from './types.ts';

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
  /** The offer changed (a switch turned): Turns frozen after it take the new offer (`Conversation.offerChanged`). */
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
  /** The browser and computer programs; default: installed by the Host under `<hostStorageRoot>/tools`. The tests replace it. */
  readonly tools?: EffectsTools;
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
  readonly #tools: EffectsTools;
  /** Aborted when a kind is turned off, then replaced when it is turned on again, so a waiting card never outlives an off. */
  readonly #turnedOff: Record<EffectsBackend, AbortController> = { browser: new AbortController(), desktop: new AbortController() };
  #settings: EffectsSettings;
  #binding: EffectsBinding | undefined;
  #closed = false;
  /** Switch saves, one at a time. */
  #saving: Promise<unknown> = Promise.resolve();

  constructor(options: EffectsServiceOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#layout = effectsLayout(options.hostStorageRoot, options.runtimeBase, options.sessions?.platform);
    this.#tools = options.tools ?? new EffectsTools({ root: path.join(options.hostStorageRoot, 'tools'), changed: () => options.changed() });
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
   * Binds the store and K8's offer hook, and returns the connector K8 takes once it gives its side of it. Reads the
   * installed programs and starts installing those a switched-on kind still lacks, in the background. Asks the
   * `agent-browser` CLI to close any leftover sessions under this Host's verified `runtimeRoot` first, then removes
   * leftovers of archived Bots.
   */
  async bind(binding: EffectsBinding, archived: readonly string[]): Promise<(port: CardPort) => BotOptions['connector']> {
    if (this.#binding) throw new Error('External operations are already bound');
    this.#binding = binding;
    await this.#tools.load();
    for (const kind of ['browser', 'desktop'] as const) if (this.#settings[kind]) this.#tools.prepare(kind);
    const agentBrowser = this.#tools.installed('browser')?.agentBrowser;
    await cleanupLeftoverBrowserSessions({
      runtimeRoot: this.#layout.runtimeRoot,
      ...(agentBrowser === undefined ? {} : { executable: agentBrowser }),
      ...(this.#options.sessions?.platform === undefined ? {} : { platform: this.#options.sessions.platform }),
      ...(this.#options.sessions?.env === undefined ? {} : { env: this.#options.sessions.env }),
      ...(this.#options.sessions?.cleanupGraceMs === undefined ? {} : { graceMs: this.#options.sessions.cleanupGraceMs }),
    }).catch((error: unknown) => {
      console.error('Could not clean up leftover external browser sessions:', error);
    });
    for (const botId of archived) await this.#forget(botId);
    return port => effectsConnector({
      sessions: this.#sessions, enabled: kind => this.#settings[kind], ensure: kind => this.#tools.ensure(kind as 'browser'),
      turnedOff: kind => this.#turnedOff[kind].signal,
      closed: () => this.#closed, changed: () => this.#options.changed(),
      recordShots: (owner, shots) => this.#bound().store.recordShots(owner, shots),
    }, port);
  }

  view(): EffectsView {
    const sessions = this.#sessions.view();
    const tools = (kind: EffectsBackend) => this.#settings[kind] ? this.#tools.state(kind) : 'off';
    return {
      settings: this.#settings, tools: { browser: tools('browser'), desktop: tools('desktop') },
      browserSessions: sessions.browser, desktopSession: sessions.desktop,
    };
  }

  /** The card ids that wait behind another card of their session (ADR-058 D6), for the card's phase and its thread's status. */
  queuedCards(): ReadonlySet<string> {
    const sessions = this.#sessions.view();
    return new Set([...Object.values(sessions.browser), ...(sessions.desktop ? [sessions.desktop] : [])]
      .flatMap(session => session.running === null ? [] : session.queued));
  }

  /**
   * Turns one kind on or off. Off ends its sessions, settles the cards still waiting for its programs as not run, and drops
   * it from the offer; on adds it back (new cards only) and installs its programs in the background when they are missing.
   */
  setEnabled(params: SetEnabledParams): Promise<EffectsView> {
    const save = this.#saving.then(async (): Promise<EffectsView> => {
      if (this.#settings[params.backend] !== params.enabled) {
        const next = { ...this.#settings, [params.backend]: params.enabled };
        await this.#options.store.write(next);
        this.#settings = next;
        if (params.enabled) this.#turnedOff[params.backend] = new AbortController();
        else this.#turnedOff[params.backend].abort();
        if (!params.enabled) await this.#sessions.endKind(params.backend, `${params.backend === 'browser' ? 'Browser' : 'Computer'} use was turned off`);
        await this.#binding?.offerChanged();
      }
      if (params.enabled && this.#binding) this.#tools.prepare(params.backend);
      this.#options.changed();
      return this.view();
    });
    this.#saving = save.catch(() => {});
    return save;
  }

  /** Installs a switched-on kind's programs again after a failed install; a kind that is off, ready or installing is left as it is. */
  retryInstall(backend: EffectsBackend): EffectsView {
    if (this.#settings[backend]) this.#tools.prepare(backend);
    return this.view();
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
        ...(this.#tools.installed('browser') ? { executable: this.#tools.installed('browser')!.agentBrowser } : {}),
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

  /** A session's fixed configuration, derived only from the Bot id, the Host layout and the installed programs (ADR-058 D6). */
  #config(key: SessionKey): SessionConfig {
    if (key.kind === 'browser') {
      const browser = this.#tools.installed('browser');
      if (!browser) throw new Error('Browser use is not ready on this device');
      return {
        backend: 'agent-browser', executable: browser.agentBrowser, chromeExecutable: browser.chrome, session: browserSessionName(key.botId),
        profileDir: this.#layout.profileDir(key.botId), stateDir: this.#layout.browserStateDir(key.botId),
        runtimeDir: this.#layout.browserRuntimeDir(key.botId),
      };
    }
    const desktop = this.#tools.installed('desktop');
    if (!desktop) throw new Error('Computer use is not ready on this device');
    return { backend: 'agent-desktop', executable: desktop.agentDesktop, stateDir: this.#layout.desktopStateDir };
  }
}
