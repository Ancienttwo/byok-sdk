/**
 * The Host's bridge domains. Each domain owns its methods
 * (`src/bridge/domains/<domain>.ts`) and its handlers
 * (`src/host/<domain>/domain.ts`); this file only composes them. A signal one
 * domain gives another meets here, so no domain imports another.
 */
import path from 'node:path';
import type { Daemon, DaemonConfig, RuntimeAdapter, SdkHelperHostConfig } from '@byok-sdk/client';
import type { AgentMessageInput, BotCollaboration } from '@byok-sdk/bot-collaboration';
import type { ByokServer, DueWake } from '@byok-sdk/server';
import { joinHandlers, type MethodHandlers, type MethodTable } from '../bridge/domain.ts';
import { MAIN_METHODS, type HostMethods, type MainMethod } from '../bridge/protocol.ts';
import { createActivityDomain } from './activity/domain.ts';
import { createAgentsDomain } from './agents/domain.ts';
import { createEffectsDomain } from './effects/domain.ts';
import { createConnectDomain, type ConnectOptions } from './connect/domain.ts';
import { createUsageDomain } from './usage/domain.ts';
import type { UsageOptions } from './usage/types.ts';
import { createPermissionsDomain, type PermissionsFile } from './permissions/domain.ts';
import type { ProductToolsetPolicy } from './permissions/product-toolsets.ts';
import { HostStore } from './store/store.ts';
import { createWatchDomain } from './watch/domain.ts';
import type { WatchService } from './watch/service.ts';
import type { EffectsService } from './effects/service.ts';
import { createK8Domain } from './k8/domain.ts';
import { ProviderProfiles } from './keys/catalog.ts';
import { createKeysDomain } from './keys/domain.ts';
import { keysDbPath } from './keys/launcher.ts';
import { createSettingsDomain, type McpToolsetsController } from './settings/domain.ts';
import type { SkillsController } from './settings/skills-controller.ts';
import { TaskLinks } from './task-links.ts';
import type { ReportExtensionsFactory } from './reports/extensions.ts';
import type { WidgetToolsetHandlers } from './widgets/service.ts';

/** The embedded server's wake and Agent message consumers. */
export interface ServerConsumers {
  consume(wake: DueWake, signal: AbortSignal): Promise<void>;
  consumeMessage(input: AgentMessageInput): ReturnType<BotCollaboration['consumeMessage']>;
}

/** What a domain composes from: the running Host and the layout and daemon configuration it runs with. */
export interface HostContext {
  readonly daemon: Daemon;
  readonly store: HostStore;
  readonly connect?: ConnectOptions;
  readonly usage?: UsageOptions;
  readonly productToolsets: ProductToolsetPolicy;
  readonly permissions: PermissionsFile;
  readonly sdkHelperHost?: SdkHelperHostConfig;
  readonly daemonConfig: DaemonConfig;
  /** The runtime adapters `composeHost` built for `createDaemonWithAdapters`, reused by on-demand auth probes. */
  readonly adapters: readonly RuntimeAdapter[];
  /** Aborted when Host shutdown starts, before in-flight RPCs are drained, so long probes cancel promptly. */
  readonly shutdownSignal?: AbortSignal;
  readonly server: ByokServer;
  readonly storeDir: string;
  readonly hostStorageRoot: string;
  /** The server exists before any domain, so its deliveries wait until the k8 domain binds the consumers, once. */
  readonly consumers: { bind(consumers: ServerConsumers): void };
  /** The widget toolset's routes, when this Host has the toolset. They answer 503 until the k8 domain binds them. */
  readonly widgets?: { bind(handlers: WidgetToolsetHandlers): void };
  /** The report extension points (ADR-056 D12), made once the k8 domain has opened the Host store. */
  readonly reportExtensions: ReportExtensionsFactory;
  /** A domain's views changed: the Host pushes its state again, so main hints the renderer to pull. */
  changed(): void;
  /** The keys store's profiles: the keys domain reports custody receipts, the k8 domain builds its catalog from them. */
  readonly profiles: ProviderProfiles;
  readonly mcpToolsets: McpToolsetsController;
  readonly skills: SkillsController;
  /** The external operations (ADR-058): the k8 domain binds K8 and the store to them, the effects domain serves their views. */
  readonly effects: EffectsService;
  /** Watches (ADR-059), when this build ships a watch Worker template: the k8 domain binds K8 to them, the watch domain serves them. */
  readonly watches?: WatchService;
  /** The k8 domain binds each task's Bot and Turn, the activity domain the tasks' pending approvals. */
  readonly tasks: TaskLinks;
}

/** One domain on the Host: a handler for each of its methods that main does not answer, and what it closes before the daemon stops. */
export interface HostDomain<M extends MethodTable<M>> {
  readonly handlers: MethodHandlers<Omit<M, MainMethod>>;
  /** Runs after every domain call in flight has settled; no new call reaches the domain once shutdown began. */
  close?(): Promise<void>;
}

/** The composed domains: one handler per domain method, closed in reverse order of creation. */
export interface ComposedDomains {
  readonly handlers: MethodHandlers<Omit<HostMethods, 'status'>>;
  close(): Promise<void>;
}

/** Closes every domain, last created first; then throws the first failure, or all of them. */
async function closeAll(domains: readonly { close?(): Promise<void> }[]): Promise<void> {
  const failures: unknown[] = [];
  for (const domain of [...domains].reverse()) {
    try {
      await domain.close?.();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Bridge domains failed to close');
}

/**
 * Creates every domain in order. A domain that fails to start closes the ones
 * before it, then the failure propagates. A method two domains answer, or a
 * Host handler for a method main answers, refuses the composition.
 */
export async function composeDomains(host: Omit<HostContext, 'profiles' | 'tasks' | 'store'>): Promise<ComposedDomains> {
  const store = HostStore.open(path.join(host.hostStorageRoot, 'host', 'store.sqlite'));
  const context: HostContext = { ...host, store, profiles: new ProviderProfiles(keysDbPath(host.hostStorageRoot)), tasks: new TaskLinks() };
  const opened: { close?(): Promise<void> }[] = [{ close: async () => store.close() }];
  const open = async <M extends MethodTable<M>>(create: (context: HostContext) => Promise<HostDomain<M>>) => {
    const domain = await create(context);
    opened.push(domain);
    return domain.handlers;
  };
  try {
    const handlers: ComposedDomains['handlers'] = joinHandlers(
      await open(createK8Domain),
      await open(createActivityDomain),
      await open(createSettingsDomain),
      await open(createKeysDomain),
      await open(createEffectsDomain),
      await open(createWatchDomain),
      await open(createConnectDomain),
      await open(createUsageDomain),
      await open(createPermissionsDomain),
      await open(createAgentsDomain),
    );
    const misplaced = MAIN_METHODS.find(name => Object.hasOwn(handlers, name));
    if (misplaced) throw new Error(`Bridge method ${misplaced} is answered by main, not the Host`);
    return { handlers, close: () => closeAll(opened) };
  } catch (error) {
    await closeAll(opened);
    throw error;
  }
}
