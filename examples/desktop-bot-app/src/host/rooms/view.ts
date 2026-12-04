import type { CollaborationState } from '@byok-sdk/bot-collaboration/host-kit';
import { BridgeError } from '../../bridge/protocol.ts';
import type { RoomMentions, RoomMessageRecord, RoomProfile, RoomRow } from '../store/types.ts';

/** A room name has at most this many code points, as a thread title (ADR-057 D1). */
export const ROOM_NAME_MAX = 80;
/** An announcement has at most this many code points: every member seat reads it. */
export const ROOM_ANNOUNCEMENT_MAX = 1000;
/** K8's member bound of a room. */
export const ROOM_MEMBERS_MAX = 12;
/** `room.view` shows at most this many messages, the latest. */
export const ROOM_VIEW_MESSAGES = 200;

/** One room in the rail. */
export interface RoomSummary {
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
  readonly announcement: string | null;
  /** The latest message time, epoch ms; null while the room has none. */
  readonly at: number | null;
}

/** One room message. `from` is `user` for the owner, else the posting Bot's id. */
export interface RoomMessageView {
  readonly id: string;
  readonly from: string;
  readonly text: string;
  /** The Bot posted after its seat's grace period. */
  readonly late: boolean;
  readonly at: number;
}

export interface RoomView {
  readonly room: RoomSummary;
  readonly messages: readonly RoomMessageView[];
  /** Earlier messages left out by {@link ROOM_VIEW_MESSAGES}. */
  readonly earlier: number;
  /** The members with an open seat: K8 asked them to reply and they have not posted or passed yet. */
  readonly replying: readonly string[];
}

/** The rail's rooms: unarchived, the most recently active first, then the newest. */
export function roomSummaries(rooms: readonly RoomRow[], times: ReadonlyMap<string, number>): RoomSummary[] {
  const listed = rooms.filter(room => !room.archived).map((room, index) => ({ room, index }));
  listed.sort((a, b) => (times.get(b.room.id) ?? -1) - (times.get(a.room.id) ?? -1) || b.index - a.index);
  return listed.map(({ room }) => summary(room, times.get(room.id)));
}

function summary(room: RoomRow, at: number | undefined): RoomSummary {
  return { id: room.id, name: room.name, members: room.members, announcement: room.announcement ?? null, at: at ?? null };
}

/** One room's view from the store's transcript and K8's open seats. */
export function roomView(room: RoomRow, messages: readonly RoomMessageRecord[], team: Pick<CollaborationState['team'], 'rounds' | 'seats'>): RoomView {
  const shown = messages.slice(-ROOM_VIEW_MESSAGES);
  const replying = new Set<string>();
  for (const seat of Object.values(team.seats)) {
    if (team.rounds[seat.roundId]?.roomId === room.id && !seat.released && room.members.includes(seat.botId)) replying.add(seat.botId);
  }
  return {
    room: summary(room, messages.at(-1)?.at), earlier: messages.length - shown.length,
    messages: shown.map(({ id, from, text, late, at }) => ({ id, from, text, late, at })),
    replying: room.members.filter(id => replying.has(id)),
  };
}

const record = (params: unknown, method: string): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new BridgeError('invalid_params', `${method} needs an object`);
  return params as Record<string, unknown>;
};
const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new BridgeError('invalid_params', `${name} must be a non-empty string`);
  return value;
};
const codePoints = (value: string): number => [...value].length;

/** The params of `room.save`: a room profile within K8's bounds. */
export function roomProfile(params: unknown): RoomProfile {
  const value = record(params, 'room.save');
  const id = text(value.id, 'id');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw new BridgeError('invalid_params', 'A room id is 1 to 128 letters, digits, dots, dashes or underscores');
  const name = text(value.name, 'name').trim();
  if (codePoints(name) > ROOM_NAME_MAX) throw new BridgeError('invalid_params', `A room name has at most ${ROOM_NAME_MAX} characters`);
  const members = value.members;
  if (!Array.isArray(members) || members.length < 1 || members.length > ROOM_MEMBERS_MAX || !members.every(member => typeof member === 'string' && member !== '')
    || new Set(members).size !== members.length) {
    throw new BridgeError('invalid_params', `A room has 1 to ${ROOM_MEMBERS_MAX} distinct members`);
  }
  if (value.announcement !== undefined && typeof value.announcement !== 'string') throw new BridgeError('invalid_params', 'announcement must be a string');
  const announcement = (value.announcement ?? '').trim();
  if (codePoints(announcement) > ROOM_ANNOUNCEMENT_MAX) throw new BridgeError('invalid_params', `An announcement has at most ${ROOM_ANNOUNCEMENT_MAX} characters`);
  return { id, name, members: members as string[], ...(announcement ? { announcement } : {}) };
}

/** The params of `room.send`. */
export function roomPost(params: unknown): { actionId: string; roomId: string; text: string; mentions: RoomMentions } {
  const value = record(params, 'room.send');
  const mentions = value.mentions;
  if (mentions !== 'all' && !(Array.isArray(mentions) && mentions.length > 0 && mentions.every(id => typeof id === 'string' && id !== '')
    && new Set(mentions).size === mentions.length)) {
    throw new BridgeError('invalid_params', 'mentions must be "all" or distinct member ids');
  }
  return { actionId: text(value.actionId, 'actionId'), roomId: text(value.roomId, 'roomId'), text: text(value.text, 'text'), mentions };
}

/** The `roomId` or `id` param of a room method. */
export function roomIdParam(params: unknown, method: string, key: 'roomId' | 'id'): string {
  return text(record(params, method)[key], key);
}
