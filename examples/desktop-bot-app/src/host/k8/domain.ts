/** The Host side of the k8 bridge domain (`src/bridge/domains/k8.ts`). Owned by A2b #1806; handlers by A3 #1807. */
import path from 'node:path';
import brand from '../../../brand.config.ts';
import type { K8Methods } from '../../bridge/domains/k8.ts';
import { agentHomesDir } from '../../recovery/stores.ts';
import { executionCatalog } from '../conversation/catalog.ts';
import { ConversationService } from '../conversation/service.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { composeReport, ReportService } from '../reports/service.ts';
import { dreamingOption, settingsFile, settingsStore } from '../settings/store.ts';
import { HostStore } from '../store/store.ts';
import { WidgetService } from '../widgets/service.ts';
import { Conversation } from './conversation.ts';

/**
 * Opens the Host store and the K8 conversation on this device's catalog, then binds the server's consumers to it. The
 * catalog takes the Host's composed runtime adapters and the keys profiles read at Host start, and is rebuilt on every
 * custody receipt (`ProviderProfiles`).
 * Closing first drains the widget calls, then ends the external-operation sessions, then closes the conversation (and its K8 ledger) before the store; the daemon stops after every domain closed.
 */
export async function createK8Domain(context: HostContext): Promise<HostDomain<K8Methods>> {
  const { deviceId } = context.daemon.status();
  if (deviceId === undefined) throw new Error('The daemon has no device id after start');
  const hostDir = path.join(context.hostStorageRoot, 'host');
  const store = HostStore.open(path.join(hostDir, 'store.sqlite'));
  const catalogOf = (profiles: Parameters<typeof executionCatalog>[3]) =>
    executionCatalog(brand, deviceId, context.adapters, profiles, context.mcpToolsets.reservedIds);
  let catalog: ReturnType<typeof executionCatalog>;
  let conversation: Conversation;
  const effects = context.effects;
  try {
    const connector = await effects.bind({
      store,
      offerChanged: () => conversation.offerChanged(),
    }, store.bots().filter(bot => bot.archived).map(bot => bot.id));
    catalog = catalogOf(await context.profiles.load());
    // The dreaming setting applies from this start on; a damaged settings file stops the Host here.
    const settings = await settingsStore(settingsFile(context.hostStorageRoot)).read();
    conversation = await Conversation.open({
      server: context.server, productId: context.daemonConfig.productId, ledgerFile: path.join(hostDir, 'k8.sqlite'), store,
      execution: catalog.execution, models: catalog.models, dreaming: dreamingOption(settings.dreaming),
      readOnlyToolsets: context.mcpToolsets.admittedToolsets(), effects: { offer: effects.offer, connector },
    });
  } catch (error) {
    await effects.close();
    store.close();
    throw error;
  }
  const toolsets = context.mcpToolsets;
  const skills = context.skills;
  toolsets.bindPolicy({
    bots: () => store.bots(),
    active: () => conversation.activeToolsetUses(),
    setReadOnlyToolsets: ids => conversation.bot.setReadOnlyToolsets(ids),
  });
  skills.bindPolicy({
    bots: () => store.bots(),
    active: () => conversation.activeSkillUses(),
  });
  const service = new ConversationService({
    conversation, store, server: context.server, brand, models: () => catalog.choices, changed: context.changed,
    agentHomes: agentHomesDir(context), checkToolsets: (ids, revision) => toolsets.checkBotToolsets(ids, revision),
    pendingApprovals: () => context.tasks.approvals(), archived: botId => effects.botArchived(botId),
  });
  context.tasks.bindOwners(() => conversation.taskOwners());
  const unsubscribe = context.profiles.subscribe(async profiles => {
    const next = catalogOf(profiles);
    await conversation.setModels(next.models);
    catalog = next;
    service.changed();
  });
  context.consumers.bind({
    consume: async (wake, signal) => {
      await conversation.consume(wake, signal);
      service.changed();
    },
    consumeMessage: async input => {
      const result = await conversation.consumeMessage(input);
      service.changed();
      return result;
    },
  });
  const reportExtensions = context.reportExtensions(store);
  const reports = new ReportService({ store, extensions: reportExtensions, changed: () => service.changed() });
  const widgets = new WidgetService({
    server: context.server, serverUrl: context.daemonConfig.serverUrl, conversation, store, changed: () => service.changed(),
    composeReport: (args, caller) => composeReport(args, caller, reportExtensions),
    daemon: context.daemon, shutdownSignal: context.shutdownSignal,
  });
  context.widgets?.bind({ render: widgets.handle, compose: widgets.compose });
  return {
    handlers: {
      'k8.view': params => service.view(params),
      // Roster mutations take the toolset lock before the skills lock.
      'k8.saveBot': params => toolsets.exclusive(() => skills.exclusive(check => service.saveBot(params, check))),
      'k8.archiveBot': params => toolsets.exclusive(() => skills.exclusive(() => service.archiveBot(params))),
      'k8.send': params => service.send(params),
      'k8.clear': params => service.clear(params),
      'k8.cancel': params => service.cancel(params),
      'k8.cancelCard': params => service.cancelCard(params),
      'k8.act': params => service.act(params),
      'k8.memory': params => service.memory(params),
      'k8.report': params => reports.read(params),
      'k8.retryReportBlock': params => reports.retryBlock(params),
    },
    close: async () => {
      unsubscribe();
      service.close();
      await widgets.close();
      try {
        // Every runner ends before K8 closes; a card cut by it ends unknown at the next start (ADR-058 D4).
        await effects.close();
        await conversation.close();
      } finally {
        store.close();
      }
    },
  };
}
