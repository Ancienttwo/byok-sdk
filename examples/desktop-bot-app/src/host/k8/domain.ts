/**
 * The Host side of the board, bot and thread bridge domains (`src/bridge/domains/{board,bot,thread}.ts`, #2711): one K8
 * conversation answers all three. Owned by A2b #1806; handlers by A3 #1807.
 */
import path from 'node:path';
import brand from '../../../brand.config.ts';
import type { BoardMethods } from '../../bridge/domains/board.ts';
import type { BotMethods } from '../../bridge/domains/bot.ts';
import type { ThreadMethods } from '../../bridge/domains/thread.ts';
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
export async function createK8Domain(context: HostContext): Promise<HostDomain<BoardMethods & BotMethods & ThreadMethods>> {
  const { deviceId } = context.daemon.status();
  if (deviceId === undefined) throw new Error('The daemon has no device id after start');
  const hostDir = path.join(context.hostStorageRoot, 'host');
  const store = HostStore.open(path.join(hostDir, 'store.sqlite'));
  const catalogOf = (profiles: Parameters<typeof executionCatalog>[3]) =>
    executionCatalog(brand, deviceId, context.adapters, profiles, context.mcpToolsets.reservedIds);
  let catalog: ReturnType<typeof executionCatalog>;
  let conversation: Conversation;
  const effects = context.effects;
  const watches = context.watches;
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
      ...(watches ? { watches: {
        options: watches.k8Options(), connected: () => watches.connected(), confirmable: () => watches.confirmable(),
        connector: port => watches.connector(port),
      } } : {}),
    });
    // ADR-059 D6: the inbox reader starts once K8 can commit what it reads.
    await watches?.bind({
      recordWatchHits: (bindingId, hits) => conversation.bot.recordWatchHits(bindingId, hits),
      watchRows: () => conversation.bot.watchRows(),
      setWatchState: (watchId, state) => conversation.bot.setWatchState(watchId, state),
      watchCard: cardId => {
        const card = conversation.bot.snapshot().cards[cardId];
        return card?.watch && { watchId: card.watch.watchId, version: card.watch.version, config: card.watch.config as never, state: card.watch.state };
      },
      hitTurns: threadId => Object.values(conversation.bot.snapshot().turns).filter(turn => turn.source === 'watch' && turn.threadId === threadId).length,
      offerChanged: () => conversation.offerChanged(),
    });
  } catch (error) {
    await watches?.close();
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
      'board.view': params => service.view(params),
      // Roster mutations take the toolset lock before the skills lock.
      'bot.save': params => toolsets.exclusive(() => skills.exclusive(check => service.saveBot(params, check))),
      'bot.archive': params => toolsets.exclusive(() => skills.exclusive(() => service.archiveBot(params))),
      'bot.memory': params => service.memory(params),
      'thread.send': params => service.send(params),
      'thread.clear': params => service.clear(params),
      'thread.open': params => service.openThread(params),
      'thread.close': params => service.closeThread(params),
      'thread.reopen': params => service.reopenThread(params),
      'thread.markViewed': params => service.markViewed(params),
      'thread.forward': params => service.forward(params),
      'thread.cancel': params => service.cancel(params),
      'thread.cancelCard': params => service.cancelCard(params),
      'thread.act': params => service.act(params),
      'thread.report': params => reports.read(params),
      'thread.retryReportBlock': params => reports.retryBlock(params),
    },
    close: async () => {
      unsubscribe();
      service.close();
      await widgets.close();
      try {
        // Every runner ends before K8 closes; a card cut by it ends unknown at the next start (ADR-058 D4). The inbox reader
        // stops first: an unacked page is read again at the next start and deduped (ADR-059 D6).
        await watches?.close();
        await effects.close();
        await conversation.close();
      } finally {
        store.close();
      }
    },
  };
}
