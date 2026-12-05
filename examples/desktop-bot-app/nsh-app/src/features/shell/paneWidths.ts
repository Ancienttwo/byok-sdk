import { signal, Storage } from "nsh";

/**
 * The widths of the window's side columns (DESIGN.md §16): the sidebar and the inspector, which the owner drags
 * between `min` and `max`. They are kept on the device (`Storage`) and come back at the next launch.
 */
export const PANE_LIMITS = {
  sidebar: { initial: 240, min: 200, max: 400 },
  inspector: { initial: 280, min: 240, max: 520 },
} as const;

export type PaneWidths = { readonly sidebar: number; readonly inspector: number };
type Pane = keyof PaneWidths;

const STORAGE_KEY = "pane-widths";
const widthsSignal = signal<PaneWidths>({ sidebar: PANE_LIMITS.sidebar.initial, inspector: PANE_LIMITS.inspector.initial });

/** The side columns' widths in points. */
export const paneWidths = () => widthsSignal();

function clamp(pane: Pane, value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const { min, max } = PANE_LIMITS[pane];
  return Math.round(Math.min(max, Math.max(min, value)));
}

/** Reads the kept widths once at start; a missing or unreadable entry keeps the initial widths. */
export async function loadPaneWidths(): Promise<void> {
  const saved = await Storage.getItem(STORAGE_KEY);
  if (saved === null) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const entry = parsed as Record<string, unknown>;
  const current = widthsSignal();
  widthsSignal.set({
    sidebar: clamp("sidebar", entry.sidebar, current.sidebar),
    inspector: clamp("inspector", entry.inspector, current.inspector),
  });
}

/** A drag ended: keeps the columns' new widths (those the drag reported) and saves them. */
export function setPaneWidths(next: Partial<PaneWidths>): void {
  const current = widthsSignal();
  const widths = {
    sidebar: clamp("sidebar", next.sidebar, current.sidebar),
    inspector: clamp("inspector", next.inspector, current.inspector),
  };
  if (widths.sidebar === current.sidebar && widths.inspector === current.inspector) return;
  widthsSignal.set(widths);
  void Storage.setItem(STORAGE_KEY, JSON.stringify(widths)).catch(() => undefined);
}
