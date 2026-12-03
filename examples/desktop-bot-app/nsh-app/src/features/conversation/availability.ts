import type { ModelChoice } from "../../../../src/host/conversation/catalog.ts";
import type { RuntimeView } from "../../../../src/host/settings/types.ts";
import { runtimeStatus, runtimeStatusMeta, type RuntimeStatusKey, type RuntimeStatusMeta } from "../settings/runtimeStatus.ts";

/**
 * The statuses that take a new Bot or a re-pointed one (#2546; Bot sheet #2699): a runtime that is present, not
 * version-blocked and not signed out. A sign-out shows greyed out with its guidance until the user signs in and checks
 * again; a missing runtime, a failed or timed-out check and a blocked version take none either. First run disables the
 * same set.
 */
const SELECTABLE: ReadonlySet<RuntimeStatusKey> = new Set(["signed-in", "untested-version", "not-checked"]);

export interface ChoiceAvailability {
  /** Null for a keys-profile choice whose runtime is present at an allowed version: it has no status to report. */
  readonly status: RuntimeStatusMeta | null;
  readonly selectable: boolean;
}

/**
 * A choice's availability from the latest `settings.device` read, in the one runtime status vocabulary. A runtime the
 * read does not report (no read yet, or the Host did not detect it) is not checked and takes no Bot. A keys-profile
 * choice runs on its profile, not the standalone Pi login, so only the runtime's presence and version decide it.
 */
export function choiceAvailability(choice: ModelChoice, runtimes: readonly RuntimeView[] | undefined): ChoiceAvailability {
  const runtime = runtimes?.find((view) => view.id === choice.runtime);
  if (runtime === undefined) {
    return { status: runtimeStatusMeta("not-checked"), selectable: false };
  }
  if (choice.keyProfile) {
    const { authPresent: _login, ...presence } = runtime;
    const status = runtimeStatus(presence);
    return status.key === "not-checked" ? { status: null, selectable: true } : { status, selectable: SELECTABLE.has(status.key) };
  }
  const status = runtimeStatus(runtime);
  return { status, selectable: SELECTABLE.has(status.key) };
}
