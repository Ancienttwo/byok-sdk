import { formatDate, formatNumber, t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import type { BrowserStep, DesktopStep, RunFailureCode } from "../../../../src/effects/protocol.ts";
import type { CardItem, CardPhase, CardSubject, StepTarget, StepTargets, WatchSubject } from "../../../../src/host/conversation/view.ts";
import type { ThreadReason } from "../../../../src/host/threads/project.ts";

/**
 * The words of external operations (ADR-058, DESIGN.md §26): a card's title and phase, each step of a draft, a run's
 * stop reason, and the refusals of the card commands. The Host gives the subject parsed; this file only
 * words it.
 */

/** Each phase's glyph; the glyph is never read alone, the phase's words follow it. */
const PHASE_GLYPHS: Readonly<Record<CardPhase, string>> = {
  pending: "!",
  rejected: "○",
  expired: "○",
  starting: "◐",
  queued: "○",
  running: "◐",
  succeeded: "✓",
  failed: "✕",
  cancelled: "○",
  unknown: "?",
};

/** The card's title: what it does, in one line. */
export function cardTitle(subject: CardSubject): string {
  switch (subject.kind) {
    case "browser":
      return t("effects.card.title.browser");
    case "desktop":
      return t("effects.card.title.desktop", { app: subject.draft.app });
    case "watch":
      return t(`effects.card.title.${subject.action}`);
    case "secret":
      return t("effects.card.title.secret");
    case "other":
      return t("effects.card.title.other", { action: subject.action });
  }
}

/** Whether a phase is past the owner's decision and the run: nothing more will happen to the card. */
export const settledPhase = (phase: CardPhase): boolean =>
  phase !== "pending" && phase !== "starting" && phase !== "queued" && phase !== "running";

/** A browser or desktop run that settled but stopped on a step: the card succeeded, the run did not finish. */
const stoppedOnStep = (card: Pick<CardItem, "phase" | "run">): boolean =>
  card.phase === "succeeded" && card.run !== undefined && card.run.outcome !== "completed";

/** A run the device itself refused after the owner confirmed: a retry fails the same way, so the card says so. */
export const deviceDenied = (card: Pick<CardItem, "phase" | "run">): boolean =>
  stoppedOnStep(card) && card.run?.outcome === "device_denied";

/**
 * A run macOS stopped because this app may not control the computer yet (ADR-058 D7): the card offers to open the
 * Accessibility pane, where the app is already listed.
 */
export const needsPermission = (card: Pick<CardItem, "phase" | "run">): boolean =>
  stoppedOnStep(card) && card.run?.outcome === "needs_permission";

/** The card's glyph; a run that stopped on a step takes the failure glyph, never the done one. */
export const phaseGlyph = (card: Pick<CardItem, "phase" | "run">): string =>
  stoppedOnStep(card) ? PHASE_GLYPHS.failed : PHASE_GLYPHS[card.phase];

/** A settled browser or desktop run that stopped on a step reads as stopped, not done; a device refusal names the device. */
export function phaseText(card: Pick<CardItem, "phase" | "run" | "subject" | "runEnd">): string {
  if (stoppedOnStep(card)) return t(deviceDenied(card) ? "effects.phase.deviceDenied" : "effects.phase.stopped");
  if (card.phase === "queued") return t(card.subject.kind === "desktop" ? "effects.phase.queuedDesktop" : "effects.phase.queuedBrowser");
  if (card.phase === "unknown") return t(card.runEnd === "cancelled" ? "effects.phase.stoppedByYou" : "effects.phase.unknown");
  return t(`effects.phase.${card.phase}`);
}

/** Element roles the steps name in words, by the role both backends print (ARIA for browsers, agent-desktop's for apps). */
const TARGET_ROLES: Readonly<Record<string, string>> = {
  button: "button",
  link: "link",
  textbox: "field",
  textfield: "field",
  searchbox: "field",
  textarea: "field",
  combobox: "list",
  listbox: "list",
  popupbutton: "list",
  checkbox: "checkbox",
  radio: "radio",
  radiobutton: "radio",
  tab: "tab",
  menuitem: "menuItem",
  option: "option",
  listitem: "option",
};

/** The longest element name a step shows; a longer one ends in an ellipsis. */
const TARGET_NAME_MAX = 40;

/**
 * The element a step acts on, in words: its role and name as the card's `basedOn` observation showed them (#2838). A
 * ref the observation did not show reads as "an element"; the ref itself is never shown.
 */
export function targetText(target: StepTarget | undefined): string {
  const roleKey = target ? TARGET_ROLES[target.role.toLowerCase().replace(/[^a-z]/g, "")] : undefined;
  const role = roleKey === undefined ? undefined : t(`effects.target.role.${roleKey}`);
  const name = target?.name === undefined
    ? undefined
    : [...target.name].length > TARGET_NAME_MAX ? `${[...target.name].slice(0, TARGET_NAME_MAX - 1).join("").trimEnd()}…` : target.name;
  if (name !== undefined) return role === undefined ? t("effects.target.name", { name }) : t("effects.target.roleName", { role, name });
  return role === undefined ? t("effects.target.unknown") : t("effects.target.unnamed", { role });
}

/** One browser step in words; `targets` names the elements it acts on. Typed text is shown as written. */
export function browserStepText(step: BrowserStep, targets: StepTargets): string {
  switch (step.op) {
    case "open":
      return t("effects.step.open", { url: step.url });
    case "click":
      return t("effects.step.click", { target: targetText(targets[step.ref]) });
    case "fill":
      return t("effects.step.fill", { text: step.text, target: targetText(targets[step.ref]) });
    case "press":
      return t("effects.step.press", { key: step.key });
    case "select":
      return t("effects.step.select", { value: step.value, target: targetText(targets[step.ref]) });
    case "scroll":
      return t(`effects.step.scroll.${step.direction}`);
    case "wait":
      return t("effects.step.wait", { seconds: formatNumber(step.ms / 1000, { maximumFractionDigits: 1 }) });
    case "back":
      return t("effects.step.back");
    case "observe":
      return t("effects.step.observePage");
  }
}

/** One desktop step in words; `targets` names the elements it acts on. */
export function desktopStepText(step: DesktopStep, app: string, targets: StepTargets): string {
  switch (step.op) {
    case "focus":
      return t("effects.step.focus", { app });
    case "click":
      return t("effects.step.click", { target: targetText(targets[step.ref]) });
    case "type":
      return t("effects.step.type", { text: step.text });
    case "press":
      return t("effects.step.press", { key: step.chord });
    case "scroll":
      return t(`effects.step.scroll.${step.direction}`);
    case "wait":
      return t("effects.step.wait", { seconds: formatNumber(step.ms / 1000, { maximumFractionDigits: 1 }) });
    case "observe":
      return t("effects.step.observeWindow");
  }
}

/** The words of step `index` of a card's draft; a step the draft lacks reads as its op. */
export function stepText(subject: CardSubject, index: number, op: string): string {
  if (subject.kind === "browser") {
    const step = subject.draft.steps[index];
    if (step !== undefined) return browserStepText(step, subject.targets);
  }
  if (subject.kind === "desktop") {
    const step = subject.draft.steps[index];
    if (step !== undefined) return desktopStepText(step, subject.draft.app, subject.targets);
  }
  return op;
}

/** Why a run stopped on a step (the runner's failure code). */
export const failureCodeText = (code: RunFailureCode): string => t(`effects.failure.${code}`);

/** Where the card's run starts (ADR-058 D2 `basedOn`): a browser run starts on a blank page, a desktop run on the app's window. */
export const startText = (kind: "browser" | "desktop", basedOn: string): string =>
  t(`effects.card.${basedOn === "fresh" ? "startFresh" : "continues"}.${kind}`);

/** A watch condition in words (ADR-059 D9). */
export function conditionText(subject: WatchSubject): string {
  const condition = subject.config.condition;
  const unit = subject.source?.unit ? ` ${subject.source.unit}` : "";
  switch (condition.op) {
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return t(`effects.watch.condition.${condition.op}`, { value: `${formatNumber(condition.value)}${unit}` });
    case "crosses":
      return t(`effects.watch.condition.crosses.${condition.direction}`, { value: `${formatNumber(condition.value)}${unit}` });
    case "changes":
      return t("effects.watch.condition.changes", { delta: `${formatNumber(condition.minDelta)}${unit}` });
    case "pctMove":
      return t(`effects.watch.condition.pctMove.${condition.window}`, { pct: formatNumber(condition.pct) });
  }
}

/** How often a watch checks: an interval, once the source publishes, or on each push (ADR-063 push sources). */
export function everyText(subject: WatchSubject): string {
  const every = subject.config.every;
  if (every === undefined) return t("effects.watch.everyPush");
  return every === "release" ? t("effects.watch.everyRelease") : t("effects.watch.every", { interval: every });
}

/** When a watch checks: the source's sessions, or a local window inside them. A push watch has no window. */
export function windowText(subject: WatchSubject): string | undefined {
  const window = subject.config.window;
  if (window === undefined) return undefined;
  return window === "source" ? t("effects.watch.windowSource") : t("effects.watch.window", { from: window.from, to: window.to });
}

/** The source and its parameters, `fx-rate (base EUR, quote USD)`. */
export function sourceText(subject: WatchSubject): string {
  const params = Object.entries(subject.config.source.params).map(([name, value]) => `${name} ${String(value)}`).join(", ");
  const name = subject.source?.label ?? subject.config.source.id;
  return params === "" ? name : `${name} (${params})`;
}

/** The thread status words of a running card (ADR-058 D3), for `copy.ts`'s reason text. */
export function actionReasonText(reason: Extract<ThreadReason, { kind: "action" }>): string {
  if (reason.queued) return t(reason.subject === "desktop" ? "effects.phase.queuedDesktop" : "effects.phase.queuedBrowser");
  return t(`effects.reason.${reason.subject}`, { target: reason.target });
}

/** The leading code of a card command's refusal (`card_expired: ...`), which the Host answers as `invalid_params`. */
const CARD_REFUSALS = ["card_not_found", "card_expired", "card_decided", "card_not_running"] as const;

export function cardErrorText(error: { readonly code: string; readonly message: string }): string {
  const code = error.code === "invalid_params" ? /^([a-z_]+): /.exec(error.message)?.[1] : undefined;
  return code !== undefined && (CARD_REFUSALS as readonly string[]).includes(code) ? t(`effects.refusal.${code}`) : errorText(error.code);
}

export const expiresText = (at: number): string => t("effects.card.expires", { at: formatDate(at) });
