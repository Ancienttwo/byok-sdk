import type { VectorTestApi } from './vector-test-api.js';
import { hash, MIN_TOMBSTONE_RETENTION_MS, type Json } from '@byok-sdk/server/execution-core';
import type { CollaborationState } from './model.js';
import type { CommitRequest } from './rules/commit.js';
import { RetiredIdentityError, type Command } from './rules/commands.js';
import { roomContext, type RoomMessage } from './rules/rooms.js';
import { RetentionRefused, type RetentionInput, type RetentionLimits, type RetentionResult } from './retention.js';
import type { CommitSubject } from './commit-vectors.test-support.js';
import type { WouldDo, WouldDoAction } from './rules/autonomy.js';
import { mainThreadId } from './rules/threads.js';

/**
 * #798 retention vectors. Each store runs the same cases: the memory rules and the K8 L ledger now, the H adapter in D2.
 * A subject starts from `seedCollaboration`. The cases see only `commit`, `retain`, `state` and `stored`, not the row layout.
 */
export interface RetentionSubject extends CommitSubject {
  retain(input: RetentionInput, limits: RetentionLimits): RetentionResult | Promise<RetentionResult>;
  /** Writes the stored collaboration state directly, as the Host's passes do. */
  change(edit: (state: CollaborationState) => void): void | Promise<void>;
  /** The archived row of `namespace` and `id`, as the store's application row port reads it. */
  archived(namespace: string, id: string): Json | undefined | Promise<Json | undefined>;
}
export const RETENTION_NOW = 10_000;
/** The pack of these vectors holds one turn: two `settledRoot` Turns are over `recentBytes`. */
const LIMITS: RetentionLimits = { contextTurnLimit: 1, handoff: { recentBytes: 200, earlyBytes: 0, totalBytes: 1024 } };
const input = (key: string): Extract<Command, { kind: 'input' }> => ({ kind: 'input', origin: 'local' as const, threadId: mainThreadId('main'), key, request: 'Hello', sender: 'owner' });
/** A settled Turn `id` of Bot `main` that is its own root, with an answered question and a reported card. */
function settledRoot(state: CollaborationState, id: string): void {
  state.turns[id] = { id, root: id, botId: 'main', threadId: mainThreadId('main'), ordinal: ++state.threads[mainThreadId('main')]!.lastTurnOrdinal, source: 'user', origin: 'local' as const, request: id, hop: 0, status: 'succeeded', conclusion: 'succeeded', reported: true, authority: 'owner' };
  state.budgets[id] = { continuation: 0, thread: 0, threadMessage: 0, spentDurationMs: 0, spentCost: 0 };
  state.questions[`${id}:q`] = { id: `${id}:q`, turnId: id, value: { question: 'Go?', answerKind: 'text' }, answer: 'yes' };
  state.cards[`${id}:c`] = { id: `${id}:c`, turnId: id, action: { action: 'send_message', summary: 'Send', draft: { text: 'hi' } },
    state: 'expired', expiresAt: 0, decisionReported: true };
  state.rejected.push({ botId: 'main', taskId: `${id}:task`, action: 'delegate', reason: 'hop_limit', consumedBy: id });
  (state.wouldDo ??= {})[`${id}:w`] = wouldDo(`${id}:w`, id, 'create_routine');
}
const wouldDo = (id: string, turnId: string, action: WouldDoAction): WouldDo => ({ id, botId: 'main', turnId, taskId: `${turnId}:task`, action, index: 0, at: 0, detail: null });
/** Removes the seed's open rows, so only the cases' roots decide. */
function clearSeed(state: CollaborationState): void {
  delete state.turns.t1; delete state.budgets.t1; delete state.schemas.t1; delete state.questions.q1; delete state.cards.c1;
}
const settle = async <T>(work: () => T | Promise<T>): Promise<T> => work();
const delegation = (): CollaborationState['delegations'][string] => ({ id: 'd', root: 'r1', fromBotId: 'main', fromTurnId: 'r1', fromTaskId: 'r1:task',
  index: 0, toBotId: 'main', request: '', hop: 1, chainTurnIds: [], batch: 'b', status: 'running', revision: 0 });
const inputBatch = (state: 'open' | 'sealed') => ({ id: 'r1', botId: 'main', threadId: mainThreadId('main'), key: 'k', inputIds: [], bytes: 0, openedAt: 0, sealAt: 0, state, revision: 2 as const });
function room(state: CollaborationState, round: { closed: boolean }, seat: { released: boolean }): void {
  state.team.rooms.room = { id: 'room', name: 'Room', members: ['main'], visibleFrom: { main: 0 }, mode: 'mention', announcement: '', messages: [] };
  state.team.rounds.round = { id: 'round', root: 'r1', roomId: 'room', input: '{}', seats: ['seat'], limit: 5, counts: { main: 1 }, ...round };
  state.team.seats.seat = { id: 'seat', roundId: 'round', botId: 'main', status: 'post', late: false, ...seat };
}
function delivery(state: CollaborationState, row: 'pending' | 'unknown'): void {
  state.replies['r1:task'] = { turnId: 'r1', messageId: 'm', contentHash: 'h', contentType: 'text/markdown', acceptedAt: 0 };
  state.channel = { inbounds: {}, pushRoutes: {}, deliveries: { x: { id: 'x', taskId: 'r1:task', turnId: 'r1', messageId: 'm', body: 'b', conversation: { kind: 'direct', id: 'main' },
    channel: 'fake', route: { kind: 'push', pushRouteId: 'p' }, state: row, attempts: 0 } } };
}

export function retentionVectors({ describe, it, expect }: VectorTestApi, name: string, open: () => RetentionSubject | Promise<RetentionSubject>): void {
  describe(`retention contract: ${name}`, () => {
    const request = (subject: CommitSubject, commandId: string, command: Command): CommitRequest<Command> => ({ scope: subject.scope, commandId, command });
    const retain = (subject: RetentionSubject, roots: string[], fields: Partial<RetentionInput> = {}, limits = LIMITS) =>
      settle(() => subject.retain({ acknowledgedRoots: roots, now: RETENTION_NOW, retentionMs: MIN_TOMBSTONE_RETENTION_MS, ...fields }, limits));
    /** A refused call changes no stored byte. */
    const refused = async (subject: RetentionSubject, run: () => Promise<unknown>, check: (error: unknown) => void) => {
      const before = await subject.stored();
      let error: unknown;
      try { await run(); } catch (cause) { error = cause; }
      check(error);
      expect(await subject.stored()).toBe(before);
    };
    const opened = async () => {
      const subject = await open();
      await subject.change(state => { clearSeed(state); settledRoot(state, 'r1'); settledRoot(state, 'r2'); });
      return subject;
    };

    it('moves a settled root out of the state and counts a repeated root harmlessly', async () => {
      const subject = await opened();
      const result = await retain(subject, ['r1']);
      expect(result).toMatchObject({ archivedRoots: 1, alreadyArchivedRoots: 0 });
      expect(result.archivedRows).toBeGreaterThanOrEqual(5);
      expect(result.afterBytes).toBeLessThan(result.beforeBytes);
      const state = await subject.state();
      expect(state.turns.r1).toBeUndefined(); expect(state.budgets.r1).toBeUndefined();
      expect(state.questions['r1:q']).toBeUndefined(); expect(state.cards['r1:c']).toBeUndefined();
      expect(state.rejected.map(row => row.consumedBy)).toEqual(['r2']);
      expect(Object.keys(state.wouldDo ?? {})).toEqual(['r2:w']);
      expect(await subject.archived('wouldDo', 'r1:w')).toMatchObject({ turnId: 'r1' });
      expect(state.turns.r2).toBeDefined();
      expect(await retain(subject, ['r1'])).toMatchObject({ archivedRoots: 0, alreadyArchivedRoots: 1 });
    });

    it('archives a replaced unknown delivery with its settled root', async () => {
      const subject = await opened();
      await subject.change(state => {
        delivery(state, 'unknown');
        const old = state.channel!.deliveries.x!;
        state.channel!.deliveries.replacement = { ...old, id: 'replacement', state: 'accepted', resendOf: old.id };
      });
      expect(await retain(subject, ['r1'])).toMatchObject({ archivedRoots: 1 });
      expect((await subject.state()).channel?.deliveries).toEqual({});
      expect(await subject.archived('deliveries', 'x')).toMatchObject({ state: 'unknown' });
      expect(await subject.archived('deliveries', 'replacement')).toMatchObject({ state: 'accepted', resendOf: 'x' });
    });

    it('refuses a short retention, an unknown root and a room seat, and changes nothing', async () => {
      const subject = await opened();
      await refused(subject, () => retain(subject, ['r1'], { retentionMs: MIN_TOMBSTONE_RETENTION_MS - 1 }),
        error => expect((error as Error).message).toBe('Retention must be at least seven days'));
      await refused(subject, () => retain(subject, ['r1', 'missing']), error => expect((error as Error).message).toBe('Acknowledged root not found'));
      await subject.change(state => {
        state.team.rooms.room = { id: 'room', name: 'Room', members: ['main'], visibleFrom: { main: 0 }, mode: 'mention', announcement: '', messages: [] };
        state.team.rounds.round = { id: 'round', root: 'round', roomId: 'room', input: '{}', seats: ['seat'], limit: 5, counts: { main: 1 }, closed: true };
        state.team.seats.seat = { id: 'seat', roundId: 'round', botId: 'main', status: 'post', released: true, late: false };
      });
      await refused(subject, () => retain(subject, ['seat']), error => {
        expect(error).toBeInstanceOf(RetentionRefused);
        expect(error).toMatchObject({ code: 'seat_root', root: 'seat', roundRoot: 'round', message: 'Retention refused: The Turn is a room seat of root round' });
      });
      // A would-do row from before #1756 is refused.
      await subject.change(state => { delete (state.wouldDo!['r1:w'] as { turnId?: string }).turnId; });
      await refused(subject, () => retain(subject, ['r2']), error => expect(error).toMatchObject({ code: 'would_do_unsupported_old' }));
    });

    it('refuses each root that is still in use, and changes nothing', async () => {
      const cases: Array<[string, (state: CollaborationState) => void, string, RetentionLimits?]> = [
        ['an open Turn', state => { state.turns.r1!.status = 'processing'; delete state.turns.r1!.conclusion; }, 'A Turn of the root is not concluded'],
        ['an open question', state => { delete state.questions['r1:q']!.answer; }, 'A question of the root is unanswered'],
        ['a pending card', state => { state.cards['r1:c']!.state = 'pending'; }, 'A card of the root is not settled'],
        ['an unreported card', state => { delete state.cards['r1:c']!.decisionReported; }, 'A card of the root is not settled'],
        ['a delegation without a verdict', state => { state.delegations.d = delegation(); }, 'A delegation of the root is unresolved'],
        ['an active budget run', state => { state.budgets.r1!.active = { run1: { startedAt: 0 } }; }, 'A budget run of the root is active'],
        ['an unconsumed mailbox report', state => {
          state.mailbox = { reports: { rep: { id: 'rep', botId: 'main', threadId: mainThreadId('main'), status: 'ready_for_review', summary: 'Done',
            turnId: 'r1', root: 'r1', authority: 'owner', origin: 'local' as const, hop: 0, createdAt: 0 } } };
        }, 'A mailbox report of the root is unconsumed'],
        ['a late chain Turn', state => { state.delegations.d = { ...delegation(), verdict: 'answered', status: 'resolved', lateTurnId: 'late' }; },
          'A delegation of the root is unresolved'],
        ['an undelivered cancel', state => {
          state.delegations.d = { ...delegation(), verdict: 'cancelled', status: 'resolved', cancel: { requestedAt: 0, targetTurnId: 'r1', delivered: false } };
        }, 'A delegation of the root is unresolved'],
        ['an unreleased delegation batch', state => {
          state.delegations.d = { ...delegation(), verdict: 'answered', status: 'resolved' };
          state.batches.b = { id: 'b', delegationIds: ['d'] };
        }, 'A delegation batch of the root is not released'],
        ['an open input batch', state => { state.inputBatches = { r1: inputBatch('open') }; }, 'The input batch of the root is not settled'],
        ['an unprojected input batch', state => { state.inputBatches = { r1: { ...inputBatch('sealed'), revision: 1 } }; },
          'The input batch of the root is not settled'],
        ['an open round', state => { room(state, { closed: false }, { released: true }); }, 'A round of the root is open'],
        ['an unreleased seat', state => { room(state, { closed: true }, { released: false }); }, 'A room seat of the root is not released'],
        ['a pending delivery', state => { delivery(state, 'pending'); }, 'A delivery of the root is not settled'],
        ['an unknown delivery', state => { delivery(state, 'unknown'); }, 'A delivery of the root is not settled'],
        ['a live reply route', state => {
          state.channel = { pushRoutes: {}, deliveries: {}, inbounds: { i: { id: 'i', root: 'r1', conversation: { kind: 'direct', id: 'main' }, channel: 'fake', sequence: 1,
            reply: { kind: 'reply', channel: 'fake', inboundId: 'i', token: 'secret', expiresAt: RETENTION_NOW + 1 } } } };
        }, 'An inbound reply route of the root is live'],
        ['the newest card', state => { state.cards['r1:c2'] = { ...state.cards['r1:c']!, id: 'r1:c2' }; }, 'The root is in the ContextPack window of its Bot'],
        ['the newest question', state => { state.questions['r1:q2'] = { ...state.questions['r1:q']!, id: 'r1:q2' }; }, 'The root is in the ContextPack window of its Bot'],
        ['the ContextPack window', () => {}, 'The root is in the ContextPack window of its Bot', { ...LIMITS, contextTurnLimit: 2 }],
        ['a Turn older than the Turn limit but still in the pack', () => {}, 'The root is in the ContextPack window of its Bot',
          { contextTurnLimit: 1, handoff: { recentBytes: 4096, earlyBytes: 0, totalBytes: 8192 } }],
      ];
      for (const [label, edit, reason, limits] of cases) {
        const subject = await opened();
        await subject.change(edit);
        await refused(subject, () => retain(subject, ['r1'], {}, limits ?? LIMITS), error => {
          expect(error, label).toBeInstanceOf(RetentionRefused);
          expect((error as RetentionRefused).message, label).toBe(`Retention refused: ${reason}`);
          expect((error as RetentionRefused).code, label).toBe('protected_root');
        });
      }
      // The newest root is in the window too.
      const subject = await opened();
      await refused(subject, () => retain(subject, ['r2']), error => expect((error as Error).message).toBe('Retention refused: The root is in the ContextPack window of its Bot'));
    });

    it('keeps a seat speech delivery with its round root, though it has no reply record', async () => {
      const subject = await opened();
      await subject.change(state => {
        room(state, { closed: true }, { released: true });
        const { threadId: _threadId, ordinal: _ordinal, ...settled } = state.turns.r1!;
        state.turns.seat = { ...settled, id: 'seat', root: 'seat', source: 'room_slot' };
        state.channel = { inbounds: {}, pushRoutes: {}, deliveries: { s: { id: 's', taskId: 'seat:task', turnId: 'seat', messageId: 'speech:seat', body: 'b',
          conversation: { kind: 'direct', id: 'main' }, channel: 'fake', route: { kind: 'push', pushRouteId: 'p' }, state: 'pending', attempts: 0 } } };
        settledRoot(state, 'r3');
        state.wouldDo!['seat:w'] = wouldDo('seat:w', 'seat', 'room_call');
      });
      await refused(subject, () => retain(subject, ['r1']), error => expect((error as Error).message).toBe('Retention refused: A delivery of the root is not settled'));
      await subject.change(state => { state.channel!.deliveries.s!.state = 'accepted'; });
      expect(await retain(subject, ['r1'])).toMatchObject({ archivedRoots: 1 });
      const state = await subject.state();
      expect(state.turns.seat).toBeUndefined();
      expect(state.channel!.deliveries.s).toBeUndefined();
      expect(Object.keys(state.wouldDo ?? {}).sort()).toEqual(['r2:w', 'r3:w']);
    });

    it('moves the room messages of archived roots outside the window, and keeps what each member sees', async () => {
      const limits = { ...LIMITS, contextTurnLimit: 2 };
      const message = (id: string): RoomMessage => ({ id, from: 'main', text: id, late: false });
      const subject = await opened();
      await subject.change(state => {
        settledRoot(state, 'r3');
        room(state, { closed: true }, { released: true });
        // `old`, `old2` and `old3` belong to roots archived before; `round` and `seat` to r1; `live` to an open round.
        Object.assign(state.team.rooms.room!, { members: ['main', 'b'], visibleFrom: { main: 1, b: 4 },
          messages: ['old', 'round', 'live', 'seat', 'old2', 'old3'].map(message) });
        state.team.rounds.live = { id: 'live', root: 'live', roomId: 'room', input: '{}', seats: ['live:seat'], limit: 5, counts: { main: 1 }, closed: false };
        state.team.seats['live:seat'] = { id: 'live:seat', roundId: 'live', botId: 'main', status: 'queued', released: false, late: false };
      });
      const seen = (state: CollaborationState) => {
        const { historyWindow: _window, ...context } = roomContext(state.team, { id: 'live:seat' }, limits.contextTurnLimit);
        return context;
      };
      const before = seen(await subject.state());
      expect(await retain(subject, ['r1'], {}, limits)).toMatchObject({ archivedRoots: 1 });
      const state = await subject.state();
      // Outside the last two messages, only the open round's message stays; the window keeps `old2` and `old3`.
      expect(state.team.rooms.room!.messages.map(row => row.id)).toEqual(['live', 'old2', 'old3']);
      expect(state.team.rooms.room!.visibleFrom).toEqual({ main: 0, b: 1 });
      expect(seen(state)).toEqual(before);
      for (const id of ['old', 'round', 'seat']) expect(await subject.archived('roomMessages', id), id).toEqual(message(id));
      expect(await subject.archived('roomMessages', 'live')).toBeUndefined();
    });

    it('replays a moved command record, and refuses a retired Turn id at admission until the end', async () => {
      const subject = await opened();
      const first = await subject.commit(request(subject, 'i1', input('k1')));
      const turnId = hash(['user', mainThreadId('main'), 'k1']);
      await subject.change(state => {
        Object.assign(state.turns[turnId]!, { status: 'succeeded', conclusion: 'succeeded', reported: true });
        settledRoot(state, 'r3');
      });
      expect(await retain(subject, [turnId])).toMatchObject({ archivedRoots: 1, archivedCommands: 1 });
      expect((await subject.state()).commands?.i1).toBeUndefined();
      expect(await subject.commit(request(subject, 'i1', input('k1')))).toEqual(first);
      for (let attempt = 0; attempt < 2; attempt++) {
        await refused(subject, () => settle(() => subject.commit(request(subject, 'i2', input('k1')))), error => {
          expect(error).toBeInstanceOf(RetiredIdentityError);
          expect(error).toMatchObject({ code: 'retired_identity', namespace: 'turn', id: turnId });
        });
      }
      // After its window the record expires. The retry decides again and meets the Turn tombstone.
      expect(await retain(subject, [], { now: RETENTION_NOW + MIN_TOMBSTONE_RETENTION_MS })).toMatchObject({ expiredCommands: 1 });
      await refused(subject, () => settle(() => subject.commit(request(subject, 'i1', input('k1')))), error => expect(error).toBeInstanceOf(RetiredIdentityError));
    });

    it('keeps the pack without the Turns that can still freeze, and not more', async () => {
      const queued = (status: 'queued' | 'blocked' | 'processing') => (state: CollaborationState) => {
        state.cards = {}; state.questions = {};
        state.turns.q = { id: 'q', root: 'q', botId: 'main', threadId: mainThreadId('main'), ordinal: ++state.threads[mainThreadId('main')]!.lastTurnOrdinal, source: 'user', origin: 'local' as const, request: 'later', hop: 0, status, authority: 'owner' };
      };
      // q can still freeze, so the pack leaves it out and holds r2, which q will read.
      for (const status of ['queued', 'blocked'] as const) {
        const subject = await opened();
        await subject.change(queued(status));
        await refused(subject, () => retain(subject, ['r2']), error => expect((error as Error).message, status)
          .toBe('Retention refused: The root is in the ContextPack window of its Bot'));
        expect(await retain(subject, ['r1'])).toMatchObject({ archivedRoots: 1 });
      }
      // A processing Turn has frozen its ContextPack already. A new Turn reads only the last Turn, q.
      const subject = await opened();
      await subject.change(queued('processing'));
      expect(await retain(subject, ['r2'])).toMatchObject({ archivedRoots: 1 });
    });

    it('protects what a queued Turn reads when totalBytes is under recentBytes + earlyBytes', async () => {
      const handoff = { recentBytes: 1000, earlyBytes: 1000, totalBytes: 1100 };
      const subject = await opened();
      await subject.change(state => {
        state.cards = {}; state.questions = {};
        for (const [id, size] of [...Array.from({ length: 10 }, (_, n) => [`a${n}`, 100] as const), ['big', 3000] as const]) {
          settledRoot(state, id);
          state.cards = {}; state.questions = {};
          state.turns[id]!.request = 'x'.repeat(size);
        }
        for (const id of ['q1', 'q2']) state.turns[id] = { id, root: id, botId: 'main', threadId: mainThreadId('main'), ordinal: ++state.threads[mainThreadId('main')]!.lastTurnOrdinal, source: 'user', origin: 'local' as const, request: 'later', hop: 0, status: 'queued', authority: 'owner' };
      });
      await refused(subject, () => retain(subject, ['a9'], {}, { contextTurnLimit: 1, handoff }), error => expect((error as Error).message)
        .toBe('Retention refused: The root is in the ContextPack window of its Bot'));
      expect(await retain(subject, ['a0'], {}, { contextTurnLimit: 1, handoff })).toMatchObject({ archivedRoots: 1 });
    });

    it('refuses the id of a retired batch member when it returns as a Turn', async () => {
      const subject = await opened();
      const first = hash(['user', mainThreadId('main'), 'kx']), member = hash(['user', mainThreadId('main'), 'ky']);
      const row = (id: string, key: string) => ({ id, key, botId: 'main', threadId: mainThreadId('main'), request: key, bytes: 2, sender: 'owner', authority: 'owner' as const, origin: 'local' as const, receivedAt: 0, batchId: first });
      // A batch Turn takes its first input's id. The later member's id is retired only as an input.
      await subject.change(state => {
        settledRoot(state, first);
        state.turns[first]!.inputIds = [first, member];
        state.inputs = { [first]: row(first, 'kx'), [member]: row(member, 'ky') };
        state.inputBatches = { [first]: { ...inputBatch('sealed'), id: first, key: 'kx', inputIds: [first, member] } };
        settledRoot(state, 'r3');
      });
      expect(await retain(subject, [first])).toMatchObject({ archivedRoots: 1 });
      // These stores do not coalesce, so a retry of `ky` admits a Turn with the member's id.
      await refused(subject, () => settle(() => subject.commit(request(subject, 'iy', input('ky')))), error => {
        expect(error).toBeInstanceOf(RetiredIdentityError);
        expect(error).toMatchObject({ code: 'retired_identity', namespace: 'turn', id: member });
      });
    });

    it('refuses a retired round id at admission', async () => {
      const subject = await opened();
      await subject.change(state => {
        state.team.rooms.room = { id: 'room', name: 'Room', members: ['main'], visibleFrom: { main: 0 }, mode: 'mention', announcement: '', messages: [] };
      });
      const command: Command = { kind: 'room_input', key: 'k1', roomId: 'room', text: 'Hello', mentions: [] };
      const round = (await subject.commit(request(subject, 'ri1', command))).disposition;
      expect(round.outcome).toBe('accepted');
      const roundId = (round as { value: string }).value;
      expect(await retain(subject, [roundId])).toMatchObject({ archivedRoots: 1 });
      await refused(subject, () => settle(() => subject.commit(request(subject, 'ri2', command))), error => {
        expect(error).toBeInstanceOf(RetiredIdentityError);
        expect(error).toMatchObject({ namespace: 'round', id: roundId });
      });
    });

    it('keeps the record of a command whose root is still in the state', async () => {
      const subject = await opened();
      await subject.commit(request(subject, 'i1', input('k1')));
      await retain(subject, ['r1']);
      expect(Object.keys((await subject.state()).commands ?? {})).toEqual(['i1']);
    });
  });
}
