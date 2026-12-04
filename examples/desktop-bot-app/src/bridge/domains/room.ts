/**
 * The room bridge domain (#2713): rooms are group channels of Bots under the Bots in the rail. The Host store owns each
 * room and its messages, and K8 opens a seat for each member a post addresses (`rooms: 'external'`). Room posts are not
 * thread messages (ADR-057 D1). The Host handlers live in `src/host/k8/domain.ts`.
 */
import type { RoomSummary, RoomView } from '../../host/rooms/view.ts';
import type { BridgeDomain } from '../domain.ts';

export interface RoomMethods {
  /** The rooms that are not archived, the most recently active first. */
  'room.list': { params: undefined; result: RoomSummary[] };
  /** One room: its members, its latest messages and the members replying now. An unknown or archived room is refused. */
  'room.view': { params: { roomId: string }; result: RoomView };
  /**
   * Creates a room under a renderer-made id (reused on retry) or edits one. 1 to 12 distinct, unarchived member Bots. A
   * member that joins sees the messages from then on.
   */
  'room.save': { params: { id: string; name: string; members: string[]; announcement?: string }; result: null };
  /** Archives a room for good. Its messages stay in the store; nothing can be posted to it again. */
  'room.archive': { params: { id: string }; result: null };
  /**
   * One owner post keyed by the renderer's action id, reused on retry. `mentions` are the members it addresses, or
   * `all`; each addressed member gets a seat and may reply or pass.
   */
  'room.send': { params: { actionId: string; roomId: string; text: string; mentions: string[] | 'all' }; result: null };
}

export const ROOM_DOMAIN = {
  renderer: ['room.list', 'room.view', 'room.save', 'room.archive', 'room.send'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<RoomMethods>;
