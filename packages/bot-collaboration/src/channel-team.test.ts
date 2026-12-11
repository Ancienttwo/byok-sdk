import { afterEach, expect, it, vi } from 'vitest';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot } from './__tests__/cross-bot.test-support';
import { type Principal } from './channel';

let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); });
const t = crossBot(() => fixture);
const member: Principal = { id: 'im:member', kind: 'human' };

it('refuses a non-owner delegation cancel or end with an audit row, and the owner cancel resolves it', async () => {
  fixture = await openTeam();
  const [a, b] = await t.createBots(2) as [string, string];
  const root = await t.host().input('delegate', 'Ask Bot 2', { threadId: t.host().mainThreadId(a) });
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'Check the draft' }] });
  const d = t.delegationOf(t.taskOf(root));
  await expect(t.host().cancelDelegation(d.id, member)).rejects.toThrow('not_owner');
  await expect(t.host().abandonDelegation(d.id, member)).rejects.toThrow('not_owner');
  await expect(t.host().cancelTurn(d.id, member)).rejects.toThrow('not_owner');
  expect(t.delegation(d.id)).not.toHaveProperty('cancel');
  expect(t.delegation(d.id)).not.toHaveProperty('verdict');
  expect(t.host().snapshot().audit).toEqual([
    `Action refused not_owner: cancelDelegation ${d.id} human:im:member`,
    `Action refused not_owner: abandonDelegation ${d.id} human:im:member`,
    `Action refused not_owner: cancelTurn ${d.id} human:im:member`,
  ]);
  await t.host().cancelDelegation(d.id);
  await vi.waitFor(async () => { await t.host().drain(); expect(t.delegation(d.id)).toMatchObject({ verdict: 'cancelled', reason: 'user_cancelled' }); }, { timeout: 5000 });
});
