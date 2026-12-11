/**
 * A web page artifact as its card, tile and Library row show it (ADR-0070 D4, DESIGN.md §38). The page itself only
 * ever opens in the default browser; the app shows its title, its version and when it last changed.
 */
import type { PageItem } from "../../../../../src/host/conversation/view.ts";
import type { PageVersionSummary } from "../../../../../src/pages/types.ts";
import { formatAgo, formatNumber, t } from "../../../i18n.ts";

/** A page as the Library and the carousel hold it: the transcript's item without its fold state. */
export type PageArtifact = Omit<PageItem, "folded">;

/** "Version 3", as every place that names a version says it. */
export const versionLabel = (version: number): string => t("page.version", { version: formatNumber(version) });

/** The newest version's summary; the Host lists them oldest first. */
const latest = (page: PageArtifact): PageVersionSummary | undefined => page.versions.at(-1);

/** The card's second line: "Web page · Version 3 · 5 min ago". */
export function pageSubtitle(page: PageArtifact, now: number = Date.now()): string {
  const changed = latest(page);
  const parts = [t("page.kind"), versionLabel(page.version)];
  if (changed !== undefined) parts.push(formatAgo(changed.createdAt, now));
  return parts.join(" · ");
}

/** One line of the versions menu: the version, then its note when the Bot left one. */
export function versionLine(summary: PageVersionSummary, now: number = Date.now()): { title: string; description: string } {
  const when = formatAgo(summary.createdAt, now);
  return {
    title: versionLabel(summary.version),
    description: summary.note === undefined || summary.note === "" ? when : `${summary.note} · ${when}`,
  };
}

/** The versions, newest first, as the card's menu lists them. */
export const versionsNewestFirst = (page: PageArtifact): PageVersionSummary[] => [...page.versions].reverse();
