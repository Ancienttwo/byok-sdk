import { batch, resource, signal } from "nsh";
import type { BotConnectorsView, BotConnectorView, BotResourcesView, SaveBotParams } from "../../../src/bridge/domains/bot.ts";
import type { BotAutonomyView } from "../../../src/host/autonomy/view.ts";
import { BridgeCallError, bridge } from "../bridge.ts";
import { overviewSource, overviewSourceBots } from "./board.ts";
import { hostReady, stateHintCount } from "./host.ts";
import { botSettingsTabOpen, inspector, inspectorTab, memoryTab, route, selectedBotId } from "./navigation.ts";
import { reloadBotRoutines } from "./routines.ts";

const botMemoryReloadSignal = signal(0);
const botLibraryReloadSignal = signal(0);
const autonomyReloadSignal = signal(0);
const resourcesReloadSignal = signal(0);

/** Creates (under a UI-made id, reused on retry) or edits a Bot (`bot.save`). */
export async function saveBot(profile: SaveBotParams): Promise<null> {
  const refusal = await bridge.call("bot.save", profile);
  if (refusal !== null) throw new BridgeCallError(refusal.code, refusal.message);
  return null;
}

/** Archives a Bot for good (`bot.archive`). */
export async function archiveBot(id: string): Promise<null> {
  return await bridge.call("bot.archive", { id });
}

/**
 * The selected Bot's one `bot.memory` read. It runs only while Bots mode shows that Bot (the inspector's Memory tab, or
 * the Memory tab of its Bot sheet), and again on each Host state hint and on `reloadBotMemory`. The value names
 * its Bot: the resource keeps the last value while the next Bot's read runs.
 */
export const botMemory = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && route().mode === "bots" && botId !== null
      ? { botId, tick: stateHintCount() + botMemoryReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, memory: await bridge.call("bot.memory", { botId: source.botId }) }),
);

/** The note the memory tab shows, read with `bot.memory`'s `note` while that tab shows it. */
export const botMemoryNote = resource(
  () => {
    const view = memoryTab(), botId = selectedBotId();
    return hostReady() && view?.kind === "note" && inspectorTab() === "memory" && botId !== null
      ? { botId, name: view.name, tick: stateHintCount() + botMemoryReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, memory: await bridge.call("bot.memory", { botId: source.botId, note: source.name }) }),
);

/** Reads `bot.memory` again (the Retry of a failed read). */
export function reloadBotMemory(): void {
  botMemoryReloadSignal.update((n) => n + 1);
}

/**
 * The selected Bot's one `bot.library` read (#2733). It runs only while the right panel shows that Bot's Library tab, and
 * again on each Host state hint and on `reloadBotLibrary`. The value names its Bot: the resource keeps the last value
 * while the next Bot's read runs.
 */
export const botLibrary = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && route().mode === "bots" && botId !== null && inspector() === "library"
      ? { botId, tick: stateHintCount() + botLibraryReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, library: await bridge.call("bot.library", { botId: source.botId }) }),
);

/** Reads `bot.library` again (the Retry of a failed read). */
export function reloadBotLibrary(): void {
  botLibraryReloadSignal.update((n) => n + 1);
}

/**
 * Every listed Bot's Library, for the overview's recent results and its right panel's Library tab (DESIGN.md §23, §29):
 * read while the overview shows, and again on each Host state hint and on `reloadOverview`.
 */
export const overviewLibraries = resource(
  () => overviewSource(botLibraryReloadSignal()),
  async (source) => Promise.all(overviewSourceBots(source).map((botId) => bridge.call("bot.library", { botId }))),
);

/**
 * The selected Bot's autonomy and its suggested actions (Threads › Suggested), read while the Threads tab shows a Bot,
 * and again on each Host state hint and after the switch changes. The value names its Bot. The Bot sheet reads the
 * switch itself (`readBotAutonomy`).
 */
export const botAutonomy = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && route().mode === "bots" && inspector() === "threads" && botId !== null
      ? { botId, tick: stateHintCount() + autonomyReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, view: await bridge.call("bot.autonomy", { botId: source.botId }) }),
);

/** The selected Bot's autonomy view when the last read is its own. */
export function selectedBotAutonomy(): BotAutonomyView | undefined {
  const read = botAutonomy();
  return read !== undefined && read.botId === selectedBotId() ? read.view : undefined;
}

/** Reads `bot.autonomy` again (Retry). */
export function reloadBotAutonomy(): void {
  autonomyReloadSignal.update((n) => n + 1);
}

/** One Bot's autonomy and suggestions, read once (the Bot sheet's switch). */
export function readBotAutonomy(botId: string): Promise<BotAutonomyView> {
  return bridge.call("bot.autonomy", { botId });
}

/** The owner's autonomy switch for one Bot (#1229); the view and the routines are read again. */
export async function setBotAutonomy(botId: string, autonomy: "observe" | "auto"): Promise<void> {
  try {
    await bridge.call("bot.setAutonomy", { botId, autonomy });
  } finally {
    batch(() => {
      reloadBotAutonomy();
      reloadBotRoutines();
    });
  }
}

/**
 * #2713: the linked folders and uploaded files of the selected Bot, read while its settings tab is open, and again on each Host state hint and after each change. A new Bot has none until it exists.
 */
export const botResources = resource(
  () => {
    const botId = botSettingsTabOpen() ? selectedBotId() : null;
    return hostReady() && botId !== null ? { botId, tick: stateHintCount() + resourcesReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, view: await bridge.call("bot.resources", { botId: source.botId }) }),
);

/** `botId`'s resources when the last read is its own. */
export function botResourcesOf(botId: string): BotResourcesView | undefined {
  const read = botResources();
  return read !== undefined && read.botId === botId ? read.view : undefined;
}

/** Reads `bot.resources` again (Retry, and after each change). */
export function reloadBotResources(): void {
  resourcesReloadSignal.update((n) => n + 1);
}

/** The Bot's switch for each device-wide connector (`bot.connectors`, ADR-059 D14); a Bot not created yet has all off. */
export function readBotConnectors(botId: string): Promise<BotConnectorsView> {
  return bridge.call("bot.connectors", { botId });
}

/** Turns one connector on or off for a saved Bot (`bot.setConnector`). */
export function setBotConnector(botId: string, connector: BotConnectorView["id"], enabled: boolean): Promise<BotConnectorsView> {
  return bridge.call("bot.setConnector", { botId, connector, enabled });
}

/** A refused resource change: its code selects the copy. */
async function resourceChange(change: () => Promise<{ ok: false; code: string; message: string } | null>): Promise<void> {
  try {
    const refusal = await change();
    if (refusal !== null) throw new BridgeCallError(refusal.code, refusal.message);
  } finally {
    reloadBotResources();
  }
}

/** Links a host-side folder path to the Bot read-only (`bot.linkFolder`). */
export async function linkBotFolderPath(botId: string, path: string): Promise<void> {
  const resourceId = crypto.randomUUID();
  await resourceChange(() => bridge.call("bot.linkFolder", { botId, resourceId, path, access: "read" }));
}

/** Copies a host-side file path into the Bot's resources (`bot.addFile`). */
export async function addBotFilePath(botId: string, path: string): Promise<void> {
  const resourceId = crypto.randomUUID();
  await resourceChange(() => bridge.call("bot.addFile", { botId, resourceId, path }));
}

export async function removeBotResource(botId: string, resourceId: string): Promise<void> {
  await resourceChange(() => bridge.call("bot.removeResource", { botId, resourceId }));
}

export async function setBotFolderAccess(botId: string, resourceId: string, access: "read" | "write"): Promise<void> {
  await resourceChange(() => bridge.call("bot.setFolderAccess", { botId, resourceId, access }));
}
