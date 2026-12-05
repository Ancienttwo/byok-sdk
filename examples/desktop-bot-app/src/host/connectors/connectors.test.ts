import { describe, expect, it } from 'vitest';
import { HostStore } from '../store/store.ts';
import type { WatchService } from '../watch/service.ts';
import type { WatchConnectionView } from '../watch/types.ts';
import { checkConnectorSwitch, connectorsParams, connectorsView, setConnectorParams } from './view.ts';

function store() {
  const s = HostStore.open(':memory:');
  s.saveBot({ id: 'a', name: 'A', role: 'Reads', persona: 'Short.', model: 'pi' }, () => {});
  s.saveBot({ id: 'b', name: 'B', role: 'Codes', persona: 'Short.', model: 'pi' }, () => {});
  return s;
}
const watches = (state: WatchConnectionView['state']) => ({ view: () => ({ connection: { state } }) }) as unknown as WatchService;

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

  it('shows Cloudflare with the device connection and the Bot switch; a build without watches shows none', () => {
    const s = store();
    s.setBotConnector('a', 'cloudflare', true);
    expect(connectorsView(s, watches('connected'), 'a', 2)).toEqual({ connectors: [{ id: 'cloudflare', connection: 'connected', enabled: true, watches: 2 }] });
    expect(connectorsView(s, watches('none'), 'b', 0)).toEqual({ connectors: [{ id: 'cloudflare', connection: 'none', enabled: false, watches: 0 }] });
    expect(connectorsView(s, undefined, 'a', 0)).toEqual({ connectors: [] });
    s.close();
  });

  it('turns a switch on only while the device is connected; off is always allowed', () => {
    expect(() => checkConnectorSwitch(watches('none'), true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch(watches('interrupted'), true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch(undefined, true)).toThrow(/^connector_not_connected/);
    expect(() => checkConnectorSwitch(watches('connected'), true)).not.toThrow();
    expect(() => checkConnectorSwitch(watches('upgrade_needed'), true)).not.toThrow();
    expect(() => checkConnectorSwitch(watches('none'), false)).not.toThrow();
  });

  it('checks the params exactly', () => {
    expect(connectorsParams({ botId: 'a' })).toEqual({ botId: 'a' });
    expect(() => connectorsParams({ botId: '' })).toThrow('bot.connectors needs { botId }');
    expect(setConnectorParams({ botId: 'a', connector: 'cloudflare', enabled: false })).toEqual({ botId: 'a', connector: 'cloudflare', enabled: false });
    expect(() => setConnectorParams({ botId: 'a', connector: 'github', enabled: true })).toThrow(/bot.setConnector needs/);
    expect(() => setConnectorParams({ botId: 'a', connector: 'cloudflare', enabled: 'yes' })).toThrow(/bot.setConnector needs/);
  });
});
