import type { MethodHandlers } from '../../bridge/domain.ts';
import { BRIDGE_VERSION, type BridgeErrorCode, type BridgeMethods, type HostMethods, type HostState, type RendererMethod } from '../../bridge/protocol.ts';
import { bridgeCallFailure } from '../../bridge/server.ts';
import type { DraftUpdate } from '../conversation/drafts.ts';

export const REMOTE_BRIDGE_METHODS = Object.freeze([
  'status', 'board.view',
  'bot.save', 'bot.archive', 'bot.memory', 'bot.library', 'bot.autonomy', 'bot.setAutonomy', 'bot.connectors',
  'thread.send', 'thread.clear', 'thread.open', 'thread.rename', 'thread.close', 'thread.reopen',
  'thread.markViewed', 'thread.forward', 'thread.cancel', 'thread.decideCard', 'thread.cancelCard',
  'thread.act', 'thread.report', 'thread.retryReportBlock',
  'routine.list', 'routine.setLifecycle',
  'room.list', 'room.view', 'room.save', 'room.archive', 'room.send',
  'activity.cards', 'activity.card', 'activity.approve', 'activity.reject',
  'watch.view', 'watch.setState', 'usage.view',
] as const satisfies readonly (keyof HostMethods & RendererMethod)[]);
export type RemoteBridgeMethod = (typeof REMOTE_BRIDGE_METHODS)[number];

type DeniedMethod = Exclude<keyof BridgeMethods, RemoteBridgeMethod>;
const LOCAL_SETUP_HINTS = {
  hello: 'desktop', shutdown: 'desktop',
  'keys.submit': 'settings.accounts', 'keys.list': 'settings.accounts', 'keys.profilesChanged': 'settings.accounts',
  'agents.view': 'settings.accounts', 'agents.signInStart': 'settings.accounts', 'agents.signInCancel': 'settings.accounts',
  'agents.signInSubmitCode': 'settings.accounts', 'agents.rename': 'settings.accounts', 'agents.setPaused': 'settings.accounts',
  'agents.remove': 'settings.accounts',
  'bot.resources': 'bot.resources', 'bot.linkFolder': 'bot.resources', 'bot.addFile': 'bot.resources',
  'bot.removeResource': 'bot.resources', 'bot.setFolderAccess': 'bot.resources', 'bot.memoryFile': 'bot.memory',
  'bot.setConnector': 'settings.connectors',
  'connect.view': 'settings.connectors', 'connect.accountStart': 'settings.connectors', 'connect.accountCancel': 'settings.connectors',
  'connect.accountRefresh': 'settings.connectors', 'connect.accountUnpair': 'settings.connectors',
  'connect.mcpSetEnabled': 'settings.connectors', 'connect.mcpCreateKey': 'settings.connectors', 'connect.mcpRevokeKey': 'settings.connectors',
  'connect.mcpTest': 'settings.connectors', 'connect.mcpCallLog': 'settings.connectors',
  'effects.settings': 'settings.effects', 'effects.setEnabled': 'settings.effects', 'effects.retryInstall': 'settings.effects',
  'effects.closeSession': 'settings.effects', 'effects.shot': 'settings.effects',
  'permissions.view': 'settings.permissions', 'permissions.updateOrigin': 'settings.permissions',
  'permissions.resetOrigin': 'settings.permissions', 'permissions.setToolDecision': 'settings.permissions',
  'settings.device': 'settings.device', 'settings.get': 'settings', 'settings.setDreaming': 'settings',
  'settings.exportDiagnostics': 'settings.device', 'settings.loginItem': 'settings', 'settings.setLoginItem': 'settings',
  'settings.toolsets': 'settings.tools', 'settings.saveToolset': 'settings.tools', 'settings.removeToolset': 'settings.tools',
  'settings.reloadToolsets': 'settings.tools', 'settings.skills': 'settings.tools', 'settings.addSkillFolder': 'settings.tools',
  'settings.locateSkill': 'settings.tools', 'settings.removeSkill': 'settings.tools', 'settings.reloadSkills': 'settings.tools',
  'settings.providers': 'settings.accounts', 'settings.setProviders': 'settings.accounts', 'settings.clearProviderExhaustion': 'settings.accounts',
  'shell.state': 'desktop', 'shell.restore': 'settings.recovery', 'shell.startFresh': 'settings.recovery',
  'shell.pickFile': 'desktop', 'shell.pickFolder': 'desktop', 'shell.openMemory': 'bot.memory', 'shell.saveFile': 'desktop',
  'shell.print': 'desktop', 'shell.computerAccess': 'settings.effects', 'shell.requestComputerAccess': 'settings.effects',
  'tools.scan': 'settings.tools', 'tools.import': 'settings.tools', 'tools.catalog': 'settings.tools', 'tools.add': 'settings.tools',
  'usage.refresh': 'settings.usage',
  'watch.refresh': 'settings.connectors', 'watch.login': 'settings.connectors', 'watch.cancelLogin': 'settings.connectors',
  'watch.logout': 'settings.connectors', 'watch.connect': 'settings.connectors', 'watch.putSecret': 'settings.connectors',
  'watch.deleteSecret': 'settings.connectors', 'watch.rotateInboxKey': 'settings.connectors', 'watch.upgradeTemplate': 'settings.connectors',
  'watch.restoreWatches': 'settings.connectors', 'watch.disconnect': 'settings.connectors',
} as const satisfies Record<DeniedMethod, string>;
export type RemoteSetupHint = (typeof LOCAL_SETUP_HINTS)[DeniedMethod];
const remoteMethods: ReadonlySet<string> = new Set(REMOTE_BRIDGE_METHODS);
const isRemoteMethod = (method: string): method is RemoteBridgeMethod => remoteMethods.has(method);

/** Supplied by the product adapter after authenticating an owner client. */
export interface RemoteCallContext {
  /** An opaque, non-secret client identifier resolved by the adapter. */
  readonly clientId: string;
  readonly signal?: AbortSignal;
}

type WithoutLogin<T> = T extends { readonly login: unknown } ? Omit<T, 'login'> : T;
type RemoteMethodResult<M extends RemoteBridgeMethod> = M extends 'watch.view' | 'watch.setState'
  ? WithoutLogin<BridgeMethods[M]['result']> : BridgeMethods[M]['result'];

export type RemoteCallResult<M extends RemoteBridgeMethod = RemoteBridgeMethod> = { readonly source: 'remote' } & (
  | { readonly ok: true; readonly result: RemoteMethodResult<M> }
  | { readonly ok: false; readonly code: 'remote_method_forbidden'; readonly message: string; readonly setupHint: RemoteSetupHint }
  | { readonly ok: false; readonly code: BridgeErrorCode; readonly message: string }
);

export type RemoteBridgeEvent =
  | { readonly kind: 'state'; readonly state: HostState }
  | { readonly kind: 'changed'; readonly seq: number }
  | ({ readonly kind: 'draft' } & DraftUpdate);

export interface RemoteBridgeHost {
  readonly bridgeVersion: number;
  readonly allowedMethods: readonly RemoteBridgeMethod[];
  call<M extends RemoteBridgeMethod>(method: M, params: BridgeMethods[M]['params'], context: RemoteCallContext): Promise<RemoteCallResult<M>>;
  call(method: string, params: unknown, context: RemoteCallContext): Promise<RemoteCallResult>;
  /** Sends the current state immediately, then live events until unsubscribed or the Host closes. */
  subscribe(listener: (event: RemoteBridgeEvent) => void): () => void;
}

export function createRemoteBridge(
  handlers: MethodHandlers<HostMethods>, status: () => HostState, signal: AbortSignal,
) {
  const listeners = new Set<(event: RemoteBridgeEvent) => void>();
  const inflight = new Set<Promise<RemoteCallResult>>();
  let seq = 0;
  signal.addEventListener('abort', () => listeners.clear(), { once: true });

  const notify = (listener: (event: RemoteBridgeEvent) => void, event: RemoteBridgeEvent) => {
    try { listener(event); }
    catch { console.error('Remote bridge event listener failed'); }
  };
  const emit = (event: RemoteBridgeEvent) => {
    for (const listener of [...listeners]) if (listeners.has(listener)) notify(listener, event);
  };
  const source = 'remote' as const;
  const call = async (method: string, params: unknown, context: RemoteCallContext): Promise<RemoteCallResult> => {
    if (!isRemoteMethod(method)) {
      const setupHint = Object.hasOwn(LOCAL_SETUP_HINTS, method) ? LOCAL_SETUP_HINTS[method as DeniedMethod] : 'settings';
      return { ok: false, source, code: 'remote_method_forbidden', message: 'Use the desktop app for this action.', setupHint };
    }
    const run = Promise.resolve().then(async (): Promise<RemoteCallResult> => {
      try {
        signal.throwIfAborted();
        context.signal?.throwIfAborted();
        console.error(JSON.stringify({ source, clientId: context.clientId, method }));
        // Both watch replies carry the local device-code flow in their shared view.
        if (method === 'watch.view' || method === 'watch.setState') {
          const view = await handlers[method](params);
          if (view === null) return { ok: true, source, result: null };
          const { login: _localLogin, ...result } = view;
          return { ok: true, source, result };
        }
        return { ok: true, source, result: await handlers[method](params) };
      } catch (error) {
        const failure = bridgeCallFailure(error);
        return { ok: false, source, code: failure.code, message: failure.message };
      }
    });
    inflight.add(run);
    try { return await run; }
    finally { inflight.delete(run); }
  };
  const host: RemoteBridgeHost = {
    bridgeVersion: BRIDGE_VERSION,
    allowedMethods: REMOTE_BRIDGE_METHODS,
    call: call as RemoteBridgeHost['call'],
    subscribe(listener) {
      if (!signal.aborted) {
        listeners.add(listener);
        notify(listener, { kind: 'state', state: status() });
      }
      return () => { listeners.delete(listener); };
    },
  };
  return { host, emit, changed: () => emit({ kind: 'changed', seq: ++seq }), drain: () => Promise.allSettled(inflight) };
}
