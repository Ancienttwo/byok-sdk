/**
 * The routine bridge domain (#2713, ADR-057 D8): a Bot's scheduled routines, for Profile › Activity › Scheduled. A Bot
 * creates, edits and cancels its routines through its own outcome; the owner lists, pauses, resumes and ends them here.
 * The Host handlers live in `src/host/k8/domain.ts`.
 */
import type { RoutineView } from '../../host/routines/view.ts';
import type { BridgeDomain } from '../domain.ts';

export interface RoutineMethods {
  /** The Bot's routines that are not completed, in creation order. An unknown Bot is refused. */
  'routine.list': { params: { botId: string }; result: RoutineView[] };
  /**
   * Pauses (`paused`), resumes (`active`) or ends (`completed`) one routine of the Bot. Ending it stops new runs, and a
   * run in progress finishes; its thread can then be closed. A completed routine cannot be resumed.
   */
  'routine.setLifecycle': { params: { botId: string; routineId: string; lifecycle: 'active' | 'paused' | 'completed' }; result: null };
}

export const ROUTINE_DOMAIN = {
  renderer: ['routine.list', 'routine.setLifecycle'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<RoutineMethods>;
