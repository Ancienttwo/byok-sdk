import { z } from 'zod';
import {
  AGENT_MEMORY_START_REFUSALS,
  RUNTIME_FAILURE_CLASSES,
  RUNTIME_QUOTA_SCOPES,
  TERMINAL_INFERENCE_USAGE_MODEL_MAX_LENGTH,
  boundFailureReason,
  type AgentMemoryStartRefusal,
} from './constants.js';
import { BlobRefSchema } from './blob.js';
import {
  AgentHomeProjectionHashSchema,
  AgentHomeProjectionProfileRevisionSchema,
} from './agent-home-projection.js';
import { InputPreparationArtifactSummarySchema } from './input-preparation.js';
import { unrecognizedToken } from './open-vocabulary.js';
import { canonicalizePlainJson, type PlainJsonCheck } from './plain-json.js';
import { SealedTaskOutputSchema } from './sealed-payload.js';
import {
  AgentRefSchema,
  ClaimedExecutorSchema,
  NO_SEALED_MEMBER,
  RuntimeIdSchema,
} from './messages-conn.js';

/**
 * Hard cap (1 MiB) on a single `task.complete.document`, measured as UTF-8 byte
 * length of its canonical JSON encoding. Reject-at-boundary on both sides; never truncated.
 */
export const RESULT_DOCUMENT_MAX_BYTES = 1_048_576;

/** Outcome of {@link checkResultDocument}. */
export type ResultDocumentCheck = PlainJsonCheck;

/**
 * Single authority for whether a value is a legal `task.complete.document` and
 * for producing its canonical snapshot. Every sender must put `canonical` on the
 * wire so contextual `toJSON` or unstable getters cannot diverge after measurement.
 */
export function checkResultDocument(document: unknown): ResultDocumentCheck {
  return canonicalizePlainJson(document, RESULT_DOCUMENT_MAX_BYTES);
}

/** Maximum provider-reported prompt or completion token count retained in one terminal observation. */
export const TERMINAL_INFERENCE_USAGE_MAX_TOKENS = 1_000_000_000;
/** Maximum usage observations retained in their original order per terminal. */
export const TERMINAL_INFERENCE_USAGE_MAX_STEPS = 256;
/** Maximum device-observed elapsed duration retained in one terminal observation (seven days). */
export const TERMINAL_INFERENCE_USAGE_MAX_DURATION_MS = 604_800_000;
export const TERMINAL_INFERENCE_USAGE_PROVIDER_MAX_LENGTH = 160;
export const TERMINAL_INFERENCE_USAGE_CLIENT_VERSION_MAX_LENGTH = 128;

const TerminalInferenceUsageNumberSchema = z
  .number()
  .int()
  .safe()
  .nonnegative()
  .max(TERMINAL_INFERENCE_USAGE_MAX_TOKENS);

const TerminalInferenceUsageModelSchema = z.string().min(1).max(TERMINAL_INFERENCE_USAGE_MODEL_MAX_LENGTH);

export const TerminalInferenceUsageStepSchema = z.strictObject({
  scope: z.enum(['root', 'subagent']),
  model: TerminalInferenceUsageModelSchema.optional(),
  inputTokens: TerminalInferenceUsageNumberSchema.optional(),
  cachedInputTokens: TerminalInferenceUsageNumberSchema.optional(),
  cacheWriteInputTokens: TerminalInferenceUsageNumberSchema.optional(),
  outputTokens: TerminalInferenceUsageNumberSchema.optional(),
  reasoningTokens: TerminalInferenceUsageNumberSchema.optional(),
  totalTokens: TerminalInferenceUsageNumberSchema.optional(),
});
export type TerminalInferenceUsageStep = z.infer<typeof TerminalInferenceUsageStepSchema>;

const TerminalInferenceUsageDurationSchema = z
  .number()
  .int()
  .safe()
  .nonnegative()
  .max(TERMINAL_INFERENCE_USAGE_MAX_DURATION_MS);

/** Canonical device observation time: an ISO-8601 UTC instant with milliseconds. */
const TerminalInferenceReportedAtSchema = z
  .iso
  .datetime({ offset: true, precision: 3 })
  .refine((value) => value.endsWith('Z'), 'reportedAt must be canonical UTC (Z)');

/**
 * Bounded, non-billing usage observation associated with one terminal runtime
 * outcome. `promptTokens` and `completionTokens` reflect the runtime's last root
 * observation and are not an invoice authority.
 */
export const TerminalInferenceUsageSchema = z.object({
  /** The adapter that actually started this task, never a requested fallback. */
  runtime: RuntimeIdSchema,
  /** Omitted unless the adapter itself exposed this provider observation. */
  provider: z.string().min(1).max(TERMINAL_INFERENCE_USAGE_PROVIDER_MAX_LENGTH).optional(),
  /** Omitted unless the adapter itself exposed this model observation. */
  model: TerminalInferenceUsageModelSchema.optional(),
  /** Direct projection of the runtime's final observed input token count. */
  promptTokens: TerminalInferenceUsageNumberSchema.optional(),
  /** Direct projection of the runtime's final observed output token count. */
  completionTokens: TerminalInferenceUsageNumberSchema.optional(),
  /** Cache-read and reasoning counters from the same last root observation. */
  cachedInputTokens: TerminalInferenceUsageNumberSchema.optional(),
  reasoningTokens: TerminalInferenceUsageNumberSchema.optional(),
  stepGranularity: z.enum(['step', 'turn_aggregate']).optional(),
  steps: z.array(TerminalInferenceUsageStepSchema).max(TERMINAL_INFERENCE_USAGE_MAX_STEPS).readonly().optional(),
  stepsTruncated: z.literal(true).optional(),
  /** Device-observed elapsed duration for the started task. */
  durationMs: TerminalInferenceUsageDurationSchema.optional(),
  /** Process-immutable Local Agent release version, owned outside the protocol. */
  clientVersion: z.string().min(1).max(TERMINAL_INFERENCE_USAGE_CLIENT_VERSION_MAX_LENGTH),
  /** Device observation time, never server receipt time. */
  reportedAt: TerminalInferenceReportedAtSchema,
});
export type TerminalInferenceUsage = z.infer<typeof TerminalInferenceUsageSchema>;

/**
 * Prepared-only terminal observation bound to the frozen prepared request's
 * digest. Separate from telemetry usage because the Host checks budget rulings
 * against it; strict like every control shape.
 */
export const TerminalPreparedObservationSchema = z
  .object({
    requestDigest: InputPreparationArtifactSummarySchema.shape.requestDigest,
    initialPromptTokens: TerminalInferenceUsageNumberSchema,
    maxPromptTokens: TerminalInferenceUsageNumberSchema,
  })
  .strict()
  .refine((value) => value.maxPromptTokens >= value.initialPromptTokens, {
    message: 'maxPromptTokens must not be below initialPromptTokens',
    path: ['maxPromptTokens'],
  });
export type TerminalPreparedObservation = z.infer<typeof TerminalPreparedObservationSchema>;

/**
 * The task-free Agent-home projection that was applied when an Agent Attempt
 * started. Absent when not Agent-bound or when no projection was applied.
 */
export const TerminalAgentHomeProjectionSchema = z
  .object({
    profileRevision: AgentHomeProjectionProfileRevisionSchema,
    projectionHash: AgentHomeProjectionHashSchema,
  })
  .strict();
export type TerminalAgentHomeProjection = z.infer<typeof TerminalAgentHomeProjectionSchema>;

/** Maximum memory files one reader digest covers: `MEMORY.md` plus every entry under `notes/`. */
export const AGENT_HOME_MEMORY_DIGEST_MAX_FILES = 256;
/** Maximum bytes of memory files one reader digest reads. */
export const AGENT_HOME_MEMORY_DIGEST_MAX_BYTES = 16 * 1024 * 1024;
/** Maximum length of one changed memory path, relative to the Agent home. */
export const AGENT_HOME_MEMORY_PATH_MAX_LENGTH = 1024;

const AgentHomeMemoryChangedPathsSchema = z
  .array(z.string().min(1).max(AGENT_HOME_MEMORY_PATH_MAX_LENGTH).regex(/^[^\u0000]+$/u))
  .min(1)
  // A path can leave one digest and another can enter the other one.
  .max(AGENT_HOME_MEMORY_DIGEST_MAX_FILES * 2);

/** Memory-change evidence of one `memory-reader` Attempt (`MEMORY.md` and `notes/`). */
export const TerminalAgentHomeMemoryChangeSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('unchanged') }).strict(),
  z.object({ outcome: z.literal('reader-attributed'), paths: AgentHomeMemoryChangedPathsSchema }).strict(),
  z.object({ outcome: z.literal('unattributed'), paths: AgentHomeMemoryChangedPathsSchema }).strict(),
  z.object({ outcome: z.literal('unmeasured') }).strict(),
]);
export type TerminalAgentHomeMemoryChange = z.infer<typeof TerminalAgentHomeMemoryChangeSchema>;

/**
 * Writer terminal observation when `MEMORY.md` exceeds `RESIDENT_MEMORY_MAX_BYTES`.
 * Gated on `resident-memory-over-limit`; the schema does not compare against the
 * limit so lowering it later stays backward compatible.
 */
export const TerminalResidentMemoryOverLimitSchema = z.object({ byteCount: z.number().int().nonnegative() }).strict();
export type TerminalResidentMemoryOverLimit = z.infer<typeof TerminalResidentMemoryOverLimitSchema>;

/** daemon -> server: task finished successfully. */
const TaskCompletePlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  /** Wire v7: the claimed executor, echoed. Required because completion follows a claim. */
  executor: ClaimedExecutorSchema,
  summary: z.string(),
  /** Runtime's closing reply after the last tool interaction, if any. */
  finalMessage: z.string().optional(),
  sessionRef: z.string(),
  artifactRefs: z.array(BlobRefSchema).optional(),
  document: z
    .unknown()
    .optional()
    .refine((value) => value === undefined || checkResultDocument(value).ok, {
      message: `task.complete.document must be plain JSON data (equal to its own JSON round trip) and at most ${RESULT_DOCUMENT_MAX_BYTES} bytes as canonical JSON (UTF-8)`,
    }),
  usage: TerminalInferenceUsageSchema.optional(),
  /** Present on a prepared Execution only — see {@link TerminalPreparedObservationSchema}. */
  preparedObservation: TerminalPreparedObservationSchema.optional(),
  agentRef: AgentRefSchema.optional(),
  agentHomeProjection: TerminalAgentHomeProjectionSchema.optional(),
  agentHomeMemoryChange: TerminalAgentHomeMemoryChangeSchema.optional(),
  residentMemoryOverLimit: TerminalResidentMemoryOverLimitSchema.optional(),
});

/**
 * daemon -> server: `task.complete` of a sealed task. `summary`,
 * `finalMessage` and `document` are sealed; `artifactRefs` and
 * `preparedObservation` are not carried in v1.
 */
export const TaskCompleteSealedPayloadSchema = TaskCompletePlainPayloadSchema.omit({
  summary: true,
  finalMessage: true,
  document: true,
  artifactRefs: true,
  preparedObservation: true,
})
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

export const TaskCompletePayloadSchema = z.union([
  TaskCompletePlainPayloadSchema as typeof TaskCompletePlainPayloadSchema,
  TaskCompleteSealedPayloadSchema as typeof TaskCompleteSealedPayloadSchema,
]);

/** A runtime failure class this version knows. `unknown` means no structured evidence. */
export const RuntimeFailureClassSchema = z.enum(RUNTIME_FAILURE_CLASSES);
export type RuntimeFailureClass = z.infer<typeof RuntimeFailureClassSchema>;

/** Whether a `quota` limit covers the whole account or one model. */
export const RuntimeQuotaScopeSchema = z.enum(RUNTIME_QUOTA_SCOPES);
export type RuntimeQuotaScope = z.infer<typeof RuntimeQuotaScopeSchema>;

const KNOWN_FAILURE_CLASSES: readonly string[] = [...RUNTIME_FAILURE_CLASSES, ...AGENT_MEMORY_START_REFUSALS];

/**
 * Machine-readable failure of a `task.fail`. Unknown well-formed classes are
 * accepted and kept verbatim; {@link readTaskFailure} is the typed reading.
 */
export const TaskFailureSchema = z.union([
  z.object({ class: z.literal('quota'), resetsAt: z.iso.datetime().optional(), scope: RuntimeQuotaScopeSchema.optional() }).strict(),
  z.object({ class: RuntimeFailureClassSchema.exclude(['quota']) }).strict(),
  z.object({ class: z.enum(AGENT_MEMORY_START_REFUSALS) }).strict(),
  z.looseObject({ class: unrecognizedToken(KNOWN_FAILURE_CLASSES) }),
]);
export type TaskFailure = z.infer<typeof TaskFailureSchema>;

/** A {@link TaskFailure} as this version understands it: a class it does not know reads as `unknown`, its raw token kept. */
export type TaskFailureReading =
  | { readonly class: 'quota'; readonly resetsAt?: string; readonly scope?: RuntimeQuotaScope }
  | { readonly class: Exclude<RuntimeFailureClass, 'quota' | 'unknown'> }
  | { readonly class: AgentMemoryStartRefusal }
  | { readonly class: 'unknown'; readonly reportedClass?: string };

export function readTaskFailure(failure: TaskFailure): TaskFailureReading {
  if (KNOWN_FAILURE_CLASSES.includes(failure.class)) return failure as TaskFailureReading;
  return { class: 'unknown', reportedClass: failure.class };
}

/** daemon -> server: task failed. */
const TaskFailPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  /** Local interruption observation bound to the immutable offer; does not assert a cloud claim. */
  recovery: z.object({ kind: z.literal('daemon_interrupted'), offerId: z.uuid() }).strict().optional(),
  /** Wire v7: the claimed executor, echoed. Required by the server after a claim. */
  executor: ClaimedExecutorSchema.optional(),
  /** Display text, bounded and redacted by `boundFailureReason` on every parse. */
  reason: z.string().transform(boundFailureReason),
  retryable: z.boolean().optional(),
  /** Typed runtime failure evidence, plaintext on the sealed branch too. */
  failure: TaskFailureSchema.optional(),
  usage: TerminalInferenceUsageSchema.optional(),
  /** Present on a prepared Execution that observed provider usage before failing. */
  preparedObservation: TerminalPreparedObservationSchema.optional(),
  agentRef: AgentRefSchema.optional(),
  agentHomeProjection: TerminalAgentHomeProjectionSchema.optional(),
  agentHomeMemoryChange: TerminalAgentHomeMemoryChangeSchema.optional(),
  residentMemoryOverLimit: TerminalResidentMemoryOverLimitSchema.optional(),
});

/** daemon -> server: `task.fail` of a sealed task. `reason` is sealed; `preparedObservation` is not carried in v1. */
export const TaskFailSealedPayloadSchema = TaskFailPlainPayloadSchema.omit({ reason: true, preparedObservation: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

export const TaskFailPayloadSchema = z.union([
  TaskFailPlainPayloadSchema as typeof TaskFailPlainPayloadSchema,
  TaskFailSealedPayloadSchema as typeof TaskFailSealedPayloadSchema,
]);
export type TaskFailPayload = z.infer<typeof TaskFailPayloadSchema>;

/** daemon -> server: task ended in `Cancelled` (server-initiated or local stop). */
const TaskCancelledPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  /** Wire v7: the claimed executor, echoed after a claim; a cancel before any claim omits it. */
  executor: ClaimedExecutorSchema.optional(),
  reason: z.string().optional(),
  usage: TerminalInferenceUsageSchema.optional(),
  agentRef: AgentRefSchema.optional(),
  agentHomeProjection: TerminalAgentHomeProjectionSchema.optional(),
  agentHomeMemoryChange: TerminalAgentHomeMemoryChangeSchema.optional(),
  residentMemoryOverLimit: TerminalResidentMemoryOverLimitSchema.optional(),
});

/** daemon -> server: `task.cancelled` of a sealed task. `reason` is sealed. */
export const TaskCancelledSealedPayloadSchema = TaskCancelledPlainPayloadSchema.omit({ reason: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

export const TaskCancelledPayloadSchema = z.union([
  TaskCancelledPlainPayloadSchema as typeof TaskCancelledPlainPayloadSchema,
  TaskCancelledSealedPayloadSchema as typeof TaskCancelledSealedPayloadSchema,
]);
