/**
 * A Bot's connector switches (ADR-059 D14). A connection is device-wide and made once in Settings › Connectors; the Bot
 * sheet (Edit Bot › Tools) only turns each connector on or off for that Bot. The Host store keeps the switches, K8 reads
 * them with the watch facts, so a Bot that is off gets no guidance, no `watch_*` branch and no `cloudflare_put_secret` from its next Turn.
 */
import type { BotConnectorsView } from '../../bridge/domains/bot.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostStore } from '../store/store.ts';
import { BOT_CONNECTORS, type BotConnector } from '../store/types.ts';
import type { WatchService } from '../watch/service.ts';

const record = (params: unknown): Record<string, unknown> =>
  typeof params === 'object' && params !== null && !Array.isArray(params) ? params as Record<string, unknown> : {};

/** The params of `bot.connectors`. */
export function connectorsParams(params: unknown): { botId: string } {
  const value = record(params);
  if (typeof value.botId !== 'string' || value.botId === '' || Object.keys(value).length !== 1) {
    throw new BridgeError('invalid_params', 'bot.connectors needs { botId }');
  }
  return { botId: value.botId };
}

/** The params of `bot.setConnector`. */
export function setConnectorParams(params: unknown): { botId: string; connector: BotConnector; enabled: boolean } {
  const value = record(params);
  if (typeof value.botId !== 'string' || value.botId === '' || !(BOT_CONNECTORS as readonly unknown[]).includes(value.connector)
    || typeof value.enabled !== 'boolean' || Object.keys(value).length !== 3) {
    throw new BridgeError('invalid_params', `bot.setConnector needs { botId, connector: ${BOT_CONNECTORS.join(' | ')}, enabled: boolean }`);
  }
  return { botId: value.botId, connector: value.connector as BotConnector, enabled: value.enabled };
}

/** One Bot's connectors: Cloudflare when this build ships a watch template, with the connection and the Bot's live watches. */
export function connectorsView(store: HostStore, watches: WatchService | undefined, botId: string, liveWatches: number): BotConnectorsView {
  const enabled = store.botConnectors(botId);
  if (!watches) return { connectors: [] };
  return { connectors: [{ id: 'cloudflare', connection: watches.view().connection.state, enabled: enabled.includes('cloudflare'), watches: liveWatches }] };
}

/** Refuses to turn a connector on while the device has no connection for it; off is always allowed. */
export function checkConnectorSwitch(watches: WatchService | undefined, enabled: boolean): void {
  if (!enabled) return;
  const state = watches?.view().connection.state;
  if (state !== 'connected' && state !== 'upgrade_needed') {
    throw new BridgeError('invalid_params', 'connector_not_connected: connect Cloudflare in Settings › Connectors first');
  }
}
