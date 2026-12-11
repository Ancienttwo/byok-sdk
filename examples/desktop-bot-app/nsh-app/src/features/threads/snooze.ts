import { signal, Storage } from "nsh";

/**
 * The inbox's "remind me later" (DESIGN.md §30, owner 2026-12-11, borrowed from Mira's inbox snooze): an item's key and
 * the time it comes back, epoch ms. Kept on the device (`Storage`) so a restart keeps it; a passed time drops it.
 */
const STORAGE_KEY = "inbox-snoozes";
const snoozesSignal = signal<ReadonlyMap<string, number>>(new Map());
/** Ticks when a snooze time passes, so the inbox reads its items again. */
const clockSignal = signal(Date.now());
let timer: ReturnType<typeof setTimeout> | undefined;

function persist(next: ReadonlyMap<string, number>): void {
  snoozesSignal.set(next);
  void Storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(next))).catch(() => undefined);
  schedule();
}

/** Wakes at the next snooze end, so a snoozed item comes back while the app runs. */
function schedule(): void {
  if (timer !== undefined) clearTimeout(timer);
  const next = Math.min(...snoozesSignal().values());
  if (!Number.isFinite(next)) return;
  timer = setTimeout(() => {
    const now = Date.now();
    clockSignal.set(now);
    persist(new Map([...snoozesSignal()].filter(([, until]) => until > now)));
  }, Math.max(0, next - Date.now()));
}

/** Reads the kept snoozes once at start; an unreadable entry keeps none. */
export async function loadSnoozes(): Promise<void> {
  const saved = await Storage.getItem(STORAGE_KEY);
  if (saved === null) return;
  try {
    const parsed: unknown = JSON.parse(saved);
    if (typeof parsed !== "object" || parsed === null) return;
    const now = Date.now();
    persist(new Map(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > now)));
  } catch {
    // An unreadable entry: nothing is snoozed.
  }
}

/** When the item comes back, or undefined while it is not snoozed. */
export function snoozedUntil(key: string): number | undefined {
  const until = snoozesSignal().get(key);
  return until !== undefined && until > clockSignal() ? until : undefined;
}

export function snooze(key: string, until: number): void {
  persist(new Map([...snoozesSignal(), [key, until]]));
}

/** Brings every snoozed item back now. */
export function wakeAll(keys: readonly string[]): void {
  const next = new Map(snoozesSignal());
  for (const key of keys) next.delete(key);
  persist(next);
}

/** The times "remind me later" offers: in an hour, this evening at 18:00 while it is still ahead, tomorrow at 9:00. */
export function snoozeChoices(now: Date = new Date()): { readonly id: "hour" | "evening" | "morning"; readonly until: number }[] {
  const evening = new Date(now);
  evening.setHours(18, 0, 0, 0);
  const morning = new Date(now);
  morning.setDate(morning.getDate() + 1);
  morning.setHours(9, 0, 0, 0);
  return [
    { id: "hour", until: now.getTime() + 60 * 60 * 1000 },
    ...(evening.getTime() - now.getTime() > 60 * 60 * 1000 ? [{ id: "evening" as const, until: evening.getTime() }] : []),
    { id: "morning", until: morning.getTime() },
  ];
}
