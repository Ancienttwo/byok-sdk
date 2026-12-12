import { describe, expect, it } from 'vitest';
import type { GoogleView } from '../../bridge/domains/google.ts';
import { HostStore } from '../store/store.ts';
import type { WatchConnectionView } from '../watch/types.ts';
import { checkConnectorSwitch, connectorsParams, connectorsView, driveConnection, notionConnection, setConnectorParams } from './view.ts';

function store() {
  const s = HostStore.open(':memory:');
  s.saveBot({ id: 'a', name: 'A', role: 'Reads', persona: 'Short.', model: 'pi' }, () => {});
  s.saveBot({ id: 'b', name: 'B', role: 'Codes', persona: 'Short.', model: 'pi' }, () => {});
  return s;
}
const cloudflare = (connection: WatchConnectionView['state'], watches = 0) => ({ id: 'cloudflare', connection, watches } as const);

describe('Bot connector switches (ADR-059 D14)', () => {
  it('keeps one switch per Bot and lists only unarchived Bots that are on', () => {
    const s = store();
    expect(s.botConnectors('a')).toEqual([]);
    expect(s.setBotConnector('a', 'cloudflare', true)).toEqual(['cloudflare']);
    expect(s.setBotConnector('a', 'cloudflare', true)).toEqual(['cloudflare']);
    s.setBotConnector('b', 'cloudflare', true);
    expect(s.connectorBots('cloudflare')).toEqual(['a', 'b']);
    expect(s.setBotConnector('a', 'cloudflare', false)).toEqual([]);
    expect(s.connectorBots('cloudflare')).toEqual(['b']);
    s.archiveBot('b');
    expect(s.connectorBots('cloudflare')).toEqual([]);
    expect(() => s.setBotConnector('b', 'cloudflare', true)).toThrow('Bot b is archived');
    expect(s.botConnectors('not-created-yet')).toEqual([]);
    expect(() => s.botConnectors('b')).toThrow('Bot b is archived');
    expect(() => s.setBotConnector('nobody', 'cloudflare', true)).toThrow('Unknown Bot nobody');
    s.close();
  });

  it('includes Notion even without a watch template and projects the Bot switch and expired grant', () => {
    const s = store();
    s.setBotConnector('a', 'cloudflare', true);
    expect(connectorsView(s, 'a', [cloudflare('connected', 2)])).toEqual({ connectors: [{ id: 'cloudflare', connection: 'connected', enabled: true, watches: 2 }] });
    expect(connectorsView(s, 'b', [cloudflare('none')])).toEqual({ connectors: [{ id: 'cloudflare', connection: 'none', enabled: false, watches: 0 }] });
    expect(connectorsView(s, 'a', [])).toEqual({ connectors: [] });
    s.close();
  });

  it('turns a switch on only while the device is connected; off is always allowed', () => {
    expect(() => checkConnectorSwitch('cloudflare', 'none', true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch('cloudflare', 'interrupted', true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch('cloudflare', undefined, true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch('cloudflare', 'connected', true)).not.toThrow();
    expect(() => checkConnectorSwitch('cloudflare', 'upgrade_needed', true)).not.toThrow();
    expect(() => checkConnectorSwitch('cloudflare', 'none', false)).not.toThrow();
    expect(() => checkConnectorSwitch('notion', notionConnection({ state: 'none' }), true)).toThrow(/connect Notion/);
    expect(() => checkConnectorSwitch('notion', notionConnection({ state: 'expired' }), true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch('notion', notionConnection({ state: 'connected' }), true)).not.toThrow();
  });

  it('admits the Drive switch only for a Google connection with the Drive grant', () => {
    const s = store();
    const none = { state: 'none' } as const;
    const google: GoogleView = { state: 'connected', services: { drive: false }, email: 'me@example.com', login: null };
    expect(() => checkConnectorSwitch('google_drive', driveConnection(google), true)).toThrow(/connect Google Drive/);
    const granted = { ...google, services: { drive: true } };
    expect(() => checkConnectorSwitch('google_drive', driveConnection(granted), true)).not.toThrow();
    s.setBotConnector('a', 'google_drive', true);
    expect(connectorsView(s, 'a', [{ id: 'google_drive', connection: driveConnection({ ...granted, state: 'expired' }), watches: 0 }])).toEqual({
      connectors: [{ id: 'google_drive', connection: 'interrupted', enabled: true, watches: 0 }],
    });
    s.close();
  });

  it('stores CLI switches and account-scoped artifact mappings', () => {
    const s = store();
    s.setBotConnector('a', 'feishu', true);
    s.setBotConnector('a', 'dingtalk', true);
    expect(connectorsView(s, 'a', [
      { id: 'feishu', connection: 'expired', watches: 0 },
      { id: 'dingtalk', connection: 'needs_admin', watches: 0 },
    ])).toEqual({ connectors: [
      { id: 'feishu', connection: 'expired', enabled: true, watches: 0 },
      { id: 'dingtalk', connection: 'needs_admin', enabled: true, watches: 0 },
    ] });
    const artifact = { artifactId: 'r1', format: 'markdown' } as const;
    const remote = { id: 'document', url: 'https://example.com/doc' };
    s.putCliArtifactSave('feishu', 'account-1', artifact, remote);
    expect(s.cliArtifactSave('feishu', 'account-1', artifact)).toEqual(remote);
    expect(s.cliArtifactSave('feishu', 'account-2', artifact)).toBeUndefined();
    expect(s.cliArtifactSave('dingtalk', 'account-1', artifact)).toBeUndefined();
    s.close();
  });

  it('checks the params exactly', () => {
    expect(connectorsParams({ botId: 'a' })).toEqual({ botId: 'a' });
    expect(() => connectorsParams({ botId: '' })).toThrow('bot.connectors needs { botId }');
    expect(setConnectorParams({ botId: 'a', connector: 'cloudflare', enabled: false })).toEqual({ botId: 'a', connector: 'cloudflare', enabled: false });
    expect(() => setConnectorParams({ botId: 'a', connector: 'github', enabled: true })).toThrow(/bot.setConnector needs/);
    expect(() => setConnectorParams({ botId: 'a', connector: 'cloudflare', enabled: 'yes' })).toThrow(/bot.setConnector needs/);
  });
});
