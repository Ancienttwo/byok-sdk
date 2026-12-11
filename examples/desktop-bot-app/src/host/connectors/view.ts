/**
 * A Bot's connector switches (ADR-059 D14, ADR-0075). A connection is device-wide and made once in Settings › Connectors;
 * the Bot sheet (Edit Bot › Tools) only turns each connector on or off for that Bot. The Host store keeps the switches.
 */
import type { GoogleView } from '../../bridge/domains/google.ts';
import type { NotionView } from '../../bridge/domains/notion.ts';
import type { BotConnectorView, BotConnectorsView } from '../../bridge/domains/bot.ts';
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

function driveConnection(google: GoogleView): BotConnectorView['connection'] {
  if (google.state === 'expired') return 'interrupted';
  return google.state === 'connected' && google.services.drive ? 'connected' : 'none';
}

function notionConnection(notion: NotionView): BotConnectorView['connection'] {
  return notion.state === 'expired' ? 'interrupted' : notion.state === 'signing_in' ? 'none' : notion.state;
}

export function connectorsView(
  store: HostStore, watches: WatchService | undefined, google: GoogleView | undefined, notion: NotionView, botId: string, liveWatches: number,
): BotConnectorsView {
  const enabled = store.botConnectors(botId);
  const connectors: BotConnectorView[] = [];
  if (watches) connectors.push({ id: 'cloudflare', connection: watches.view().connection.state, enabled: enabled.includes('cloudflare'), watches: liveWatches });
  if (google) connectors.push({ id: 'google_drive', connection: driveConnection(google), enabled: enabled.includes('google_drive'), watches: 0 });
  connectors.push({ id: 'notion', connection: notionConnection(notion), enabled: enabled.includes('notion'), watches: 0 });
  return { connectors };
}

const CONNECTOR_NAMES: Record<BotConnector, string> = { cloudflare: 'Cloudflare', google_drive: 'Google Drive', notion: 'Notion' };

/** Refuses to turn a connector on while the device has no connection for it; off is always allowed. */
export function checkConnectorSwitch(
  watches: WatchService | undefined, google: GoogleView | undefined, notion: NotionView, connector: BotConnector, enabled: boolean,
): void {
  if (!enabled) return;
  const state = connector === 'cloudflare' ? watches?.view().connection.state
    : connector === 'notion' ? notionConnection(notion) : google && driveConnection(google);
  if (state !== 'connected' && state !== 'upgrade_needed') {
    throw new BridgeError('invalid_params', `connector_not_connected: connect ${CONNECTOR_NAMES[connector]} in Settings › Connectors first`);
  }
}
