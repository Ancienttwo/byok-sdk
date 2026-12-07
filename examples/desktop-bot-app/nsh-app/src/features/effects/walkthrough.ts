import type {
  BrowserKey,
  BrowserStep,
  DesktopChord,
  DesktopStep,
  RunFailureCode,
  ScrollDirection,
} from "../../../../src/effects/protocol.ts";
import type { CardItem, EffectRunView, EffectStepView } from "../../../../src/host/conversation/view.ts";
import { cardTitle, failureCodeText, phaseGlyph, phaseText, stepText } from "./copy.ts";

/** A browser or desktop effect confirmation card shown in Preview. */
export type EffectCard = CardItem & {
  readonly subject: Extract<CardItem["subject"], { kind: "browser" | "desktop" }>;
};

export type WalkthroughStepStatus = "done" | "failed" | "unrun";

/** Single semantic category of one step node (never a compound/mixed operation). */
export type WalkthroughActionCategory = "navigate" | "interact" | "scroll" | "wait" | "observe";

interface WalkthroughStepNodeBase {
  readonly index: number;
  readonly status: WalkthroughStepStatus;
  readonly glyph: "✓" | "✕" | "○";
  readonly text: string;
  readonly failureCode?: RunFailureCode;
  readonly failureText?: string;
  readonly shot?: string;
  readonly category: WalkthroughActionCategory;
}

export interface BrowserWalkthroughStepNode extends WalkthroughStepNodeBase {
  readonly kind: "browser";
  readonly step: BrowserStep;
  readonly op: BrowserStep["op"];
}

export interface DesktopWalkthroughStepNode extends WalkthroughStepNodeBase {
  readonly kind: "desktop";
  readonly app: string;
  readonly step: DesktopStep;
  readonly op: DesktopStep["op"];
}

/**
 * Single-node single-semantic walkthrough step: strictly one browser op OR one desktop op,
 * never a mixed or compound node.
 */
export type WalkthroughStepNode = BrowserWalkthroughStepNode | DesktopWalkthroughStepNode;

export interface WalkthroughModel {
  readonly cardId: string;
  readonly kind: "browser" | "desktop";
  readonly app?: string;
  readonly title: string;
  readonly phaseGlyph: string;
  readonly phaseText: string;
  readonly outcome?: EffectRunView["outcome"];
  readonly previewUnavailable: boolean;
  readonly steps: readonly WalkthroughStepNode[];
}

export type WalkthroughTrailState = "active" | "passed" | "failed" | "unrun";

export interface WalkthroughTrailNode {
  readonly node: WalkthroughStepNode;
  readonly index: number;
  /** True for every step from 0 up to and including the active anchor step. */
  readonly inTrail: boolean;
  readonly isActive: boolean;
  readonly trailState: WalkthroughTrailState;
}

export type WalkthroughValidationCode =
  | "invalid_subject"
  | "invalid_draft"
  | "mixed_kind_step"
  | "invalid_step"
  | "invalid_run_steps"
  | "duplicate_step_index"
  | "non_contiguous_step_index"
  | "step_op_mismatch"
  | "step_after_failure";

export class WalkthroughValidationError extends Error {
  readonly code: WalkthroughValidationCode;

  constructor(code: WalkthroughValidationCode, message: string) {
    super(message);
    this.name = "WalkthroughValidationError";
    this.code = code;
  }
}

const STEPS_MAX = 12;

const BROWSER_KEYS: Readonly<Record<BrowserKey, true>> = {
  Enter: true,
  Tab: true,
  Escape: true,
  Backspace: true,
  Delete: true,
  Space: true,
  ArrowUp: true,
  ArrowDown: true,
  ArrowLeft: true,
  ArrowRight: true,
  Home: true,
  End: true,
  PageUp: true,
  PageDown: true,
};

const DESKTOP_CHORDS: Readonly<Record<DesktopChord, true>> = {
  enter: true,
  tab: true,
  "shift+tab": true,
  escape: true,
  backspace: true,
  delete: true,
  space: true,
  up: true,
  down: true,
  left: true,
  right: true,
  home: true,
  end: true,
  page_up: true,
  page_down: true,
  select_all: true,
  undo: true,
};

const SCROLL_DIRECTIONS: Readonly<Record<ScrollDirection, true>> = {
  up: true,
  down: true,
  left: true,
  right: true,
};

const RUN_FAILURE_CODES: Readonly<Record<RunFailureCode, true>> = {
  stale_observation: true,
  invalid_draft: true,
  origin_not_allowed: true,
  ref_unknown: true,
  tool_failed: true,
  aborted: true,
  run_budget: true,
  device_denied: true,
  needs_permission: true,
};

const BROWSER_ONLY_OPS = new Set<string>(["open", "fill", "select", "back"]);
const DESKTOP_ONLY_OPS = new Set<string>(["focus", "type"]);
const BROWSER_KEY_SET = new Set<string>(Object.keys(BROWSER_KEYS));
const DESKTOP_CHORD_SET = new Set<string>(Object.keys(DESKTOP_CHORDS));
const SCROLL_DIRECTION_SET = new Set<string>(Object.keys(SCROLL_DIRECTIONS));
const RUN_FAILURE_CODE_SET = new Set<string>(Object.keys(RUN_FAILURE_CODES));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function assertExactKeys(
  record: Record<string, unknown>,
  expected: readonly string[],
  code: WalkthroughValidationCode,
  label: string,
): void {
  const keys = Object.keys(record);
  const expectedSet = new Set(expected);
  for (const key of keys) {
    if (!expectedSet.has(key)) {
      throw new WalkthroughValidationError(code, `${label} contains unexpected field "${key}".`);
    }
  }
  for (const key of expected) {
    if (!Object.hasOwn(record, key)) {
      throw new WalkthroughValidationError(code, `${label} is missing required field "${key}".`);
    }
  }
}

function assertBrowserStep(raw: unknown, index: number): BrowserStep {
  if (!isRecord(raw) || typeof raw.op !== "string") {
    throw new WalkthroughValidationError("invalid_step", `Browser step ${index} must be an object with an op.`);
  }
  if (DESKTOP_ONLY_OPS.has(raw.op) || Object.hasOwn(raw, "chord") || Object.hasOwn(raw, "app")) {
    throw new WalkthroughValidationError(
      "mixed_kind_step",
      `Browser step ${index} mixes desktop semantics (op "${raw.op}").`,
    );
  }
  const label = `Browser step ${index} (${raw.op})`;
  switch (raw.op) {
    case "open":
      assertExactKeys(raw, ["op", "url"], "invalid_step", label);
      if (!isNonEmptyString(raw.url)) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-empty url.`);
      }
      return raw as unknown as BrowserStep;
    case "click":
      assertExactKeys(raw, ["op", "ref"], "invalid_step", label);
      if (!isNonEmptyString(raw.ref)) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-empty ref.`);
      }
      return raw as unknown as BrowserStep;
    case "fill":
      assertExactKeys(raw, ["op", "ref", "text"], "invalid_step", label);
      if (!isNonEmptyString(raw.ref) || typeof raw.text !== "string") {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-empty ref and string text.`);
      }
      return raw as unknown as BrowserStep;
    case "press":
      assertExactKeys(raw, ["op", "key"], "invalid_step", label);
      if (typeof raw.key !== "string" || !BROWSER_KEY_SET.has(raw.key)) {
        throw new WalkthroughValidationError("invalid_step", `${label} has an unknown browser key.`);
      }
      return raw as unknown as BrowserStep;
    case "select":
      assertExactKeys(raw, ["op", "ref", "value"], "invalid_step", label);
      if (!isNonEmptyString(raw.ref) || !isNonEmptyString(raw.value)) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires non-empty ref and value.`);
      }
      return raw as unknown as BrowserStep;
    case "scroll":
      assertExactKeys(raw, ["op", "direction"], "invalid_step", label);
      if (typeof raw.direction !== "string" || !SCROLL_DIRECTION_SET.has(raw.direction)) {
        throw new WalkthroughValidationError("invalid_step", `${label} has an invalid scroll direction.`);
      }
      return raw as unknown as BrowserStep;
    case "wait":
      assertExactKeys(raw, ["op", "ms"], "invalid_step", label);
      if (typeof raw.ms !== "number" || !Number.isInteger(raw.ms) || raw.ms < 0) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-negative integer ms.`);
      }
      return raw as unknown as BrowserStep;
    case "back":
    case "observe":
      assertExactKeys(raw, ["op"], "invalid_step", label);
      return raw as unknown as BrowserStep;
    default:
      throw new WalkthroughValidationError("invalid_step", `Browser step ${index} has unknown op "${raw.op}".`);
  }
}

function assertDesktopStep(raw: unknown, index: number): DesktopStep {
  if (!isRecord(raw) || typeof raw.op !== "string") {
    throw new WalkthroughValidationError("invalid_step", `Desktop step ${index} must be an object with an op.`);
  }
  if (
    BROWSER_ONLY_OPS.has(raw.op) ||
    Object.hasOwn(raw, "url") ||
    Object.hasOwn(raw, "key") ||
    Object.hasOwn(raw, "value") ||
    Object.hasOwn(raw, "origins")
  ) {
    throw new WalkthroughValidationError(
      "mixed_kind_step",
      `Desktop step ${index} mixes browser semantics (op "${raw.op}").`,
    );
  }
  const label = `Desktop step ${index} (${raw.op})`;
  switch (raw.op) {
    case "focus":
    case "observe":
      assertExactKeys(raw, ["op"], "invalid_step", label);
      return raw as unknown as DesktopStep;
    case "click":
      assertExactKeys(raw, ["op", "ref"], "invalid_step", label);
      if (!isNonEmptyString(raw.ref)) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-empty ref.`);
      }
      return raw as unknown as DesktopStep;
    case "type":
      assertExactKeys(raw, ["op", "text"], "invalid_step", label);
      if (!isNonEmptyString(raw.text)) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires non-empty text.`);
      }
      return raw as unknown as DesktopStep;
    case "press":
      assertExactKeys(raw, ["op", "chord"], "invalid_step", label);
      if (typeof raw.chord !== "string" || !DESKTOP_CHORD_SET.has(raw.chord)) {
        throw new WalkthroughValidationError("invalid_step", `${label} has an unknown desktop chord.`);
      }
      return raw as unknown as DesktopStep;
    case "scroll":
      assertExactKeys(raw, ["op", "direction"], "invalid_step", label);
      if (typeof raw.direction !== "string" || !SCROLL_DIRECTION_SET.has(raw.direction)) {
        throw new WalkthroughValidationError("invalid_step", `${label} has an invalid scroll direction.`);
      }
      return raw as unknown as DesktopStep;
    case "wait":
      assertExactKeys(raw, ["op", "ms"], "invalid_step", label);
      if (typeof raw.ms !== "number" || !Number.isInteger(raw.ms) || raw.ms < 0) {
        throw new WalkthroughValidationError("invalid_step", `${label} requires a non-negative integer ms.`);
      }
      return raw as unknown as DesktopStep;
    default:
      throw new WalkthroughValidationError("invalid_step", `Desktop step ${index} has unknown op "${raw.op}".`);
  }
}

function browserStepCategory(op: BrowserStep["op"]): WalkthroughActionCategory {
  switch (op) {
    case "open":
    case "back":
      return "navigate";
    case "click":
    case "fill":
    case "press":
    case "select":
      return "interact";
    case "scroll":
      return "scroll";
    case "wait":
      return "wait";
    case "observe":
      return "observe";
  }
}

function desktopStepCategory(op: DesktopStep["op"]): WalkthroughActionCategory {
  switch (op) {
    case "focus":
      return "navigate";
    case "click":
    case "type":
    case "press":
      return "interact";
    case "scroll":
      return "scroll";
    case "wait":
      return "wait";
    case "observe":
      return "observe";
  }
}

function validateLoggedSteps(
  run: EffectRunView | undefined,
  draftOps: readonly string[],
): ReadonlyMap<number, EffectStepView> {
  const loggedByIndex = new Map<number, EffectStepView>();
  if (run === undefined) return loggedByIndex;
  if (!isRecord(run) || !Array.isArray(run.steps)) {
    throw new WalkthroughValidationError("invalid_run_steps", "Run log steps must be an array.");
  }
  let seenFailure = false;
  for (let pos = 0; pos < run.steps.length; pos += 1) {
    const entry = run.steps[pos];
    if (!isRecord(entry) || typeof entry.index !== "number" || !Number.isInteger(entry.index)) {
      throw new WalkthroughValidationError("invalid_run_steps", `Logged step at position ${pos} lacks an integer index.`);
    }
    if (entry.index < 0 || entry.index >= draftOps.length) {
      throw new WalkthroughValidationError(
        "invalid_run_steps",
        `Logged step index ${entry.index} is out of bounds for ${draftOps.length} draft steps.`,
      );
    }
    if (loggedByIndex.has(entry.index)) {
      throw new WalkthroughValidationError(
        "duplicate_step_index",
        `Logged step index ${entry.index} appears more than once.`,
      );
    }
    if (entry.index !== pos) {
      throw new WalkthroughValidationError(
        "non_contiguous_step_index",
        `Logged step indices must be contiguous from 0; expected ${pos} but found ${entry.index}.`,
      );
    }
    if (seenFailure) {
      throw new WalkthroughValidationError(
        "step_after_failure",
        `Logged step ${entry.index} ran after an earlier failed step.`,
      );
    }
    if (typeof entry.op !== "string" || entry.op !== draftOps[entry.index]) {
      throw new WalkthroughValidationError(
        "step_op_mismatch",
        `Logged step ${entry.index} op "${String(entry.op)}" does not match draft op "${draftOps[entry.index]}".`,
      );
    }
    if (typeof entry.ok !== "boolean") {
      throw new WalkthroughValidationError("invalid_run_steps", `Logged step ${entry.index} lacks boolean ok.`);
    }
    if (entry.code !== undefined && (typeof entry.code !== "string" || !RUN_FAILURE_CODE_SET.has(entry.code))) {
      throw new WalkthroughValidationError("invalid_run_steps", `Logged step ${entry.index} has unknown failure code.`);
    }
    if (entry.shot !== undefined && !isNonEmptyString(entry.shot)) {
      throw new WalkthroughValidationError("invalid_run_steps", `Logged step ${entry.index} has an invalid shot id.`);
    }
    if (!entry.ok) seenFailure = true;
    loggedByIndex.set(entry.index, entry as unknown as EffectStepView);
  }
  return loggedByIndex;
}

/**
 * Builds the pure single-node single-semantic walkthrough model for one browser or desktop effect card.
 * Fails closed on non-effect subjects, malformed drafts, mixed-kind steps, or malformed/non-contiguous step logs.
 */
export function buildWalkthrough(card: CardItem): WalkthroughModel {
  if (!isRecord(card) || !isRecord(card.subject)) {
    throw new WalkthroughValidationError("invalid_subject", "Walkthrough card requires a valid subject.");
  }
  const { subject } = card;
  if (subject.kind !== "browser" && subject.kind !== "desktop") {
    throw new WalkthroughValidationError(
      "invalid_subject",
      `Walkthrough supports only browser or desktop subjects, received "${String(subject.kind)}".`,
    );
  }
  const draft = subject.draft as unknown;
  if (!isRecord(draft)) {
    throw new WalkthroughValidationError("invalid_draft", `${subject.kind} subject draft must be an object.`);
  }
  if (!isNonEmptyString(draft.basedOn)) {
    throw new WalkthroughValidationError("invalid_draft", `${subject.kind} draft requires a non-empty basedOn.`);
  }
  if (!Array.isArray(draft.steps) || draft.steps.length === 0 || draft.steps.length > STEPS_MAX) {
    throw new WalkthroughValidationError(
      "invalid_draft",
      `${subject.kind} draft requires between 1 and ${STEPS_MAX} steps.`,
    );
  }

  if (subject.kind === "browser") {
    if (Object.hasOwn(draft, "app")) {
      throw new WalkthroughValidationError("mixed_kind_step", "Browser draft must not include desktop app field.");
    }
    assertExactKeys(draft, ["basedOn", "origins", "steps"], "invalid_draft", "Browser draft");
    if (!Array.isArray(draft.origins) || draft.origins.length === 0 || !draft.origins.every(isNonEmptyString)) {
      throw new WalkthroughValidationError("invalid_draft", "Browser draft requires at least one non-empty origin.");
    }
    const validatedSteps = draft.steps.map((raw, index) => assertBrowserStep(raw, index));
    const loggedByIndex = validateLoggedSteps(card.run, validatedSteps.map((step) => step.op));
    const nodes: BrowserWalkthroughStepNode[] = validatedSteps.map((step, index) => {
      const logged = loggedByIndex.get(index);
      const status: WalkthroughStepStatus = logged === undefined ? "unrun" : logged.ok ? "done" : "failed";
      const glyph = status === "done" ? "✓" : status === "failed" ? "✕" : "○";
      const failureCode = logged?.code;
      const failureText = failureCode === undefined ? undefined : failureCodeText(failureCode);
      const shot = logged?.shot;
      return {
        kind: "browser",
        index,
        step,
        op: step.op,
        category: browserStepCategory(step.op),
        status,
        glyph,
        text: stepText(subject, index, logged?.op ?? step.op),
        ...(failureCode === undefined ? {} : { failureCode, failureText }),
        ...(shot === undefined ? {} : { shot }),
      };
    });
    return {
      cardId: card.id,
      kind: "browser",
      title: cardTitle(subject),
      phaseGlyph: phaseGlyph(card),
      phaseText: phaseText(card),
      ...(card.run === undefined ? {} : { outcome: card.run.outcome }),
      previewUnavailable: Boolean(card.run?.previewUnavailable),
      steps: nodes,
    };
  }

  if (Object.hasOwn(draft, "origins")) {
    throw new WalkthroughValidationError("mixed_kind_step", "Desktop draft must not include browser origins field.");
  }
  assertExactKeys(draft, ["basedOn", "app", "steps"], "invalid_draft", "Desktop draft");
  if (!isNonEmptyString(draft.app)) {
    throw new WalkthroughValidationError("invalid_draft", "Desktop draft requires a non-empty app name.");
  }
  const appName = draft.app;
  const validatedSteps = draft.steps.map((raw, index) => assertDesktopStep(raw, index));
  const loggedByIndex = validateLoggedSteps(card.run, validatedSteps.map((step) => step.op));
  const nodes: DesktopWalkthroughStepNode[] = validatedSteps.map((step, index) => {
    const logged = loggedByIndex.get(index);
    const status: WalkthroughStepStatus = logged === undefined ? "unrun" : logged.ok ? "done" : "failed";
    const glyph = status === "done" ? "✓" : status === "failed" ? "✕" : "○";
    const failureCode = logged?.code;
    const failureText = failureCode === undefined ? undefined : failureCodeText(failureCode);
    const shot = logged?.shot;
    return {
      kind: "desktop",
      app: appName,
      index,
      step,
      op: step.op,
      category: desktopStepCategory(step.op),
      status,
      glyph,
      text: stepText(subject, index, logged?.op ?? step.op),
      ...(failureCode === undefined ? {} : { failureCode, failureText }),
      ...(shot === undefined ? {} : { shot }),
    };
  });
  return {
    cardId: card.id,
    kind: "desktop",
    app: appName,
    title: cardTitle(subject),
    phaseGlyph: phaseGlyph(card),
    phaseText: phaseText(card),
    ...(card.run === undefined ? {} : { outcome: card.run.outcome }),
    previewUnavailable: Boolean(card.run?.previewUnavailable),
    steps: nodes,
  };
}

/** Clamps a walkthrough step index to `0 .. total - 1` (or `0` when `total <= 0`). */
export function clampWalkthroughIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index)) return 0;
  const truncated = Math.trunc(index);
  if (truncated < 0) return 0;
  if (truncated >= total) return total - 1;
  return truncated;
}

export function canStepPrev(current: number, total: number): boolean {
  return total > 0 && clampWalkthroughIndex(current, total) > 0;
}

export function canStepNext(current: number, total: number): boolean {
  return total > 0 && clampWalkthroughIndex(current, total) < total - 1;
}

/** Bounded single-step navigation (`0 .. total - 1`). */
export function stepWalkthroughIndex(current: number, direction: "prev" | "next", total: number): number {
  if (total <= 0) return 0;
  const bounded = clampWalkthroughIndex(current, total);
  return direction === "prev" ? Math.max(0, bounded - 1) : Math.min(total - 1, bounded + 1);
}

/**
 * Derives the visited path trail for the walkthrough steps given the active step anchor.
 * Every index `<= activeIndex` is marked `inTrail: true`, distinguishing `active`, `passed`, `failed`, and `unrun`.
 */
export function walkthroughTrail(
  steps: readonly WalkthroughStepNode[],
  activeIndex: number,
): readonly WalkthroughTrailNode[] {
  if (steps.length === 0) return [];
  const active = clampWalkthroughIndex(activeIndex, steps.length);
  return steps.map((node, index) => {
    const isActive = index === active;
    const inTrail = index <= active;
    const trailState: WalkthroughTrailState = isActive
      ? "active"
      : node.status === "done"
        ? "passed"
        : node.status;
    return { node, index, inTrail, isActive, trailState };
  });
}
