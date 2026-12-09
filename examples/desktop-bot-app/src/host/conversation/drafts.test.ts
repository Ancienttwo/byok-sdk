import { expect, it, vi } from 'vitest';
import { DraftFollowers, type DraftTarget } from './drafts.ts';

const target = (threadId: string, turnId: string): DraftTarget => ({ botId: 'writer', threadId, turnId, taskId: `k-${turnId}`, deviceId: 'dev', agentRef: {} as DraftTarget['agentRef'] });

/** A server whose draft streams stay open until aborted, recording which tasks are followed now. */
function streams() {
  const open = new Set<string>();
  const server = {
    tasks: {
      async *messageDraft(taskId: string, _deviceId: string, _agentRef: unknown, options: { signal: AbortSignal }) {
        open.add(taskId);
        yield { kind: 'append' as const, revision: 1, text: taskId };
        await new Promise<void>(resolve => options.signal.addEventListener('abort', () => resolve(), { once: true }));
        open.delete(taskId);
      },
    },
  };
  return { open, server: server as unknown as ConstructorParameters<typeof DraftFollowers>[0] };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

it('follows the running Turns of each thread read: reading one thread never stops another thread\'s drafts', async () => {
  const { open, server } = streams();
  const onDraft = vi.fn();
  const drafts = new DraftFollowers(server, () => {}, onDraft);
  drafts.follow('main', [target('main', 't1')]);
  drafts.follow('thread-a', [target('thread-a', 't2')]);
  await settle();
  expect([...open].sort()).toEqual(['k-t1', 'k-t2']);
  expect([...drafts.drafts().keys()].sort()).toEqual(['t1', 't2']);
  expect(onDraft).toHaveBeenCalledWith({ botId: 'writer', threadId: 'thread-a', turnId: 't2', revision: 1,
    draft: { state: 'open', text: 'k-t2' } });

  // Reading `main` again keeps thread-a's stream; a Turn `main` no longer runs stops.
  drafts.follow('main', []);
  drafts.follow('thread-a', [target('thread-a', 't2')]);
  await settle();
  expect([...open]).toEqual(['k-t2']);
  expect([...drafts.drafts().keys()]).toEqual(['t2']);

  drafts.close();
  await settle();
  expect(open.size).toBe(0);
});
