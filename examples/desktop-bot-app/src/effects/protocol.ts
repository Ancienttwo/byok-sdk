/**
 * The external-effect contract (ADR-058 D2, D5, D8), shared by the Host's connector (`src/host/effects/`) and the
 * `byok-effects-runner` role (`src/effects/runner/`). It holds no I/O: the closed draft schemas the Host offers to K8,
 * their parsed types, the bounds, and the JSON-lines wire between the Host and one runner process.
 *
 * One source of truth: the draft schema here is what the model fills, the owner confirms and the runner executes. The
 * runner builds every tool argument itself, so nothing in a draft names a session, namespace, profile, cookie, file,
 * tab or tool.
 */
import type { ResultSchema } from '@byok-sdk/protocol';
import { z } from 'zod';

/** The two `confirmable_action` branches of this ADR's browser and desktop actions. */
export const BROWSER_RUN = 'browser_run';
export const DESKTOP_RUN = 'desktop_run';
export type EffectAction = typeof BROWSER_RUN | typeof DESKTOP_RUN;

/** The argv command under which the Host executable re-enters as the effects runner (ADR-058 D5). */
export const EFFECTS_RUNNER_COMMAND = 'byok-effects-runner';

/** `basedOn` when a card starts from nothing: the first step is `open` (browser) or `observe` (desktop). */
export const BASED_ON_FRESH = 'fresh';

export const STEPS_MAX = 12;
export const ORIGINS_MAX = 4;
export const ORIGIN_MAX_LENGTH = 80;
export const URL_MAX_LENGTH = 180;
export const TEXT_MAX_LENGTH = 150;
export const WAIT_MS_MAX = 10_000;
/**
 * A ref as the backend prints it, for example `e12` (browser) or `@s8f3k2p9:e1` (desktop). agent-desktop 1.4.0 names a
 * snapshot `s` plus up to 13 base-36 digits and an element up to 10 digits, so its longest ref is 27 characters.
 */
export const REF_MAX_LENGTH = 32;
export const SELECT_VALUE_MAX_LENGTH = 100;
export const APP_MAX_LENGTH = 100;
/** An observation id the runner assigns (`obs-` and 16 hex digits). */
export const OBSERVATION_ID_MAX_LENGTH = 32;

/** Observation text the runner returns: per step, and for the whole run (ADR-058 D5). */
export const OBSERVATION_STEP_MAX_BYTES = 4_096;
export const OBSERVATION_RUN_MAX_BYTES = 16_384;

/** The canonical screenshot (ADR-058 D8). */
export const SHOT_MAX_WIDTH = 1280;
export const SHOT_MAX_HEIGHT = 800;
export const SHOT_MAX_BYTES = 2 * 1024 * 1024;

/** A session ends this long after its last card settled (ADR-058 D5). */
export const SESSION_IDLE_MS = 10 * 60_000;
/**
 * The run deadline of both branches (`ConfirmableSpec.runDeadlineMs`). It counts from the claim, so it covers the wait
 * behind an earlier card of the same session (one browser card per Bot, one desktop card per Host) and the run itself.
 */
export const EFFECT_RUN_DEADLINE_MS = 15 * 60_000;
/** One run's own budget inside the runner, from its first step. A run over it stops with `run_budget`. */
export const RUN_BUDGET_MS = 5 * 60_000;

export const BROWSER_KEYS = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
  'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const;
/** Platform-neutral chords; the runner maps `select_all` and `undo` to Cmd on macOS and Ctrl on Windows. No clipboard chord. */
export const DESKTOP_CHORDS = ['enter', 'tab', 'shift+tab', 'escape', 'backspace', 'delete', 'space', 'up', 'down', 'left',
  'right', 'home', 'end', 'page_up', 'page_down', 'select_all', 'undo'] as const;
export const SCROLL_DIRECTIONS = ['up', 'down', 'left', 'right'] as const;

export type BrowserKey = typeof BROWSER_KEYS[number];
export type DesktopChord = typeof DESKTOP_CHORDS[number];
export type ScrollDirection = typeof SCROLL_DIRECTIONS[number];

export type BrowserStep =
  | { readonly op: 'open'; readonly url: string }
  | { readonly op: 'click'; readonly ref: string }
  | { readonly op: 'fill'; readonly ref: string; readonly text: string }
  | { readonly op: 'press'; readonly key: BrowserKey }
  | { readonly op: 'select'; readonly ref: string; readonly value: string }
  | { readonly op: 'scroll'; readonly direction: ScrollDirection }
  | { readonly op: 'wait'; readonly ms: number }
  | { readonly op: 'back' }
  | { readonly op: 'observe' };

export type DesktopStep =
  | { readonly op: 'focus' }
  | { readonly op: 'click'; readonly ref: string }
  | { readonly op: 'type'; readonly text: string }
  | { readonly op: 'press'; readonly chord: DesktopChord }
  | { readonly op: 'scroll'; readonly direction: ScrollDirection }
  | { readonly op: 'wait'; readonly ms: number }
  | { readonly op: 'observe' };

export interface BrowserRunDraft {
  readonly basedOn: string;
  readonly origins: readonly string[];
  readonly steps: readonly BrowserStep[];
}
export interface DesktopRunDraft {
  readonly basedOn: string;
  readonly app: string;
  readonly steps: readonly DesktopStep[];
}

const str = (maxLength: number, description?: string): ResultSchema =>
  ({ type: 'string', minLength: 1, maxLength, ...(description ? { description } : {}) });
const step = (op: string, fields: Record<string, ResultSchema> = {}): ResultSchema => ({
  type: 'object', additionalProperties: false, required: ['op', ...Object.keys(fields)],
  properties: { op: { const: op }, ...fields },
});
const ref = str(REF_MAX_LENGTH);
const wait = step('wait', { ms: { type: 'integer', minimum: 0, maximum: WAIT_MS_MAX } });
const scroll = step('scroll', { direction: { enum: SCROLL_DIRECTIONS } });
const basedOn = (choices: readonly string[]): ResultSchema => ({ enum: choices });

/**
 * The closed `browser_run` draft. `basedOn` is the enum the Host gives each Bot at freeze (K8 `draftChoices`): the
 * Bot's latest browser observation id and `fresh`, or only `fresh`. The static schema carries only `fresh`.
 */
export function browserRunDraft(basedOnChoices: readonly string[] = [BASED_ON_FRESH]): ResultSchema {
  return {
    type: 'object', additionalProperties: false, required: ['basedOn', 'origins', 'steps'],
    properties: {
      basedOn: basedOn(basedOnChoices),
      origins: { type: 'array', minItems: 1, maxItems: ORIGINS_MAX, items: str(ORIGIN_MAX_LENGTH, 'https origin') },
      steps: { type: 'array', minItems: 1, maxItems: STEPS_MAX, items: { oneOf: [
        step('open', { url: str(URL_MAX_LENGTH) }),
        step('click', { ref }),
        step('fill', { ref, text: { type: 'string', maxLength: TEXT_MAX_LENGTH } }),
        step('press', { key: { enum: BROWSER_KEYS } }),
        step('select', { ref, value: str(SELECT_VALUE_MAX_LENGTH) }),
        scroll, wait, step('back'), step('observe'),
      ] } },
    },
  };
}

/** The closed `desktop_run` draft; `basedOn` as in {@link browserRunDraft}, from the Host's one desktop session. */
export function desktopRunDraft(basedOnChoices: readonly string[] = [BASED_ON_FRESH]): ResultSchema {
  return {
    type: 'object', additionalProperties: false, required: ['basedOn', 'app', 'steps'],
    properties: {
      basedOn: basedOn(basedOnChoices),
      app: str(APP_MAX_LENGTH, 'the application name, as the system shows it, for example Notes'),
      steps: { type: 'array', minItems: 1, maxItems: STEPS_MAX, items: { oneOf: [
        step('focus'), step('click', { ref }), step('type', { text: str(TEXT_MAX_LENGTH) }),
        step('press', { chord: { enum: DESKTOP_CHORDS } }), scroll, wait, step('observe'),
      ] } },
    },
  };
}

// ---- Runner wire: one JSON object per line on the runner's stdin (Host -> runner) and stdout (runner -> Host). ----

/** A browser session's fixed configuration. The Host derives every field from the botId and its own layout (ADR-058 D6). */
export interface BrowserSessionConfig {
  readonly backend: 'agent-browser';
  /** Absolute path of the registered native `agent-browser` executable (Windows: the `.exe`, never an npm `.cmd` shim). */
  readonly executable: string;
  /** Absolute path of the registered Chrome for Testing executable. */
  readonly chromeExecutable: string;
  /**
   * `b` and the first 16 hex digits of sha256(botId): the agent-browser session and namespace. A hash, not the botId
   * itself, so the daemon socket path below fits the platform limit whatever the botId's length.
   */
  readonly session: string;
  /** `<hostStorageRoot>/host/effects/browser/bot-<botId>/profile`: one profile per Bot, deleted with the Bot. */
  readonly profileDir: string;
  /** `<hostStorageRoot>/host/effects/browser/bot-<botId>/run`: HOME, the config file and the cwd of the backend. */
  readonly stateDir: string;
  /**
   * The backend's socket dir and TMPDIR. A unix socket path must fit in 104 bytes on macOS (108 on Linux), and both the
   * agent-browser daemon socket and Chrome's singleton socket live here, so on POSIX it is a short private directory:
   * `/tmp/byok-<uid>-<8 hex of the Host storage root>/<session>`, mode 0700, owned by the user, never a symlink
   * (`ensurePrivateDir`). On Windows (named pipes, no such limit) it is `<stateDir>/rt`.
   */
  readonly runtimeDir: string;
}
export interface DesktopSessionConfig {
  readonly backend: 'agent-desktop';
  readonly executable: string;
  /** `<hostStorageRoot>/host/effects/desktop/run`. */
  readonly stateDir: string;
}
export type SessionConfig = BrowserSessionConfig | DesktopSessionConfig;

export type HostToRunner =
  /** The first line: the runner starts the backend, checks `tools/list` and answers `ready` or `refused`. */
  | { readonly type: 'open'; readonly config: SessionConfig }
  /**
   * One confirmed card. `latestObservation` is the Host's view of the session's latest observation id; the runner keeps
   * its own and is the authority: `basedOn` other than its latest (or `fresh`) fails the whole run as `stale_observation`.
   */
  | { readonly type: 'run'; readonly runId: string; readonly action: 'browser_run'; readonly draft: BrowserRunDraft }
  | { readonly type: 'run'; readonly runId: string; readonly action: 'desktop_run'; readonly draft: DesktopRunDraft }
  /** Stop the run before its next step; the runner reports it as `aborted`. */
  | { readonly type: 'abort'; readonly runId: string }
  /** End the session: close the backend session explicitly, then exit (the Host kills the process group after). */
  | { readonly type: 'close' };

export const RUN_FAILURE_CODES = ['stale_observation', 'invalid_draft', 'origin_not_allowed', 'ref_unknown', 'tool_failed',
  'aborted', 'run_budget', 'device_denied', 'needs_permission'] as const;
export type RunFailureCode = typeof RUN_FAILURE_CODES[number];

export interface StepLog {
  readonly index: number;
  readonly op: string;
  readonly ok: boolean;
  readonly code?: RunFailureCode;
  /** At most 512 bytes, written by the runner, never raw tool output. */
  readonly message?: string;
  /** The observation taken after this step, when there is one. */
  readonly observationId?: string;
}

export interface RunReport {
  readonly runId: string;
  /** `completed` when every step ran; otherwise the first failing step's code. `stale_observation` runs no step. */
  readonly outcome: 'completed' | RunFailureCode;
  readonly steps: readonly StepLog[];
  /** The session's latest observation id after the run, or null when it has none (the next card must be `fresh`). */
  readonly latestObservation: string | null;
  /** Observation text by step: page snapshot (browser) or accessibility tree (desktop). Bounded as above. */
  readonly observations: readonly { readonly step: number; readonly text: string; readonly truncated: boolean }[];
  /** Canonical PNGs by step, base64. A step whose screenshot was dropped has no entry. */
  readonly shots: readonly { readonly step: number; readonly png: string; readonly width: number; readonly height: number }[];
}

export type RunnerToHost =
  | { readonly type: 'ready'; readonly backend: string; readonly backendVersion: string }
  /** The backend failed to start, or `tools/list` lacks a tool the runner needs (version mismatch). The runner exits. */
  | { readonly type: 'refused'; readonly code: 'backend_failed' | 'tools_mismatch'; readonly message: string }
  | { readonly type: 'report'; readonly report: RunReport };

const runFailureCode = z.enum(RUN_FAILURE_CODES);
export const runReportSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  outcome: z.union([z.literal('completed'), runFailureCode]),
  steps: z.array(z.strictObject({
    index: z.number().int().min(0).max(STEPS_MAX - 1),
    op: z.string().min(1).max(16),
    ok: z.boolean(),
    code: runFailureCode.optional(),
    message: z.string().max(512).optional(),
    observationId: z.string().min(1).max(OBSERVATION_ID_MAX_LENGTH).optional(),
  })).max(STEPS_MAX),
  latestObservation: z.string().min(1).max(OBSERVATION_ID_MAX_LENGTH).nullable(),
  observations: z.array(z.strictObject({
    step: z.number().int().min(0).max(STEPS_MAX - 1),
    text: z.string(),
    truncated: z.boolean(),
  })).max(STEPS_MAX),
  shots: z.array(z.strictObject({
    step: z.number().int().min(0).max(STEPS_MAX - 1),
    // base64 of at most SHOT_MAX_BYTES.
    png: z.string().max(Math.ceil(SHOT_MAX_BYTES / 3) * 4),
    width: z.number().int().min(1).max(SHOT_MAX_WIDTH),
    height: z.number().int().min(1).max(SHOT_MAX_HEIGHT),
  })).max(STEPS_MAX),
});
export const runnerToHostSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), backend: z.string().max(64), backendVersion: z.string().max(64) }),
  z.strictObject({ type: z.literal('refused'), code: z.enum(['backend_failed', 'tools_mismatch']), message: z.string().max(1024) }),
  z.strictObject({ type: z.literal('report'), report: runReportSchema }),
]);

/** The longest stdout line the Host accepts from a runner: twelve base64 shots plus text and framing. */
export const RUNNER_LINE_MAX_BYTES = STEPS_MAX * (Math.ceil(SHOT_MAX_BYTES / 3) * 4) + 256 * 1024;
