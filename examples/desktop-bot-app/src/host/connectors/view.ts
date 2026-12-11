/**
 * A Bot's connector switches (ADR-059 D14, ADR-0075). A connection is device-wide and made once in Settings › Connectors;
 * the Bot sheet (Edit Bot › Tools) only turns each connector on or off for that Bot. The Host store keeps the switches.
 */
import { MICROSOFT_SERVICE_SCOPES, type MicrosoftService, type MicrosoftView } from '../../bridge/domains/microsoft.ts';
import type { GoogleView } from '../../bridge/domains/google.ts';
import type { NotionView } from '../../bridge/domains/notion.ts';
import type { BotConnectorView, BotConnectorsView } from '../../bridge/domains/bot.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostStore } from '../store/store.ts';
import { BOT_CONNECTORS, type BotConnector } from '../store/types.ts';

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

/** The Bot switch's connection for Google Drive: connected only with the Drive grant. */
export function driveConnection(google: GoogleView): BotConnectorView['connection'] {
  if (google.state === 'expired') return 'interrupted';
  return google.state === 'connected' && google.services.drive ? 'connected' : 'none';
}

/** The Microsoft 365 services that are Bot connectors, one switch each. */
export const MICROSOFT_CONNECTORS = Object.keys(MICROSOFT_SERVICE_SCOPES) as MicrosoftService[];

/** The Bot switch's connection for one Microsoft 365 service: connected only with that service's grant. */
export function microsoftConnection(view: MicrosoftView, service: MicrosoftService): BotConnectorView['connection'] {
  if (!view.services[service]) return 'none';
  if (view.state === 'expired') return 'interrupted';
  return view.state === 'connected' ? 'connected' : 'none';
}

/** The Bot switch's connection for Notion: a sign-in still in progress is not a connection yet. */
export function notionConnection(notion: NotionView): BotConnectorView['connection'] {
  return notion.state === 'expired' ? 'interrupted' : notion.state === 'signing_in' ? 'none' : notion.state;
}

/** Projects the device-wide connection states and the Bot's persisted switches. */
export function connectorsView(
  store: HostStore,
  botId: string,
  connections: readonly Pick<BotConnectorView, 'id' | 'connection' | 'watches'>[],
): BotConnectorsView {
  const enabled = store.botConnectors(botId);
  return { connectors: connections.map(connection => ({ ...connection, enabled: enabled.includes(connection.id) })) };
}

const CONNECTOR_NAMES: Record<BotConnector, string> = {
  cloudflare: 'Cloudflare', google_drive: 'Google Drive', onedrive: 'OneDrive', outlook: 'Outlook', notion: 'Notion',
  feishu: 'Feishu', dingtalk: 'DingTalk',
};

/** Refuses to turn a connector on while the device has no connection for it; off is always allowed. */
export function checkConnectorSwitch(connector: BotConnector, state: BotConnectorView['connection'] | undefined, enabled: boolean): void {
  if (enabled && state !== 'connected' && state !== 'upgrade_needed') {
    throw new BridgeError('invalid_params', `connector_not_connected: connect ${CONNECTOR_NAMES[connector]} in Settings › Connectors first`);
  }
}
