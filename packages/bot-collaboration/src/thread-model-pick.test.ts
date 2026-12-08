import { describe, expect, it } from 'vitest';
import type { CollaborationState } from './model.js';
import { threadChoices, threadModelPick, validateProviderConfiguration, type BotExecutionTemplate, type BotRuntimeAccess } from './providers.js';

const template = (harnessId: string, modelId: string, deviceId = 'device-1') => ({
  deviceId,
  payload: { target: { lane: 'harness', harnessId, selection: { mode: 'subscription', modelId } } },
}) as unknown as BotExecutionTemplate;

const models = {
  'claude:opus': template('claude', 'opus'),
  'claude:sonnet': template('claude', 'sonnet'),
  'codex:gpt': template('codex', 'gpt'),
};
const runtime = (effort: boolean): BotRuntimeAccess => ({
  turnAdmitted: () => true,
  describe: () => ({ coordinator: 'native', supportsEffort: effort }) as never,
});
const stateWith = (threadModel?: { model: string; effort?: string }) => ({
  providers: { configuration: { coordinator: 'claude:opus', bots: threadModel ? { 'bot-1': { threadModel } } : {} } },
}) as unknown as CollaborationState;

describe('composer thread model pick (ADR-064 D6, #2856 W7)', () => {
  it('admits a model inside the coordinator harness, with an effort only where the runtime takes one', () => {
    const config = (threadModel: { model: string; effort?: string }) => ({ coordinator: 'claude:opus', bots: { 'bot-1': { threadModel } } });
    expect(() => validateProviderConfiguration(config({ model: 'claude:sonnet', effort: 'high' }), models, runtime(true))).not.toThrow();
    expect(() => validateProviderConfiguration(config({ model: 'codex:gpt' }), models, runtime(true))).toThrow('Invalid thread model: codex:gpt');
    expect(() => validateProviderConfiguration(config({ model: 'gone' }), models, runtime(true))).toThrow('Invalid thread model: gone');
    expect(() => validateProviderConfiguration(config({ model: 'claude:sonnet', effort: 'high' }), models, runtime(false)))
      .toThrow('Invalid thread model effort: high');
    expect(() => validateProviderConfiguration(config({ model: 'claude:sonnet', effort: 'two words' }), models, runtime(true)))
      .toThrow('Invalid thread model effort');
    expect(() => validateProviderConfiguration({ bots: { 'bot-1': { threadModel: { model: 'claude:sonnet' } } } }, models, runtime(true)))
      .toThrow('Invalid thread model: claude:sonnet');
    // Without an override or App default, main runs on the Bot's own model (`coordinatorKey`): the pick follows it.
    const bare = { bots: { 'bot-1': { threadModel: { model: 'claude:sonnet' } } } };
    expect(() => validateProviderConfiguration(bare, models, runtime(true), (botId) => (botId === 'bot-1' ? 'claude:opus' : undefined))).not.toThrow();
    expect(() => validateProviderConfiguration(bare, models, runtime(true), () => 'codex:gpt')).toThrow('Invalid thread model: claude:sonnet');
  });

  it('offers only the picked model while it can take work, and the whole list (auto) otherwise', () => {
    const providers = [{ key: 'codex:gpt' }, { key: 'claude:sonnet' }];
    expect(threadChoices(stateWith({ model: 'claude:sonnet' }), 'bot-1', models, providers)).toEqual([{ key: 'claude:sonnet' }]);
    expect(threadChoices(stateWith({ model: 'claude:opus' }), 'bot-1', models, providers)).toEqual(providers);
    expect(threadChoices(stateWith(), 'bot-1', models, providers)).toEqual(providers);
    expect(threadChoices(stateWith({ model: 'claude:sonnet' }), 'bot-2', models, providers)).toEqual(providers);
    expect(threadModelPick(stateWith({ model: 'removed' }), 'bot-1', models)).toBeUndefined();
  });
});
