import type { MethodHandlers } from '../../bridge/domain.ts';
import { BRIDGE_VERSION, bridgeCallFailure, type BridgeErrorCode, type BridgeMethods, type HostMethods, type HostState, type RendererMethod } from '../../bridge/protocol.ts';
import type { DraftUpdate } from '../conversation/view.ts';

export const REMOTE_BRIDGE_METHODS = Object.freeze([
  'status', 'board.view',
  'bot.save', 'bot.archive', 'bot.memory', 'bot.library', 'bot.autonomy', 'bot.setAutonomy', 'bot.connectors',
  'thread.send', 'thread.clear', 'thread.open', 'thread.rename', 'thread.close', 'thread.reopen',
  'thread.markViewed', 'thread.forward', 'thread.cancel', 'thread.decideCard', 'thread.cancelCard',
  'thread.act', 'thread.report', 'thread.retryReportBlock',
  'routine.list', 'routine.setLifecycle',
  'group.list', 'group.view', 'group.save', 'group.archive', 'group.topic', 'group.post', 'group.pinTopic', 'group.archiveTopic',
  'activity.cards', 'activity.card', 'activity.approve', 'activity.reject',
  'watch.view', 'watch.setState', 'usage.view',
] as const satisfies readonly (keyof HostMethods & RendererMethod)[]);
export type RemoteBridgeMethod = (typeof REMOTE_BRIDGE_METHODS)[number];

type DeniedMethod = Exclude<keyof BridgeMethods, RemoteBridgeMethod>;
const LOCAL_SETUP_HINTS = {
  hello: 'desktop', shutdown: 'desktop',
  'keys.submit': 'settings.accounts', 'keys.list': 'settings.accounts', 'keys.sources': 'settings.accounts', 'keys.magpie': 'settings.accounts', 'keys.profilesChanged': 'settings.accounts',
  'agents.view': 'settings.accounts', 'agents.signInStart': 'settings.accounts', 'agents.signInCancel': 'settings.accounts',
  'agents.signInSubmitCode': 'settings.accounts', 'agents.rename': 'settings.accounts', 'agents.setPaused': 'settings.accounts',
  'agents.remove': 'settings.accounts',
  'bot.resources': 'bot.resources', 'bot.linkFolder': 'bot.resources', 'bot.addFile': 'bot.resources',
  'bot.removeResource': 'bot.resources', 'bot.setFolderAccess': 'bot.resources', 'bot.memoryFile': 'bot.memory', 'bot.pageFile': 'desktop',
  'bot.setConnector': 'settings.connectors',
  'feishu.view': 'settings.connectors', 'feishu.connect': 'settings.connectors', 'feishu.cancel': 'settings.connectors',
  'feishu.disconnect': 'settings.connectors', 'feishu.save': 'settings.connectors', 'feishu.saved': 'settings.connectors', 'feishu.sendToSelf': 'settings.connectors',
  'dingtalk.view': 'settings.connectors', 'dingtalk.connect': 'settings.connectors', 'dingtalk.cancel': 'settings.connectors',
  'dingtalk.disconnect': 'settings.connectors', 'dingtalk.save': 'settings.connectors', 'dingtalk.saved': 'settings.connectors', 'dingtalk.sendToSelf': 'settings.connectors',
  'notion.view': 'settings.connectors', 'notion.connect': 'settings.connectors', 'notion.cancel': 'settings.connectors',
  'notion.disconnect': 'settings.connectors', 'notion.save': 'settings.connectors', 'notion.saved': 'settings.connectors',
  'connect.view': 'settings.connectors', 'connect.accountStart': 'settings.connectors', 'connect.accountCancel': 'settings.connectors',
  'connect.accountRefresh': 'settings.connectors', 'connect.accountUnpair': 'settings.connectors',
  'connect.mcpSetEnabled': 'settings.connectors', 'connect.mcpCreateKey': 'settings.connectors', 'connect.mcpRevokeKey': 'settings.connectors',
  'connect.mcpTest': 'settings.connectors', 'connect.mcpCallLog': 'settings.connectors',
  'effects.settings': 'settings.effects', 'effects.setEnabled': 'settings.effects', 'effects.retryInstall': 'settings.effects',
  'effects.closeSession': 'settings.effects', 'effects.shot': 'settings.effects',
  'permissions.view': 'settings.permissions', 'permissions.setToolDecision': 'settings.permissions',
  'settings.device': 'settings.device', 'settings.get': 'settings', 'settings.setDreaming': 'settings',
  'settings.exportDiagnostics': 'settings.device', 'settings.loginItem': 'settings', 'settings.setLoginItem': 'settings',
  'settings.toolsets': 'settings.tools', 'settings.saveToolset': 'settings.tools', 'settings.removeToolset': 'settings.tools',
  'settings.reloadToolsets': 'settings.tools', 'settings.skills': 'settings.tools', 'settings.addSkillFolder': 'settings.tools',
  'settings.locateSkill': 'settings.tools', 'settings.removeSkill': 'settings.tools', 'settings.reloadSkills': 'settings.tools',
  'settings.providers': 'settings.accounts', 'settings.setProviders': 'settings.accounts', 'settings.clearProviderExhaustion': 'settings.accounts',
  'shell.state': 'desktop', 'shell.restore': 'settings.recovery', 'shell.startFresh': 'settings.recovery',
  'shell.pickFile': 'desktop', 'shell.pickFolder': 'desktop', 'shell.openMemory': 'bot.memory', 'shell.saveFile': 'desktop',
  'shell.print': 'desktop', 'shell.openPage': 'desktop', 'shell.savePage': 'desktop', 'shell.computerAccess': 'settings.effects', 'shell.requestComputerAccess': 'settings.effects',
  'browser.view': 'desktop', 'browser.open': 'desktop', 'browser.navigate': 'desktop', 'browser.close': 'desktop',
  'browser.setControl': 'desktop', 'browser.importSources': 'desktop', 'browser.importSites': 'desktop', 'browser.import': 'desktop',
  'browser.dismissImport': 'desktop', 'browser.clearData': 'desktop',
  'shell.openVoiceSettings': 'desktop',
  'tools.scan': 'settings.tools', 'tools.import': 'settings.tools', 'tools.catalog': 'settings.tools', 'tools.add': 'settings.tools',
  'tools.install': 'settings.tools', 'tools.installCancel': 'settings.tools', 'tools.installed': 'settings.tools', 'tools.uninstall': 'settings.tools',
  'google.view': 'settings.connectors', 'google.connect': 'settings.connectors', 'google.cancel': 'settings.connectors',
  'google.disconnect': 'settings.connectors',
  'drive.view': 'settings.connectors', 'drive.save': 'settings.connectors', 'drive.saved': 'settings.connectors',
  'microsoft.view': 'settings.connectors', 'microsoft.connect': 'settings.connectors', 'microsoft.cancel': 'settings.connectors',
  'microsoft.disconnect': 'settings.connectors',
  'onedrive.view': 'settings.connectors', 'onedrive.save': 'settings.connectors', 'onedrive.saved': 'settings.connectors',
  'drive.pending': 'settings.connectors',
  'usage.refresh': 'settings.usage',
  'watch.refresh': 'settings.connectors', 'watch.login': 'settings.connectors', 'watch.cancelLogin': 'settings.connectors',
  'watch.logout': 'settings.connectors', 'watch.connect': 'settings.connectors', 'watch.putSecret': 'settings.connectors',
  'watch.deleteSecret': 'settings.connectors', 'watch.rotateInboxKey': 'settings.connectors', 'watch.upgradeTemplate': 'settings.connectors',
  'watch.restoreWatches': 'settings.connectors', 'watch.disconnect': 'settings.connectors',
} as const satisfies Record<DeniedMethod, string>;
export type RemoteSetupHint = (typeof LOCAL_SETUP_HINTS)[DeniedMethod];
const remoteMethods: ReadonlySet<string> = new Set(REMOTE_BRIDGE_METHODS);
const isRemoteMethod = (method: string): method is RemoteBridgeMethod => remoteMethods.has(method);

export type RemoteCallResult<M extends RemoteBridgeMethod = RemoteBridgeMethod> =
  | { readonly ok: true; readonly result: BridgeMethods[M]['result'] }
  | { readonly ok: false; readonly code: 'remote_method_forbidden'; readonly message: string; readonly setupHint: RemoteSetupHint }
  | { readonly ok: false; readonly code: BridgeErrorCode; readonly message: string };

export type RemoteBridgeEvent =
  | { readonly kind: 'state'; readonly state: HostState }
  | { readonly kind: 'changed'; readonly seq: number }
  | ({ readonly kind: 'draft' } & DraftUpdate);

export interface RemoteBridgeHost {
  readonly bridgeVersion: number;
  readonly allowedMethods: readonly RemoteBridgeMethod[];
  /** One call from an authenticated owner client, with the owner's rights. `method` is the name read off the product's wire. */
  call<M extends RemoteBridgeMethod>(method: M, params: BridgeMethods[M]['params']): Promise<RemoteCallResult<M>>;
  call(method: string, params: unknown): Promise<RemoteCallResult>;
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

  // A subscriber is the product's transport: its failure drops that subscriber and never reaches the Host operation that emitted.
  const emit = (event: RemoteBridgeEvent) => {
    for (const listener of [...listeners]) {
      try { listener(event); } catch (error) {
        listeners.delete(listener);
        console.error('Remote bridge subscriber failed', error);
      }
    }
  };
  const call = async (method: string, params: unknown): Promise<RemoteCallResult> => {
    if (!isRemoteMethod(method)) {
      if (!Object.hasOwn(LOCAL_SETUP_HINTS, method)) return { ok: false, code: 'unknown_method', message: `Unknown method ${method}` };
      return { ok: false, code: 'remote_method_forbidden', message: 'Use the desktop app for this action.',
        setupHint: LOCAL_SETUP_HINTS[method as DeniedMethod] };
    }
    const run = (async (): Promise<RemoteCallResult> => {
      try {
        signal.throwIfAborted();
        return { ok: true, result: await handlers[method](params) };
      } catch (error) {
        const failure = bridgeCallFailure(error);
        return { ok: false, code: failure.code, message: failure.message };
      }
    })();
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
        listener({ kind: 'state', state: status() });
      }
      return () => { listeners.delete(listener); };
    },
  };
  return { host, emit, changed: () => emit({ kind: 'changed', seq: ++seq }), drain: () => Promise.allSettled(inflight) };
}
