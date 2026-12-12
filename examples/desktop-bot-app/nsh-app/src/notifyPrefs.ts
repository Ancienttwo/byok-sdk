import { signal, Storage } from "nsh";

/**
 * When and how the app may show a system notification (DESIGN.md §32, ADR-0069): on by default, with the system's sound
 * unless `sound` is off; `insist` also keeps the Dock icon (Windows: the taskbar button) asking until the owner comes
 * back. Quiet hours, when set, hold every notification from `quietFrom` to `quietTo` (local hours, 0–23; the span may
 * cross midnight). Kept on the device.
 */
export interface NotifyPrefs {
  readonly enabled: boolean;
  readonly sound: boolean;
  readonly insist: boolean;
  readonly quiet: { readonly from: number; readonly to: number } | null;
}

const STORAGE_KEY = "notify-prefs";
export const DEFAULT_QUIET = { from: 22, to: 8 } as const;
const prefsSignal = signal<NotifyPrefs>({ enabled: true, sound: true, insist: false, quiet: null });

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
    const parsed = JSON.parse(saved) as { enabled?: unknown; sound?: unknown; insist?: unknown; quiet?: { from?: unknown; to?: unknown } | null };
    prefsSignal.set({
      enabled: parsed.enabled !== false,
      sound: parsed.sound !== false,
      insist: parsed.insist === true,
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

/** The system notification for one ask: who and which thread, the kind of ask, and the sound the owner chose (ADR-0069). */
export function noticeOptions(
  notice: { readonly key: string; readonly title: string; readonly body: string },
  prefs: NotifyPrefs,
): { id: string; title: string; body: string; silent: boolean } {
  return { id: notice.key, title: notice.title, body: notice.body, silent: !prefs.sound };
}

/** Local hours of the digest: one notification counting the asks that were not urgent (ADR-0069 D6). */
export const DIGEST_HOURS = [9, 18] as const;

/** The next digest time after `now`. */
export function nextDigestAt(now: Date): Date {
  for (const hour of DIGEST_HOURS) {
    const at = new Date(now);
    at.setHours(hour, 0, 0, 0);
    if (at > now) return at;
  }
  const at = new Date(now);
  at.setDate(at.getDate() + 1);
  at.setHours(DIGEST_HOURS[0], 0, 0, 0);
  return at;
}
