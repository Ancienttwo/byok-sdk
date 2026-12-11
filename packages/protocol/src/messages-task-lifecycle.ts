import { z } from 'zod';
import { boundFailureReason } from './constants.js';
import { BlobRefSchema } from './blob.js';
import { AgentEventOrUnknownSchema } from './agent-event.js';
import { InputPreparationRejectionReasonSchema, PREPARED_OFFER_DECLINE_CODES } from './input-preparation.js';
import { openVocabularyToken, unrecognizedToken } from './open-vocabulary.js';
import {
  SEALED_DECLINE_CODES,
  type SealedDeclineCode,
  SealedTaskInputSchema,
  SealedTaskOutputSchema,
} from './sealed-payload.js';
import {
  AgentRefSchema,
  ClaimedExecutorSchema,
  InputImagesSchema,
  isWithinInlineByteLimit,
  NO_SEALED_MEMBER,
  RuntimeCapabilitiesSchema,
  RuntimeUnavailableCauseSchema,
} from './messages-conn.js';
import { OFFER_SELECTION_RULES } from './messages-task-offer.js';

// ---------------------------------------------------------------------------
// server -> daemon: task control
// ---------------------------------------------------------------------------

/**
 * server -> daemon: approve a pending `task.await_approval` request.
 * Best-effort notification; the server's state is authoritative and `approvalId`
 * targets the specific pending approval so stale decisions are ignored.
 */
export const TaskApprovePayloadSchema = z.object({
  approvalId: z.string().min(1),
});

/**
 * server -> daemon: reject a pending `task.await_approval` request.
 * Same targeting and best-effort-notification semantics as `task.approve`.
 */
export const TaskRejectPayloadSchema = z.object({
  reason: z.string().optional(),
  approvalId: z.string().min(1),
});

/**
 * server -> daemon: cancel a task in any non-terminal state.
 * The daemon reports the outcome via `task.cancelled`.
 */
export const TaskCancelPayloadSchema = z.object({
  reason: z.string().optional(),
});

/**
 * Maximum UTF-8 bytes a plaintext `task.steer` text carries (wire v7).
 * A sealed steer's plaintext is checked after delivery.
 */
export const TASK_STEER_TEXT_MAX_BYTES = 65_536;

/** server -> daemon: inject steering text and optional image refs into a running task. */
const TaskSteerPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  text: z.string().refine((text) => new TextEncoder().encode(text).length <= TASK_STEER_TEXT_MAX_BYTES, {
    message: `task.steer text is at most ${TASK_STEER_TEXT_MAX_BYTES} UTF-8 bytes`,
  }),
  images: InputImagesSchema.optional(),
});

/**
 * server -> daemon: sealed steering text. `steerId` names this steer in the
 * AAD and content MAC so an earlier steer cannot be replayed.
 */
export const TaskSteerSealedPayloadSchema = z.object({ steerId: z.uuid(), sealed: SealedTaskInputSchema }).strict();
export type TaskSteerSealedPayload = z.infer<typeof TaskSteerSealedPayloadSchema>;

export const TaskSteerPayloadSchema = z.union([
  TaskSteerPlainPayloadSchema as typeof TaskSteerPlainPayloadSchema,
  TaskSteerSealedPayloadSchema as typeof TaskSteerSealedPayloadSchema,
]);

// ---------------------------------------------------------------------------
// daemon -> server: admission, progress, artifacts, approvals, steer refusal
// ---------------------------------------------------------------------------

/** Maximum offer admission duration, and of each phase in it (seven days). */
export const OFFER_ADMISSION_MAX_DURATION_MS = 604_800_000;
const OfferAdmissionDurationSchema = z.number().int().nonnegative().max(OFFER_ADMISSION_MAX_DURATION_MS);

/** Monotonic milliseconds spent admitting an offer before claim or decline. */
export const OfferAdmissionTimingsSchema = z.object({
  totalMs: OfferAdmissionDurationSchema,
  agentHomeWaitMs: OfferAdmissionDurationSchema.optional(),
  messageHelperPreflightMs: OfferAdmissionDurationSchema.optional(),
  resultHelperPreflightMs: OfferAdmissionDurationSchema.optional(),
  toolsetProbeMs: OfferAdmissionDurationSchema.optional(),
  runtimeLaunchMs: OfferAdmissionDurationSchema.optional(),
}).strict();
export type OfferAdmissionTimings = z.infer<typeof OfferAdmissionTimingsSchema>;

/**
 * daemon -> server: claim an offered task (idempotent CAS on the server).
 * `capabilities` is the task-level capability authority of the claiming adapter;
 * consumers that gate on it must fail closed on absence.
 */
export const TaskClaimPayloadSchema = z.object({
  deviceId: z.string(),
  agentRef: AgentRefSchema.optional(),
  /** Wire v7: what this device runs the task with; the offer's `target` was only the request. */
  executor: ClaimedExecutorSchema,
  capabilities: RuntimeCapabilitiesSchema.optional(),
  admission: OfferAdmissionTimingsSchema.optional(),
});
export type TaskClaimPayload = z.infer<typeof TaskClaimPayloadSchema>;

/** daemon -> server: explicit `Claimed -> Running` transition. */
export const TaskStartedPayloadSchema = z.object({});

const HOME_DECLINE_CODES = ['agent_home_writer_busy', 'agent_home_reader_busy'] as const;

const OFFER_ADMISSION_DECLINE_CODES = [
  'invalid_request',
  'model_unavailable',
  'runtime_unavailable',
  'offer_capability_missing',
  'preparation_store_unavailable',
  'agent_memory_commit_unavailable',
  'agent_memory_unavailable',
  'tool_authorization_unsupported',
  'file_scope_conflicts_with_all',
  'file_scope_unsupported',
  /** The offer names a `bot-turn-outcome.*` result contract that this build does not implement (`unknownSdkResultContract`). */
  'result_contract_unknown',
] as const;

/**
 * Every `task.decline` code this version knows (wire v7). A code names device
 * state and stays plaintext on sealed tasks. Wire decoding accepts unknown
 * well-formed tokens verbatim; {@link readDeclineCode} is the typed reading.
 */
export const DECLINE_CODES = [
  ...HOME_DECLINE_CODES,
  ...SEALED_DECLINE_CODES,
  ...OFFER_SELECTION_RULES,
  ...OFFER_ADMISSION_DECLINE_CODES,
  ...PREPARED_OFFER_DECLINE_CODES,
  ...InputPreparationRejectionReasonSchema.options,
  'reader_session_unavailable',
  'coordinator_unsupported',
] as const;
export type TaskDeclineCode = (typeof DECLINE_CODES)[number];

/**
 * Typed reason a runtime was unavailable before claim. `code` travels only with
 * `environment_unavailable` as an open well-formed token.
 */
const RuntimeUnavailableSchema = z.object({
  cause: RuntimeUnavailableCauseSchema,
  code: openVocabularyToken().optional(),
}).refine((value) => value.code === undefined || value.cause === 'environment_unavailable', {
  message: 'only environment_unavailable carries an environment code',
});

const DeclineFields = z.object({
  ...NO_SEALED_MEMBER,
  /** Display text, bounded like `task.fail.reason` (`boundFailureReason`); the code carries the meaning. */
  reason: z.string().transform(boundFailureReason),
  retryable: z.boolean().optional(),
  agentRef: AgentRefSchema.optional(),
  code: z.union([z.enum(DECLINE_CODES), unrecognizedToken(DECLINE_CODES)]).optional(),
  runtimeUnavailable: RuntimeUnavailableSchema.optional(),
  admission: OfferAdmissionTimingsSchema.optional(),
});

function permanentOfferDecline(payload: { code?: string; retryable?: boolean }, ctx: z.RefinementCtx): void {
  if (payload.retryable === true && (payload.code === 'reader_session_unavailable' || payload.code === 'coordinator_unsupported')) {
    ctx.addIssue({ code: 'custom', message: `${payload.code} is non-retryable` });
  }
}

/** A decline code as this version understands it: one it does not know reads as `unknown`, its raw token kept. */
export type TaskDeclineCodeReading =
  | { readonly code: TaskDeclineCode }
  | { readonly code: 'unknown'; readonly reportedCode: string };

export function readDeclineCode(code: string): TaskDeclineCodeReading {
  return (DECLINE_CODES as readonly string[]).includes(code)
    ? { code: code as TaskDeclineCode }
    : { code: 'unknown', reportedCode: code };
}

const TaskDeclinePlainPayloadSchema = DeclineFields.refine(
  (p) => !(SEALED_DECLINE_CODES as readonly unknown[]).includes(p.code) || (p.reason === p.code && p.retryable !== true),
  { message: 'a sealed code needs reason === code, not retryable' },
).superRefine(permanentOfferDecline);

/**
 * daemon -> server: `task.decline` of a sealed task with a sealed `reason`.
 * Sealed decline codes stay on the plaintext branch because a device that cannot
 * use the scope key often cannot seal a reply either.
 */
const SEALED_BRANCH_DECLINE_CODES = DECLINE_CODES.filter(
  (code): code is Exclude<TaskDeclineCode, SealedDeclineCode> => !(SEALED_DECLINE_CODES as readonly string[]).includes(code),
) as [Exclude<TaskDeclineCode, SealedDeclineCode>, ...Exclude<TaskDeclineCode, SealedDeclineCode>[]];

export const TaskDeclineSealedPayloadSchema = DeclineFields.omit({ reason: true })
  .extend({
    code: z.union([z.enum(SEALED_BRANCH_DECLINE_CODES), unrecognizedToken(DECLINE_CODES)]).optional(),
    sealed: SealedTaskOutputSchema,
  })
  .strict()
  .superRefine(permanentOfferDecline);

export const TaskDeclinePayloadSchema = z.union([
  TaskDeclinePlainPayloadSchema as typeof TaskDeclinePlainPayloadSchema,
  TaskDeclineSealedPayloadSchema as typeof TaskDeclineSealedPayloadSchema,
]);
export type TaskDeclinePayload = z.infer<typeof TaskDeclinePayloadSchema>;

/**
 * daemon -> server: batch of normalized agent events (`AgentEventOrUnknownSchema`
 * so an unknown additive event variant does not fail the batch).
 */
const TaskProgressPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  seq: z.number().int(),
  events: z.array(AgentEventOrUnknownSchema),
});

/** daemon -> server: `task.progress` of a sealed task. `events` is sealed; `seq` names the batch. */
export const TaskProgressSealedPayloadSchema = TaskProgressPlainPayloadSchema.omit({ events: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

export const TaskProgressPayloadSchema = z.union([
  TaskProgressPlainPayloadSchema as typeof TaskProgressPlainPayloadSchema,
  TaskProgressSealedPayloadSchema as typeof TaskProgressSealedPayloadSchema,
]);

/** daemon -> server: an artifact produced by the task, inline or by blob ref. */
const TaskArtifactPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  name: z.string(),
  contentType: z.string(),
  inline: z
    .string()
    .refine(isWithinInlineByteLimit, {
      message: 'inline artifact payload exceeds 64KB limit',
    })
    .optional(),
  blobRef: BlobRefSchema.optional(),
});

/**
 * daemon -> server: an inline artifact of a sealed task. `artifactId` names the
 * write in the AAD and content MAC because two artifacts may share a `name`.
 */
export const TaskArtifactSealedPayloadSchema = TaskArtifactPlainPayloadSchema.omit({ inline: true, blobRef: true })
  .extend({ artifactId: z.uuid(), sealed: SealedTaskOutputSchema })
  .strict();

export const TaskArtifactPayloadSchema = z.union([
  TaskArtifactPlainPayloadSchema as typeof TaskArtifactPlainPayloadSchema,
  TaskArtifactSealedPayloadSchema as typeof TaskArtifactSealedPayloadSchema,
]);
export type TaskArtifactPayload = z.infer<typeof TaskArtifactPayloadSchema>;

/** daemon -> server: task is blocked on an out-of-band approval. */
const TaskAwaitApprovalPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  summary: z.string(),
  approvalId: z.string().min(1),
});

/** daemon -> server: `task.await_approval` of a sealed task. `summary` is sealed; `approvalId` is required. */
export const TaskAwaitApprovalSealedPayloadSchema = TaskAwaitApprovalPlainPayloadSchema.omit({ summary: true })
  .extend({ approvalId: z.string().min(1), sealed: SealedTaskOutputSchema })
  .strict();

export const TaskAwaitApprovalPayloadSchema = z.union([
  TaskAwaitApprovalPlainPayloadSchema as typeof TaskAwaitApprovalPlainPayloadSchema,
  TaskAwaitApprovalSealedPayloadSchema as typeof TaskAwaitApprovalSealedPayloadSchema,
]);

/** Why a device did not deliver a `task.steer` to the runtime. Append-only. */
export const STEER_REFUSAL_REASONS = ['input_too_large', 'steer_unsupported', 'task_not_active'] as const;
export type SteerRefusalReason = (typeof STEER_REFUSAL_REASONS)[number];

/**
 * daemon -> server (wire v7): the device received `steerMessageId` and did not
 * deliver it to the runtime. Carries no content so it stays plaintext on sealed tasks.
 */
export const TaskSteerRefusedPayloadSchema = z.object({
  steerMessageId: z.uuid(),
  reason: z.union([z.enum(STEER_REFUSAL_REASONS), unrecognizedToken(STEER_REFUSAL_REASONS)]),
}).strict();
export type TaskSteerRefusedPayload = z.infer<typeof TaskSteerRefusedPayloadSchema>;

/** A steer refusal reason as this version understands it. */
export type SteerRefusalReasonReading =
  | { readonly reason: SteerRefusalReason }
  | { readonly reason: 'unknown'; readonly reportedReason: string };

export function readSteerRefusalReason(reason: string): SteerRefusalReasonReading {
  return (STEER_REFUSAL_REASONS as readonly string[]).includes(reason)
    ? { reason: reason as SteerRefusalReason }
    : { reason: 'unknown', reportedReason: reason };
}

/**
 * daemon -> server: a pending `task.await_approval` was resolved locally on the
 * device without a wire `task.approve`/`task.reject`. Observability-class
 * tolerance applies (`z.object()`, not `.strict()`).
 */
export const TaskApprovalResolvedPayloadSchema = z.object({
  approvalId: z.string(),
  decision: z.enum(['approve', 'reject']),
  resolvedBy: z.enum(['local']),
  at: z.iso.datetime({ offset: true }),
});
export type TaskApprovalResolvedPayload = z.infer<typeof TaskApprovalResolvedPayloadSchema>;
