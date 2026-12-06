/** Draft-only checks shared by Host staging and the runner, after the closed schema has checked the draft. */
import { BASED_ON_FRESH, BROWSER_RUN, DESKTOP_RUN, type BrowserRunDraft, type BrowserStep, type DesktopRunDraft,
  type DesktopStep, type EffectAction } from './protocol.ts';

export const FRESH_OP = { [BROWSER_RUN]: 'open', [DESKTOP_RUN]: 'observe' } as const;

interface DraftProblem { readonly index: number; readonly message: string }

function validateFirstOp(action: EffectAction, draft: BrowserRunDraft | DesktopRunDraft): DraftProblem | undefined {
  const required = FRESH_OP[action];
  if (draft.basedOn === BASED_ON_FRESH && draft.steps[0]!.op !== required) {
    return { index: 0, message: `a fresh card starts with ${required}` };
  }
}

const BROWSER_REF = /^e[1-9][0-9]{0,8}$/;
/** `@<snapshot_id>:e<N>`, as agent-desktop prints and validates it (crates/core/src/refs/ref_token.rs). */
export const DESKTOP_REF = /^@[A-Za-z0-9_-]{3,64}:e[1-9][0-9]{0,9}$/;
/** A bundle id (`com.apple.TextEdit`) or executable name (`notepad.exe`), excluding option-shaped values. */
const APP = /^[A-Za-z0-9][A-Za-z0-9 ._+-]*$/;

export function browserRef(step: BrowserStep): string | undefined {
  return step.op === 'click' || step.op === 'fill' || step.op === 'select' ? step.ref : undefined;
}

export function desktopRef(step: DesktopStep): string | undefined {
  return step.op === 'click' ? step.ref : undefined;
}

/** A canonical `https://host[:port]` origin, as the URL parser serialises it. */
function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

function openTargetProblem(url: string, origins: readonly string[]): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'open needs an absolute https URL';
  }
  if (parsed.protocol !== 'https:') return 'open needs an https URL';
  if (parsed.username !== '' || parsed.password !== '') return 'open URLs carry no credentials';
  if (!origins.includes(parsed.origin)) return `open goes to ${parsed.origin}, which is not in origins`;
}

export function validateBrowserDraft(draft: BrowserRunDraft): DraftProblem | undefined {
  const first = validateFirstOp(BROWSER_RUN, draft);
  if (first !== undefined) return first;
  if (draft.origins.some(origin => !isCanonicalHttpsOrigin(origin))) {
    return { index: 0, message: 'every origin must be a canonical https://host[:port] origin' };
  }
  for (const [index, step] of draft.steps.entries()) {
    if (step.op === 'open') {
      const problem = openTargetProblem(step.url, draft.origins);
      if (problem !== undefined) return { index, message: problem };
    }
    const ref = browserRef(step);
    if (ref !== undefined && !BROWSER_REF.test(ref)) return { index, message: 'a browser ref looks like e12' };
  }
}

export function validateDesktopDraft(draft: DesktopRunDraft): DraftProblem | undefined {
  const first = validateFirstOp(DESKTOP_RUN, draft);
  if (first !== undefined) return first;
  if (!APP.test(draft.app)) return { index: 0, message: 'app must be a bundle id or an executable name' };
  for (const [index, step] of draft.steps.entries()) {
    const ref = desktopRef(step);
    if (ref !== undefined && !DESKTOP_REF.test(ref)) return { index, message: 'a desktop ref looks like @s8f3k2p9:e1' };
  }
}
