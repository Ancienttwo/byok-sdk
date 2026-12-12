import { openUrl } from "nsh";
import brand from "../../brand.config.ts";

/**
 * UI-layer validation of an external URL against the desktop app's `https:` + exact origin allowlist.
 * Per #2457 Decision D-O3 (2026-11-25): `nsh.json` enforces `openUrl.schemes: ["https"]` at the NSH
 * capability layer and `links.ts` enforces exact `brand.externalOrigins` validation as the single
 * TSX external-link gate (no Rust link broker).
 */
export function parseAllowedExternalUrl(
  target: string,
  allowedOrigins: readonly string[],
): string | null {
  if (!URL.canParse(target)) {
    return null;
  }
  const url = new URL(target);
  if (url.protocol !== "https:" || !allowedOrigins.includes(url.origin)) {
    return null;
  }
  return url.href;
}

/**
 * UI-layer external link handler permitting only `https:` URLs whose origin appears in `allowedOrigins`
 * (default `brand.externalOrigins`) before invoking NSH `openUrl`.
 */
export async function openAllowedExternalUrl(
  target: string,
  allowedOrigins: readonly string[] = brand.externalOrigins,
): Promise<boolean> {
  const allowed = parseAllowedExternalUrl(target, allowedOrigins);
  if (allowed === null) {
    return false;
  }
  const result = await openUrl(allowed);
  return result.opened;
}

/**
 * The address row's Open in default browser (ADR-0073 D5): the page the person is looking at, by their own press, in
 * the system's default browser. Any `https:` page passes: the person sees the address and the page before pressing, so
 * the origin list, which guards links the model wrote, does not apply. Nothing else calls it.
 */
export async function openShownPageInDefaultBrowser(target: string): Promise<boolean> {
  if (!URL.canParse(target) || new URL(target).protocol !== "https:") return false;
  return (await openUrl(new URL(target).href)).opened;
}

/**
 * The same gate for a saved file's own page, whose host depends on the owner's account (a company's
 * `acme.feishu.cn`, a work OneDrive on `acme-my.sharepoint.com`): `https:` and a host that is one of `domains` or under one.
 */
export async function openExternalUrlOnDomains(target: string, domains: readonly string[]): Promise<boolean> {
  if (!URL.canParse(target)) return false;
  const url = new URL(target);
  const allowed = url.protocol === "https:" && domains.some((domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  return allowed ? await openAllowedExternalUrl(url.href, [url.origin]) : false;
}
