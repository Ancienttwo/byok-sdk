import { signal, Storage } from "nsh";

/**
 * When the app may show a system notification (DESIGN.md §32, ADR-0069): on by default; quiet hours, when set, hold
 * every notification from `quietFrom` to `quietTo` (local hours, 0–23; the span may cross midnight). Kept on the device.
 */
export interface NotifyPrefs {
  readonly enabled: boolean;
  readonly quiet: { readonly from: number; readonly to: number } | null;
}

const STORAGE_KEY = "notify-prefs";
export const DEFAULT_QUIET = { from: 22, to: 8 } as const;
const prefsSignal = signal<NotifyPrefs>({ enabled: true, quiet: null });

export const notifyPrefs = (): NotifyPrefs => prefsSignal();

export function saveNotifyPrefs(next: NotifyPrefs): void {
  prefsSignal.set(next);
  void Storage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
}

const hour = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 24;

/** Reads the kept choice once at start; an unreadable entry keeps the defaults. */
export async function loadNotifyPrefs(): Promise<void> {
  const saved = await Storage.getItem(STORAGE_KEY);
  if (saved === null) return;
  try {
    const parsed = JSON.parse(saved) as { enabled?: unknown; quiet?: { from?: unknown; to?: unknown } | null };
    prefsSignal.set({
      enabled: parsed.enabled !== false,
      quiet: parsed.quiet && hour(parsed.quiet.from) && hour(parsed.quiet.to) ? { from: parsed.quiet.from, to: parsed.quiet.to } : null,
    });
  } catch {
    // An unreadable entry: the defaults stand.
  }
}

/** Whether `at` falls in the quiet hours (from inclusive, to exclusive; equal hours mean all day). */
export function inQuietHours(prefs: NotifyPrefs, at: Date): boolean {
  if (prefs.quiet === null) return false;
  const { from, to } = prefs.quiet;
  const now = at.getHours();
  if (from === to) return true;
  return from < to ? now >= from && now < to : now >= from || now < to;
}
