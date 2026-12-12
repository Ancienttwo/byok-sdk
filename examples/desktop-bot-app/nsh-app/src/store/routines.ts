import { resource, signal } from "nsh";
import type { RoutineView } from "../../../src/host/routines/view.ts";
import { bridge } from "../bridge.ts";
import { overviewSource, overviewSourceBots } from "./board.ts";
import { hostReady, stateHintCount } from "./host.ts";
import { inspector, route, selectedBotId } from "./navigation.ts";

const routinesReloadSignal = signal(0);

/**
 * The selected Bot's open routines (the Threads tab's Routines, DESIGN.md §23): read while the Threads tab shows a Bot,
 * and again on each Host state hint and after an owner change. The value names its Bot.
 */
export const botRoutines = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && route().mode === "bots" && inspector() === "threads" && botId !== null
      ? { botId, tick: stateHintCount() + routinesReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, routines: await bridge.call("routine.list", { botId: source.botId }) }),
);

/** The selected Bot's routines when the last read is its own. */
export function selectedBotRoutines(): readonly RoutineView[] | undefined {
  const read = botRoutines();
  return read !== undefined && read.botId === selectedBotId() ? read.routines : undefined;
}

/**
 * Every listed Bot's open routines, for the overview's "Coming up today" and each Bot's next run (DESIGN.md §23): read
 * while the overview shows, and again on each Host state hint and after an owner change.
 */
export const overviewRoutines = resource(
  () => overviewSource(routinesReloadSignal()),
  async (source): Promise<readonly RoutineView[]> =>
    (await Promise.all(overviewSourceBots(source).map((botId) => bridge.call("routine.list", { botId })))).flat(),
);

/** Reads `routine.list` again (Retry). */
export function reloadBotRoutines(): void {
  routinesReloadSignal.update((n) => n + 1);
}

/** Pauses, resumes or ends one routine of a Bot, then reads the list again. */
export async function setRoutineLifecycle(botId: string, routineId: string, lifecycle: "active" | "paused" | "completed"): Promise<void> {
  try {
    await bridge.call("routine.setLifecycle", { botId, routineId, lifecycle });
  } finally {
    reloadBotRoutines();
  }
}
