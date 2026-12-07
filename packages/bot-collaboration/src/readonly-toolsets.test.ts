import { afterEach, expect, it, vi } from 'vitest';
import { openHost, type TestHost } from '@byok-sdk/example-host-execution-core/test-support';
import { template } from './k4-fixtures.test-support';
import { BotCollaboration } from './host';
import { mainThreadId } from './rules/threads';

let fixture: TestHost | undefined;
let bot: BotCollaboration | undefined;
afterEach(async () => { await bot?.close(); bot = undefined; await fixture?.close(); fixture = undefined; });
it('allows a Host-declared read-only toolset on a chat turn and owns its policy/template snapshot', async () => {
  fixture = await openHost({ ledgerOptions: botLedgerOptions });
  const execution = template(fixture.deviceId);
  execution.payload.requiredToolsets = ['market.read'];
  const policy = ['market.read'];
  bot = new BotCollaboration(fixture.server, fixture.ledger, { botId: 'main', execution,
    readOnlyToolsets: policy, connector: { start: () => {} } });
  policy.push('market.trade');
  execution.payload.requiredToolsets.push('market.trade');
  const id = await bot.input('market', 'Read market quotes', { threadId: bot.mainThreadId() });
  expect(bot.core.intent(id)?.execution.payload.requiredToolsets).toEqual(['market.read']);
});

it('rejects undeclared toolsets in model templates, and replaces a persisted Bot execution with the admitted template', async () => {
  fixture = await openHost({ ledgerOptions: botLedgerOptions });
  const execution = template(fixture.deviceId);
  const unsafe = structuredClone(execution); unsafe.payload.requiredToolsets = ['market.trade'];
  const options = { botId: 'main', execution, connector: { start: () => {} }, readOnlyToolsets: ['market.read'] };
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, { ...options, models: { unsafe } })).toThrow('not declared read-only');
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  await bot.close(); bot = undefined;
  fixture.ledger.transaction(s => { stateOf(s.application).team.bots.main!.execution = unsafe; });
  // #1357: the reopen re-projects the current template, which the construction admitted, over the stored one.
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  expect(bot.snapshot().team.bots.main!.execution).toEqual(execution);
});

import { createBot, updateBot } from './team';
import { stateOf } from './model';
import { ownReadOnlyToolsets } from './toolset-policy';
import { botLedgerOptions } from './compaction';
it('shares default-deny admission across create and update without changing state on refusal', () => {
  const execution = template('device'); execution.payload.requiredToolsets = ['market.read'];
  const models = { quotes: execution };
  const action = { localId: 'new_bot_1', name: 'Reader', role: 'Research', persona: 'Read only', model: 'quotes' };
  const state = stateOf({});
  expect(() => createBot(state, 'task', action, models, 0)).toThrow('not declared read-only');
  expect(Object.keys(state.team.bots)).toHaveLength(0);
  const created = createBot(state, 'task', action, models, 5, ['market.read']);
  expect(created.execution.payload.requiredToolsets).toEqual(['market.read']);
  // ADR-057 D9: every Bot has its main thread from creation.
  expect(state.threads[mainThreadId(created.id)]).toEqual({ id: mainThreadId(created.id), botId: created.id, title: 'Main', origin: 'main', state: 'open', createdAt: 5, lastTurnOrdinal: 0 });
  const revision = created.revision;
  expect(() => updateBot(state, { botId: created.id, name: 'Changed' }, models)).toThrow('not declared read-only');
  expect(created.revision).toBe(revision);
  updateBot(state, { botId: created.id, name: 'Changed' }, models, ['market.read']);
  expect(created.name).toBe('Changed');
  expect(created.execution.payload.requiredToolsets).toEqual(['market.read']);
  expect(() => ownReadOnlyToolsets(['market.read', 'market.read'])).toThrow();
  expect(() => ownReadOnlyToolsets(['../unsafe'])).toThrow();
  const ids = Array.from({ length: 66 }, (_, index) => `toolset-${index}`);
  expect(ownReadOnlyToolsets(ids.slice(0, 65))).toEqual(ids.slice(0, 65));
  expect(() => ownReadOnlyToolsets(ids)).toThrow('Invalid read-only toolset policy');
});

it('rejects malformed JavaScript allowlists instead of iterating strings', () => {
  for (const value of ['ab', null, {}, new Set(['market.read'])]) {
    expect(() => ownReadOnlyToolsets(value as unknown as readonly string[])).toThrow('must be an array');
  }
});


it('refuses recovery of outstanding frozen toolsets after the Bot changes models, but keeps settled history readable', async () => {
  fixture = await openHost({ ledgerOptions: botLedgerOptions });
  await fixture.offline();
  const execution = template(fixture.deviceId);
  execution.payload.requiredToolsets = ['market.read'];
  bot = new BotCollaboration(fixture.server, fixture.ledger, { botId: 'main', execution, readOnlyToolsets: ['market.read'], connector: { start: () => {} } });
  const id = await bot.input('frozen', 'Read quotes', { threadId: bot.mainThreadId() });
  const taskId = bot.core.intent(id)!.taskId;
  await bot.close(); bot = undefined;
  const safe = template(fixture.deviceId);
  fixture.ledger.transaction(s => { stateOf(s.application).team.bots.main!.execution = safe; });
  const submit = vi.spyOn(fixture.server.executions, 'submit');
  const options = { botId: 'main', execution: safe, connector: { start: () => {} } };
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, options)).toThrow('not declared read-only');
  expect(submit).not.toHaveBeenCalled();
  // A frozen execution input must also be checked independently of its intent template.
  fixture.ledger.transaction(s => {
    const intent = Object.values(s.intents).find(i => i.key === id)!;
    intent.execution = safe;
    s.executions[taskId] = { input: { ...execution, taskId }, submission: 'reserved', started: false };
  });
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, options)).toThrow('not declared read-only');
  expect(submit).not.toHaveBeenCalled();
  bot = new BotCollaboration(fixture.server, fixture.ledger, { ...options, readOnlyToolsets: ['market.read'] });
  await expect(bot.setReadOnlyToolsets([])).rejects.toThrow('market.read');
  await bot.close(); bot = undefined;
  fixture.ledger.transaction(s => { Object.values(s.intents).find(i => i.key === id)!.conclusion = 'cancelled'; });
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  expect(bot.snapshot().team.bots.main!.execution.payload.requiredToolsets).toBeUndefined();
  // The settled execution record stays readable and keeps its original toolset.
  expect(bot.core.intent(id)?.conclusion).toBe('cancelled');
  expect(fixture.ledger.snapshot().executions[taskId]?.input.payload.requiredToolsets).toEqual(['market.read']);
  submit.mockRestore();
});

it('refuses an initial template with required toolsets when the Host declares no allowlist', async () => {
  fixture = await openHost({ ledgerOptions: botLedgerOptions });
  const execution = template(fixture.deviceId);
  execution.payload.requiredToolsets = ['market.read'];
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, { botId: 'main', execution, connector: { start: () => {} } }))
    .toThrow('not declared read-only');
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, { botId: 'main', execution, readOnlyToolsets: [], connector: { start: () => {} } }))
    .toThrow('not declared read-only');
});

it('re-projects only non-archived Bot templates on reopen', async () => {
  fixture = await openHost({ ledgerOptions: botLedgerOptions });
  const options = { botId: 'main', execution: template(fixture.deviceId), connector: { start: () => {} }, readOnlyToolsets: ['market.read'] };
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  const main = bot.snapshot().team.bots.main!;
  await bot.close(); bot = undefined;
  const retired = structuredClone(main);
  retired.id = 'retired'; retired.mainBot = false; retired.archived = true;
  retired.execution.payload.agentRef = { agentId: 'retired', profileRevision: retired.revision };
  retired.execution.payload.requiredToolsets = ['market.trade'];
  fixture.ledger.transaction(s => { stateOf(s.application).team.bots.retired = retired; });
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  expect(bot.snapshot().team.bots.retired).toEqual(retired);
  await bot.close(); bot = undefined;
  fixture.ledger.transaction(s => { stateOf(s.application).team.bots.retired!.archived = false; });
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  expect(bot.snapshot().team.bots.retired!.execution).toEqual({ ...options.execution,
    payload: { ...options.execution.payload, agentRef: { agentId: 'retired', profileRevision: retired.revision } } });
});

it('keeps both Host execution and unused model toolsets admitted during updates', async () => {
  fixture = await openHost({ externalCore: true, ledgerOptions: botLedgerOptions });
  const execution = template(fixture.deviceId);
  execution.payload.requiredToolsets = ['host.read'];
  const unused = template(fixture.deviceId);
  unused.payload.requiredToolsets = ['unused.read'];
  bot = new BotCollaboration(fixture.server, fixture.ledger, { botId: 'main', execution,
    models: { default: template(fixture.deviceId), unused }, readOnlyToolsets: ['host.read', 'unused.read'], connector: { start: () => {} } });
  await expect(bot.setReadOnlyToolsets(['unused.read'])).rejects.toThrow('host.read');
  await expect(bot.setReadOnlyToolsets(['host.read'])).rejects.toThrow('unused.read');
});

it('owns runtime policy updates and refuses removal until the Bot clears its toolsets and the frozen Turn settles', async () => {
  fixture = await openHost({ externalCore: true, ledgerOptions: botLedgerOptions });
  await fixture.offline();
  const options = { botId: 'main', execution: template(fixture.deviceId), connector: { start: () => {} },
    team: 'external', persona: 'external', dreaming: false } as const;
  const main = { id: 'main', name: 'Main', role: 'Owner', persona: '', model: 'default', mainBot: true };
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  const next = ['market.read'];
  await bot.setReadOnlyToolsets(next);
  next.push('market.trade');
  await expect(bot.setReadOnlyToolsets(['market.read', 'market.read'])).rejects.toThrow('Invalid read-only toolset policy');
  await expect(bot.applyTeam({ revision: 1, bots: [{ ...main, profileRevision: '1', toolsets: ['market.trade'] }] })).rejects.toThrow('market.trade');
  await bot.applyTeam({ revision: 1, bots: [{ ...main, profileRevision: '1', toolsets: ['market.read'] }] });
  await bot.personaReady('main', '1');
  await expect(bot.setReadOnlyToolsets([])).rejects.toThrow('market.read');
  const id = await bot.input('frozen', 'Read quotes', { threadId: bot.mainThreadId() });
  expect(bot.core.intent(id)?.execution.payload.requiredToolsets).toEqual(['market.read']);
  expect(bot.core.intent(id)?.conclusion).toBeUndefined();

  await bot.applyTeam({ revision: 2, bots: [{ ...main, profileRevision: '2' }] });
  expect(bot.snapshot().team.bots.main?.execution.payload).not.toHaveProperty('requiredToolsets');
  await expect(bot.setReadOnlyToolsets([])).rejects.toThrow('market.read');
  await bot.cancelTurn(id);
  await vi.waitFor(async () => { await bot!.drain(); expect(bot!.core.intent(id)?.conclusion).toBe('cancelled'); });
  const settled = bot.ledger.snapshot();
  await bot.setReadOnlyToolsets([]);
  expect(bot.ledger.snapshot()).toEqual(settled);
  await bot.close(); bot = undefined;
  bot = new BotCollaboration(fixture.server, fixture.ledger, { ...options, readOnlyToolsets: [] });
  expect(bot.core.intent(id)?.execution.payload.requiredToolsets).toEqual(['market.read']);
});

it('checks missing-model Bot selections and stored executions independently, and ignores them after archival', async () => {
  fixture = await openHost({ externalCore: true, ledgerOptions: botLedgerOptions });
  const execution = template(fixture.deviceId);
  const spare = template(fixture.deviceId);
  spare.payload.requiredToolsets = ['base.read'];
  const options = { botId: 'main', execution, connector: { start: () => {} }, team: 'external', persona: 'external', dreaming: false,
    models: { default: execution }, readOnlyToolsets: ['base.read', 'market.read'] } as const;
  const main = { id: 'main', name: 'Main', role: 'Owner', persona: '', model: 'default', mainBot: true, profileRevision: '1' };
  const peer = { ...main, id: 'peer', model: 'spare', mainBot: false };
  bot = new BotCollaboration(fixture.server, fixture.ledger, { ...options, models: { ...options.models, spare } });
  await bot.applyTeam({ revision: 1, bots: [main, peer] });
  await bot.setModels(options.models);
  await bot.applyTeam({ revision: 2, bots: [main, { ...peer, profileRevision: '2', toolsets: ['market.read'] }] });
  expect(bot.snapshot().team.bots.peer?.execution.payload.requiredToolsets).toEqual(['base.read']);
  await expect(bot.setReadOnlyToolsets(['base.read'])).rejects.toThrow('market.read');
  await expect(bot.setReadOnlyToolsets(['market.read'])).rejects.toThrow('base.read');
  await bot.close(); bot = undefined;
  expect(() => new BotCollaboration(fixture!.server, fixture!.ledger, { ...options, readOnlyToolsets: ['base.read'] })).toThrow('market.read');

  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  await bot.applyTeam({ revision: 3, bots: [main] });
  await bot.setReadOnlyToolsets([]);
  await bot.close(); bot = undefined;
  bot = new BotCollaboration(fixture.server, fixture.ledger, { ...options, readOnlyToolsets: [] });
  expect(bot.snapshot().team.bots.peer).toMatchObject({ archived: true, toolsets: ['market.read'] });
});
