import { PreparedAgentMemoryModeSchema } from './input-preparation.js';
import { z } from 'zod';
import { AGENT_MEMORY_START_REFUSALS, RUNTIME_FAILURE_CLASSES, RUNTIME_IDS, RUNTIME_QUOTA_SCOPES, RUNTIME_UNAVAILABLE_CAUSES, TERMINAL_INFERENCE_USAGE_MODEL_MAX_LENGTH, boundFailureReason, type AgentMemoryStartRefusal } from './constants.js';
import { BlobRefSchema } from './blob.js';
import {
  SEALED_DECLINE_CODES,
  type SealedDeclineCode,
  SealedTaskInputSchema,
  SealedAgentMessageSchema,
  SealedTaskOutputSchema,
  RoutineRefSchema,
  TaskSealingSchema,
  sealedOfferRule,
} from './sealed-payload.js';
import { AgentEventOrUnknownSchema, ServiceTierSchema } from './agent-event.js';
import {
  AgentContentActorSchema,
  AgentContentDecodeAsSchema,
  AgentContentMimeTypeSchema,
  AgentContentReadDenialReasonSchema,
  AgentContentReadSurfaceSchema,
  AgentEgressContentHashSchema,
  AgentEgressPolicyRevisionSchema,
  AgentEgressPolicySchema,
  AgentMessageContractSchema,
  AgentMessageContentTypeSchema,
  AgentMessageEgressRequirementSchema,
  AGENT_MESSAGE_MAX_BYTES,
  AGENT_MESSAGE_DRAFT_FRAME_MAX_BYTES,
  ContentReadPolicySchema,
} from './agent-egress.js';
import {
  AgentHomeProjectionHashSchema,
  AgentHomeProjectionHostRevisionSchema,
  AgentHomeProjectionProfileRevisionSchema,
  AgentHomeProjectionValueSchema,
} from './agent-home-projection.js';
import { ProviderProvisioningAvailablePayloadSchema } from './provider-provisioning.js';
import { E2eeKeyPackageAvailablePayloadSchema } from './e2ee-member.js';
import {
  InputPreparationAccountingPolicyRefSchema,
  InputPreparationArtifactSummarySchema,
  InputPreparationContentHashSchema,
  InputPreparationOfferBindingSchema,
  InputPreparationPolicyRevisionSchema,
  InputPreparationProfileIdSchema,
  InputPreparationRejectionReasonSchema,
  InputPreparationSelectionSchema,
  InputPreparationSourceSchema,
  PREPARED_OFFER_DECLINE_CODES,
} from './input-preparation.js';
import { openVocabularyToken, unrecognizedToken } from './open-vocabulary.js';
import { ProviderProfileBindingSchema } from './provider-profile-binding.js';
import { TerminalProjectionSelectionSchema } from './terminal-projection.js';
import { canonicalizePlainJson, type PlainJsonCheck } from './plain-json.js';

/** Max size of an inlined artifact payload, per the delivery-model spec (<=64KB). */
const MAX_INLINE_BYTES = 64 * 1024;

function isWithinInlineByteLimit(value: string): boolean {
  return new TextEncoder().encode(value).length <= MAX_INLINE_BYTES;
}

// ---------------------------------------------------------------------------
// conn.* — connection handshake
// ---------------------------------------------------------------------------

export const RuntimeIdSchema = z.enum(RUNTIME_IDS);
export type RuntimeId = z.infer<typeof RuntimeIdSchema>;

/** Trusted Host ingress classification, carried outside task wire payloads. */
export type RequestOrigin = 'local' | 'cloud';

/**
 * The append-only pre-claim runtime-unavailable cause (#1103 D6). An unknown
 * well-formed token is accepted and kept verbatim, so a newer device can add
 * one without a protocol bump. Consumers retain unknown diagnostic tokens.
 */
const RuntimeUnavailableCauseSchema = z.union([
  z.enum(RUNTIME_UNAVAILABLE_CAUSES),
  unrecognizedToken(RUNTIME_UNAVAILABLE_CAUSES),
]);

/** Wire-safe protocol version number: bounded before JSON reaches a store or comparison. */
export const ProtocolVersionNumberSchema = z
  .number()
  .int()
  .nonnegative()
  .max(2_147_483_647);

/**
 * Per-executor feature flags reported in `conn.hello.harnesses[].capabilities`
 * for one detected runtime. Distinct from the connection-level `CAPABILITY_FLAGS`
 * (`version.ts`) / `conn.hello.capabilities` array: those are protocol-level
 * flags negotiated for the whole connection, while this is what one specific
 * detected runtime (pi/claude/codex) supports. The whole field is optional
 * end-to-end, and each field inside it is optional because detection can
 * be partial.
 *
 * Unrecognized keys inside `capabilities` itself, by contrast, are silently
 * stripped (zod's default object behavior — same as every other payload
 * schema in this file) rather than passed through: this is a closed, typed
 * shape consumers can rely on, and a genuinely new capability flag gets added
 * here explicitly rather than round-tripped opaquely.
 */
export const RuntimeCapabilitiesSchema = z.object({
  steer: z.boolean().optional(),
  images: z.boolean().optional(),
  resume: z.boolean().optional(),
  approvalInteractive: z.boolean().optional(),
  /** Whether this runtime can project a locally configured MCP toolset into one task. */
  mcpToolsets: z.boolean().optional(),
  /** Whether this runtime can project locally configured skills into one task. */
  skills: z.boolean().optional(),
  messageDraft: z.boolean().optional(),
  /** The capability matrix (#1103): what the runtime's adapter descriptor declares. Discovery data, not a gate. */
  toolAuthorizationAuto: z.boolean().optional(),
  /** The durable worker lane (Pi today). */
  durableLane: z.boolean().optional(),
  preparedLane: z.boolean().optional(),
  /** Each bit names one source of user-level context the runtime can keep out (v6). */
  isolation: z.object({
    userInstructions: z.boolean().optional(),
    userOutputStyle: z.boolean().optional(),
    userMemory: z.boolean().optional(),
    userSkills: z.boolean().optional(),
    userHookContext: z.boolean().optional(),
    userMcpServers: z.boolean().optional(),
    sessionPersistence: z.boolean().optional(),
  }).optional(),
});
export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;

/**
 * The effective version policy's verdict, projected for discovery (#2780).
 * `matched` and the policy's block list stay local. An omitted projection
 * means the policy is unknown.
 */
export const RuntimeVersionPolicyProjectionSchema = z.object({
  state: z.enum(['allow', 'block']),
  minimumVersion: z.string().min(1).max(256),
});
export type RuntimeVersionPolicyProjection = z.infer<typeof RuntimeVersionPolicyProjectionSchema>;

/** One available executor's identity and data-driven offer capabilities. */
export const HarnessIdSchema = z.string().min(1).max(128).regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const SelectionModeSchema = z.enum(['device-default', 'adapter-model', 'subscription', 'byok', 'byok-profile']);
export type SelectionMode = z.infer<typeof SelectionModeSchema>;
const DefaultModelSelectionModeSchema = z.enum(['byok', 'adapter-model', 'byok-profile']);
export type DefaultModelSelectionMode = z.infer<typeof DefaultModelSelectionModeSchema>;

export const HarnessInfoSchema = z.object({
  id: HarnessIdSchema,
  version: z.string().min(1).max(128).optional(),
  authPresent: z.boolean().optional(),
  readerResourceFolders: z.boolean().optional(),
  capabilities: RuntimeCapabilitiesSchema.extend({
    selectionModes: z.array(SelectionModeSchema).max(SelectionModeSchema.options.length)
      .refine(modes => new Set(modes).size === modes.length, 'duplicate selection mode'),
    defaultModelModes: z.array(DefaultModelSelectionModeSchema).max(DefaultModelSelectionModeSchema.options.length).optional(),
    effort: z.boolean(),
    serviceTier: z.boolean().optional(),
    serviceTierFallback: z.boolean().optional(),
    /** Runs device-managed sign-ins named by `target.account` (ADR-066). */
    accounts: z.boolean().optional(),
    byokProviderId: HarnessIdSchema.optional(),
  }).refine(caps => caps.selectionModes.includes('byok') === (caps.byokProviderId !== undefined),
    'byok requires one provider id')
    .refine(caps => caps.defaultModelModes === undefined || (new Set(caps.defaultModelModes).size === caps.defaultModelModes.length
      && caps.defaultModelModes.every(mode => caps.selectionModes.includes(mode))), 'defaults require distinct supported selection modes'),
  versionPolicy: RuntimeVersionPolicyProjectionSchema.optional(),
});
export type HarnessInfo = z.infer<typeof HarnessInfoSchema>;

const EXECUTOR_INVENTORY_MAX_ITEMS = 64;

export const HarnessInventorySchema = z.array(HarnessInfoSchema).max(EXECUTOR_INVENTORY_MAX_ITEMS)
  .refine(values => new Set(values.map(value => value.id)).size === values.length, 'duplicate harness identity');

/**
 * One non-available runtime or harness in `conn.hello.runtimeUnavailable`
 * (#1103 D8). The id stays in the existing identity domain: a built-in
 * runtime id or a custom harness id. The cause is the append-only
 * vocabulary, and `retryable` carries the same per-cause default a
 * `task.decline` reports. Absence of the whole array means unknown, never
 * "everything is available".
 */
export const RuntimeUnavailableEntrySchema = z.object({
  id: HarnessIdSchema,
  cause: RuntimeUnavailableCauseSchema,
  retryable: z.boolean(),
});
export type RuntimeUnavailableEntry = z.infer<typeof RuntimeUnavailableEntrySchema>;

/** A scan can report one unavailable entry for each executor in the inventory. */
export const RuntimeUnavailableListSchema = z.array(RuntimeUnavailableEntrySchema).max(EXECUTOR_INVENTORY_MAX_ITEMS)
  .refine(values => new Set(values.map(value => value.id)).size === values.length, 'duplicate runtime-unavailable identity');

/** Maximum logical toolsets one daemon may advertise as locally configured. */
export const CONFIGURED_TOOLSETS_MAX_ITEMS = 64;

/**
 * Logical, host-owned MCP toolset identifier. A task may request this name,
 * but the executable/server definition behind it exists only in the daemon's
 * local configuration and never crosses the SaaS wire.
 */
export const ToolsetIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u, 'toolset ids must be lowercase logical identifiers');
export type ToolsetId = z.infer<typeof ToolsetIdSchema>;

/** Maximum logical skills one daemon may configure in its local skill registry. */
export const CONFIGURED_SKILLS_MAX_ITEMS = 64;

/**
 * Logical, host-owned skill identifier. A task may request this name, but the
 * local path or installed skill pack behind it exists only in the daemon's
 * local configuration and never crosses the SaaS wire.
 */
export const SkillIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/u, 'skill ids must be lowercase logical identifiers');
export type SkillId = z.infer<typeof SkillIdSchema>;

/** Stable Agent identity carried across transport and storage. */
export const AGENT_REF_MAX_BYTES = 160;
const AGENT_REF_VALUE = z
  .string()
  .min(1)
  .max(AGENT_REF_MAX_BYTES)
  .refine((value) => new TextEncoder().encode(value).byteLength <= AGENT_REF_MAX_BYTES, {
    message: `AgentRef values must not exceed ${AGENT_REF_MAX_BYTES} UTF-8 bytes`,
  })
  .regex(/^[^\u0000-\u001f\u007f\r\n]+$/u, 'AgentRef values must not contain control characters');

const WINDOWS_RESERVED_AGENT_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

/**
 * Agent ids are opaque to the SDK but must remain one safe pathname segment;
 * the SDK owns the deterministic `<hostStorageRoot>/agents/<agentId>` mapping.
 */
export const AgentRefSchema = z
  .object({
    agentId: AGENT_REF_VALUE.regex(/^[^\\/:<>"|?*]+$/u, 'agentId must be one portable pathname segment').refine(
      (value) => value !== '.' && value !== '..',
      'agentId must not be a dot segment',
    ).refine(
      (value) => !/[. ]$/u.test(value) && !WINDOWS_RESERVED_AGENT_SEGMENT.test(value),
      'agentId must be a portable Windows-safe pathname segment',
    ),
    profileRevision: AGENT_REF_VALUE,
  })
  .strict();
export type AgentRef = z.infer<typeof AgentRefSchema>;

/** AgentRef constrained to the canonical Profile revision required by projection control. */
export const AgentHomeProjectionAgentRefSchema = AgentRefSchema.extend({
  profileRevision: AgentHomeProjectionProfileRevisionSchema,
}).strict();

function rejectDuplicateLogicalIds(
  ids: readonly string[],
  ctx: z.RefinementCtx,
  label: string,
): void {
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    if (seen.has(id)) {
      ctx.addIssue({ code: 'custom', path: [index], message: `duplicate ${label}: ${id}` });
    }
    seen.add(id);
  }
}

function rejectDuplicateToolsets(
  ids: readonly string[],
  ctx: z.RefinementCtx,
  label: 'configured' | 'required',
): void {
  rejectDuplicateLogicalIds(ids, ctx, `${label} toolset`);
}

/**
 * Device-local inventory projected for discovery. IDs only: executable MCP
 * definitions, arguments, environment and credentials never enter this shape.
 * Empty means known-none; omission on the containing message means unknown.
 */
export const ConfiguredToolsetsSchema = z
  .array(ToolsetIdSchema)
  .max(CONFIGURED_TOOLSETS_MAX_ITEMS)
  .superRefine((ids, ctx) => rejectDuplicateToolsets(ids, ctx, 'configured'));

/** The most capability flags one `conn.hello` carries (wire v7). */
export const CONN_HELLO_CAPABILITIES_MAX_ITEMS = 64;

/** daemon -> server: opening handshake. */
export const ConnHelloPayloadSchema = z.object({
  protocolVersions: z.array(ProtocolVersionNumberSchema).max(16),
  /** Device capability flags; at most {@link CONN_HELLO_CAPABILITIES_MAX_ITEMS}. An unknown flag is ignored. */
  capabilities: z.array(z.string()).max(CONN_HELLO_CAPABILITIES_MAX_ITEMS),
  deviceId: z.string(),
  productId: z.string(),
  /** U4a Local Agent release identity; this is the sole client-version authority. */
  clientVersion: z.string().min(1).max(128).optional(),
  /** Usable executors from the latest device scan. */
  harnesses: HarnessInventorySchema,
  /** #1103 D8: non-available runtimes and harnesses; absent means unknown. */
  runtimeUnavailable: RuntimeUnavailableListSchema.optional(),
  /** Validated logical IDs configured on this device; definitions and secrets stay local. */
  configuredToolsets: ConfiguredToolsetsSchema.optional(),
  /**
   * Last `seq` this device has seen from the server (M1 redelivery cursor).
   * Omitted on a device's first-ever connection. The server replays any
   * server->daemon envelopes with `seq > cursor` it still holds — see
   * docs/protocol.md "At-least-once delivery".
   */
  cursor: z.number().int().optional(),
});
export type ConnHelloPayload = z.infer<typeof ConnHelloPayloadSchema>;

// ---------------------------------------------------------------------------
// server -> daemon: task.*
//
// Every type in this section carries a *required* envelope `task_id` (M1 gap
// #1) and a *required* envelope `seq` — a per-device monotonic counter the
// daemon uses as a redelivery cursor (M1 gap; see `conn.hello.cursor` above
// and docs/protocol.md "At-least-once delivery"). None of these payloads
// duplicate `taskId` at the payload level (M1 gap #7): the envelope's
// `task_id` is the single routing key.
// ---------------------------------------------------------------------------

/**
 * The out-of-band-reference form of an offer's `instruction` (the
 * alternative to an inlined string). `.strict()`: this is control data — it's
 * the task instruction itself,
 * the thing that authorizes what work gets done — so per the freeze rule's
 * observability-vs-control asymmetry (docs/protocol.md "Freeze rule") an
 * unrecognized field here must be REJECTED, not silently stripped the way an
 * ordinary payload's unknown field is. Without `.strict()`, a hypothetical
 * future field riding along next to `blobRef` (e.g. a routing/priority
 * override) would be silently discarded instead of failing the parse —
 * exactly the kind of silent reinterpretation the freeze rule forbids for
 * control/security payloads. Consequence: adding a field to this shape
 * post-freeze is a BREAKING change (version bump required), not the usual
 * non-breaking additive-optional-field case.
 */
const InstructionBlobRefSchema = z.object({ blobRef: BlobRefSchema }).strict();

/** A model-specific reasoning effort reported by a runtime's catalog. */
export const ReasoningEffortSchema = z.string().min(1).max(64).regex(/^[\x21-\x7e]+$/u, 'reasoning effort must be a non-whitespace ASCII token');
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

/** Maximum bytes in one input image, independent of the deployment blob limit. */
export const INPUT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export const InputImageBlobRefSchema = z.strictObject({
  blob: BlobRefSchema,
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
});
export type InputImageBlobRef = z.infer<typeof InputImageBlobRefSchema>;
export const InputImagesSchema = z.array(InputImageBlobRefSchema).min(1).max(16);

const DispatchTargetIdSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^\u0000\r\n]+$/u, 'dispatch target ids must not contain control line breaks');

/** A model and its credential source form one exact selection. */
export const HarnessSelectionSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('device-default') }),
  z.strictObject({ mode: z.literal('adapter-model'), modelId: DispatchTargetIdSchema.optional() }),
  z.strictObject({ mode: z.literal('subscription'), modelId: DispatchTargetIdSchema }),
  z.strictObject({ mode: z.literal('byok'), providerId: HarnessIdSchema, modelId: DispatchTargetIdSchema.optional() }),
  z.strictObject({
    mode: z.literal('byok-profile'),
    providerProfile: ProviderProfileBindingSchema,
    modelId: DispatchTargetIdSchema.optional(),
  }),
]);
export type HarnessSelection = z.infer<typeof HarnessSelectionSchema>;

/**
 * A device-managed sign-in of one harness (ADR-066): its own configuration
 * directory on the device. Unique within the harness; an absent account names
 * the harness's own default sign-in.
 */
export const RuntimeAccountIdSchema = z.uuid();
export type RuntimeAccountId = z.infer<typeof RuntimeAccountIdSchema>;

/** An offer uses device preference or explicitly names one advertised harness. */
export const ExecutionTargetSchema = z.discriminatedUnion('lane', [
  z.strictObject({ lane: z.literal('auto') }),
  z.strictObject({
    lane: z.literal('harness'),
    harnessId: HarnessIdSchema,
    selection: HarnessSelectionSchema,
    effort: ReasoningEffortSchema.optional(),
    serviceTier: ServiceTierSchema.optional(),
    serviceTierFallback: z.literal('default').optional(),
    account: RuntimeAccountIdSchema.optional(),
  }).refine(target => target.serviceTierFallback === undefined || target.serviceTier !== undefined, {
    path: ['serviceTierFallback'], message: 'serviceTierFallback requires serviceTier',
  }),
]);
export type ExecutionTarget = z.infer<typeof ExecutionTargetSchema>;

/** An explicit target is admitted only by the named executor's descriptor. */
export function harnessSupportsTarget(
  harness: { readonly id: string; readonly capabilities: {
    readonly selectionModes: readonly SelectionMode[];
    readonly defaultModelModes?: readonly DefaultModelSelectionMode[];
    readonly effort: boolean;
    readonly serviceTier?: boolean;
    readonly serviceTierFallback?: boolean;
    readonly byokProviderId?: string;
    readonly accounts?: boolean;
  } },
  target: ExecutionTarget,
): boolean {
  const { capabilities } = harness;
  if (target.lane === 'auto') return capabilities.selectionModes.includes('device-default');
  const { selection } = target;
  return harness.id === target.harnessId && capabilities.selectionModes.includes(selection.mode)
    && (target.effort === undefined || capabilities.effort)
    && (target.serviceTier === undefined || capabilities.serviceTier === true)
    && (target.serviceTierFallback === undefined || capabilities.serviceTierFallback === true)
    && (target.account === undefined || (capabilities.accounts === true && selection.mode !== 'byok' && selection.mode !== 'byok-profile'))
    && (selection.mode !== 'byok' || selection.providerId === capabilities.byokProviderId)
    && !harnessSelectionNeedsModel(selection, capabilities.defaultModelModes);
}

/** A model-bearing selection may omit the model only when that mode has a configured default. */
export function harnessSelectionNeedsModel(selection: HarnessSelection, defaults?: readonly DefaultModelSelectionMode[]): boolean {
  if (selection.mode !== 'byok' && selection.mode !== 'adapter-model' && selection.mode !== 'byok-profile') return false;
  if (selection.modelId !== undefined) return selection.modelId.trim() === '';
  return defaults?.includes(selection.mode) !== true;
}

/** The identity recorded by a successful claim and echoed by its terminal. */
export const ClaimedExecutorSchema = z.strictObject({ id: HarnessIdSchema });
export type ClaimedExecutor = z.infer<typeof ClaimedExecutorSchema>;

/**
 * #654: the plaintext branch of a sealable type refuses the sealed members.
 * Without this, a loose schema would strip them, and sealed content or a
 * sealing policy would pass as plaintext. A strict schema needs it too: its
 * unknown-key check sees only enumerable keys, so a non-enumerable `sealed` or
 * `sealing` would be dropped. A sealed message takes the type's sealed branch.
 */
const NO_SEALED_MEMBER = { sealed: z.never().optional(), sealing: z.never().optional() };

const ToolsetSelectionSchema = z
  .array(ToolsetIdSchema)
  .max(17)
  .superRefine((ids, ctx) => rejectDuplicateToolsets(ids, ctx, 'required'));

/** Every named toolset is required; duplicates are rejected instead of silently de-duplicated. */
export const RequiredToolsetsSchema = ToolsetSelectionSchema.min(1);

/** Every named skill is required; duplicates are rejected instead of silently de-duplicated. */
export const RequiredSkillsSchema = z
  .array(SkillIdSchema)
  .min(1)
  .max(16)
  .superRefine((ids, ctx) => rejectDuplicateLogicalIds(ids, ctx, 'required skill'));

/**
 * How an Agent Attempt uses its Agent home. `memory-reader` runs the Attempt
 * in its own run directory, `<home>/.byok/runs/<taskId>/`, beside other
 * reader Attempts and at most one writer Attempt. The home stays an ancestor
 * of that cwd, so the runtime still finds the persona and memory. Absent means
 * a writer: the Attempt runs in the canonical home, and one home has at most
 * one writer at a time. The SDK does not make memory read-only; a reader
 * terminal reports memory changes in `agentHomeMemoryChange`. A host sends this
 * field only to a device that advertises `agent-home-readers`: the Agent
 * offers are strict, so a device without the configured reader facility
 * refuses the field.
 */
export const AgentHomeAccessSchema = z.literal('memory-reader');
export type AgentHomeAccess = z.infer<typeof AgentHomeAccessSchema>;

/**
 * The `agentMemory` of an ordinary Agent offer: the prepared modes plus
 * `read-if-admitted` and `read-write-if-admitted`. When the daemon admits the
 * memory MCP they run as `read` and `read-write`; when it does not, both run as
 * `none`. A host sends each only to a device that advertises
 * `agent-memory-read-if-admitted` or `agent-memory-read-write-if-admitted`. A
 * `memory-reader` Attempt cannot select `read-write-if-admitted`. Prepared
 * offers refuse both.
 */
export const AgentMemorySelectionSchema = z.enum([
  ...PreparedAgentMemoryModeSchema.options, 'read-if-admitted', 'read-write-if-admitted',
]);
export type AgentMemorySelection = z.infer<typeof AgentMemorySelectionSchema>;

/**
 * `on-success` keeps what a writer Attempt did to `MEMORY.md` and `notes/` only
 * when the task ends in `task.complete`; any other end restores the files as
 * they were at the start of the Attempt (#1440). Absent, writes take effect at
 * once and stay.
 */
export const AgentMemoryCommitSchema = z.literal('on-success');
export type AgentMemoryCommit = z.infer<typeof AgentMemoryCommitSchema>;

/**
 * How a `task.offer` starts its runtime session. `resume` continues the named
 * session; `fresh` lets the selected runtime mint one after start. It is
 * required, so an offer without a resume reference is never read as fresh.
 */
export const SessionSelectionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('resume'), sessionRef: z.string().min(1).max(512) }).strict(),
  z.object({ mode: z.literal('fresh') }).strict(),
]);
export type SessionSelection = z.infer<typeof SessionSelectionSchema>;

/**
 * The fields both `task.offer` branches carry. Every offer binds a durable
 * host-owned Agent (`agentRef`). Each optional field is gated on its own
 * device flag (`wire-additions.ts`); the offer is strict, so a daemon that does
 * not know a field stops its cursor instead of stripping it.
 *
 * `agentMemory` selects the Agent memory of this one task (see
 * {@link AgentMemorySelectionSchema}); absent keeps the daemon admission.
 * `preparation` names an already-counted prepared Execution (see
 * {@link offerRule}): every value under it is the Host re-presenting what the
 * device already told it, and the device declines non-retryably on any
 * difference from its own record. `agentMemoryCommit` (see
 * {@link AgentMemoryCommitSchema}) is for a writer: a reader runs beside the
 * writer, so its restore would overwrite that writer's work.
 */
const OFFER_FIELDS = {
  agentRef: AgentRefSchema,
  session: SessionSelectionSchema,
  images: InputImagesSchema.optional(),
  preparation: InputPreparationOfferBindingSchema.optional(),
  agentMemory: AgentMemorySelectionSchema.optional(),
  agentMemoryCommit: AgentMemoryCommitSchema.optional(),
  nativeSessions: z.strictObject({ fromMs: z.number().int(), toMs: z.number().int() })
    .refine(window => window.fromMs <= window.toMs, { message: 'nativeSessions requires fromMs <= toMs' }).optional(),
  homeAccess: AgentHomeAccessSchema.optional(),
  requiredToolsets: RequiredToolsetsSchema.optional(),
  requiredSkills: RequiredSkillsSchema.optional(),
  target: ExecutionTargetSchema,
  terminalProjection: TerminalProjectionSelectionSchema.optional(),
  limits: z
    .object({
      maxDurationMs: z.number().int().positive().optional(),
    })
    .strict()
    .optional(),
  egressPolicy: AgentEgressPolicySchema.optional(),
  messageEgress: AgentMessageEgressRequirementSchema.optional(),
};

type OfferRuleInput = {
  readonly instruction?: unknown;
  readonly images?: unknown;
  readonly coordinator?: true;
  readonly homeAccess?: AgentHomeAccess;
  readonly nativeSessions?: unknown;
  readonly requiredSkills?: unknown;
  readonly session: SessionSelection;
  readonly preparation?: unknown;
  readonly agentMemory?: AgentMemorySelection;
  readonly egressPolicy?: unknown;
  readonly messageEgress?: unknown;
  readonly routineRef?: unknown;
};

/**
 * The cross-field rules of a `task.offer`, for `superRefine`:
 *
 * - A prepared offer (`preparation`) carries neither `instruction`, `images`,
 *   nor `requiredSkills`. The frozen envelope in the prepared record already
 *   owns the request. It never resumes, and it selects a prepared `agentMemory`
 *   mode.
 * - A plaintext offer that is not prepared carries an `instruction`. A sealed
 *   offer's instruction is checked by {@link sealedOfferRule}.
 * - Only an ordinary plaintext writer offer can select coordinator mode.
 * - A fresh or prepared offer carries an `egressPolicy`; `messageEgress` needs one.
 * - A `routineRef` names an execution, so it needs a fresh session.
 *
 * Structural rules live here; a violation stops the receiving cursor. Semantic cross-field rules live only in `offerSelectionViolation`, which the Host offer schemas and the daemon both run.
 */
function offerRule(payload: OfferRuleInput, ctx: z.RefinementCtx, plaintext: boolean): void {
  const { instruction, session, preparation, agentMemory, egressPolicy, messageEgress, routineRef } = payload;
  if (preparation !== undefined) {
    for (const field of ['instruction', 'images', 'requiredSkills'] as const) {
      if (payload[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message: `a prepared offer carries no ${field}` });
    }
    if (session.mode !== 'fresh') ctx.addIssue({ code: 'custom', path: ['session'], message: 'a prepared offer never resumes' });
    if (!PreparedAgentMemoryModeSchema.safeParse(agentMemory).success) {
      ctx.addIssue({ code: 'custom', path: ['agentMemory'], message: 'a prepared offer selects a prepared agentMemory mode' });
    }
  } else if (plaintext && instruction === undefined) {
    ctx.addIssue({ code: 'custom', path: ['instruction'], message: 'an offer that is not prepared carries an instruction' });
  }
  if (payload.coordinator && (preparation !== undefined || payload.homeAccess !== undefined || payload.nativeSessions !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['coordinator'], message: 'coordinator requires an ordinary writer offer' });
  }
  if ((preparation !== undefined || session.mode === 'fresh') && egressPolicy === undefined) {
    ctx.addIssue({ code: 'custom', path: ['egressPolicy'], message: 'a fresh or prepared offer carries an egressPolicy' });
  }
  if (messageEgress !== undefined && egressPolicy === undefined) {
    ctx.addIssue({ code: 'custom', path: ['messageEgress'], message: 'messageEgress needs an egressPolicy' });
  }
  if (routineRef !== undefined && session.mode !== 'fresh') {
    ctx.addIssue({ code: 'custom', path: ['routineRef'], message: 'a routine occurrence is an execution, so it needs a fresh session' });
  }
}

const OFFER_SELECTION_RULES = ['agent_memory_selection_invalid', 'native_sessions_selection_invalid'] as const;
/** A semantic offer selection rule; also the `task.decline` code a device sends when the rule fails. */
export type OfferSelectionRule = (typeof OFFER_SELECTION_RULES)[number];
export type OfferSelectionViolation = { readonly rule: OfferSelectionRule; readonly path: readonly string[]; readonly message: string };

/** Whether an offer target names Pi explicitly: the built-in Pi runtime or a Pi model lane. */
export function targetsPi(target: { readonly lane: string; readonly harnessId?: string } | undefined): boolean {
  return target?.lane === 'harness' && target.harnessId === 'pi';
}

/**
 * The single definition of the offer selection rules. The Host offer schemas
 * report a violation as an issue whose `params.rule` is the rule; the daemon
 * declines with `code` equal to the rule. Only the first violation is
 * returned; the check order is the "Offer selection rules" table in
 * docs/protocol.md §3.2.
 */
export function offerSelectionViolation(payload: {
  readonly session?: { readonly mode: string };
  readonly homeAccess?: AgentHomeAccess;
  readonly agentMemory?: AgentMemorySelection;
  readonly agentMemoryCommit?: unknown;
  readonly nativeSessions?: unknown;
  readonly terminalProjection?: { readonly mode: string };
  readonly preparation?: unknown;
  readonly requiredToolsets?: unknown;
  readonly requiredSkills?: unknown;
  readonly messageEgress?: unknown;
  readonly target?: { readonly lane: string; readonly runtimeId?: string };
}): OfferSelectionViolation | undefined {
  const { session, homeAccess, agentMemory, agentMemoryCommit } = payload;
  if (homeAccess === 'memory-reader' && (agentMemory === 'read-write' || agentMemory === 'read-write-if-admitted')) {
    return { rule: 'agent_memory_selection_invalid', path: ['agentMemory'], message: `agentMemory ${agentMemory} requires a writer; a memory-reader Attempt reads memory only` };
  }
  if (agentMemoryCommit !== undefined && homeAccess === 'memory-reader') {
    return { rule: 'agent_memory_selection_invalid', path: ['agentMemoryCommit'], message: 'agentMemoryCommit needs a writer; a memory-reader Attempt reads the live files' };
  }
  if (payload.nativeSessions !== undefined) {
    // nativeSessions runs only a fresh memory-only Pi task, without other tool or output lanes.
    const rule = 'native_sessions_selection_invalid';
    if (!targetsPi(payload.target)) return { rule, path: ['target'], message: 'nativeSessions needs an explicit Pi target' };
    if (session?.mode !== 'fresh') return { rule, path: ['session'], message: 'nativeSessions needs a fresh session' };
    if (agentMemory !== 'none') return { rule, path: ['agentMemory'], message: 'nativeSessions needs agentMemory none' };
    if (payload.terminalProjection !== undefined && payload.terminalProjection.mode !== 'none') {
      return { rule, path: ['terminalProjection'], message: 'nativeSessions forbids terminal projection' };
    }
    for (const field of ['agentMemoryCommit', 'homeAccess', 'preparation', 'requiredToolsets', 'requiredSkills', 'messageEgress'] as const) {
      if (payload[field] !== undefined) return { rule, path: [field], message: `nativeSessions forbids ${field}` };
    }
  }
  return undefined;
}

/** The plaintext branch of `task.offer`, before its cross-field rules. */
const TaskOfferPlainFields = z
  .object({
    ...NO_SEALED_MEMBER,
    routineRef: z.never().optional(),
    instruction: z.union([z.string(), InstructionBlobRefSchema]).optional(),
    coordinator: z.literal(true).optional(),
    ...OFFER_FIELDS,
  })
  .strict();

/**
 * The sealed branch of `task.offer`, before its rules. `sealing` marks it: the
 * task's frozen sealing policy. When the policy includes `task-input`,
 * `instruction` and `images` move into `sealed` (or `sealed` is a routine
 * template named by `routineRef`); otherwise the input stays plaintext and
 * only the output is sealed. A prepared Execution is never sealed (`SEALED_SPLIT_TABLE` forbids
 * `preparation`).
 */
const TaskOfferSealedFields = z
  .object({
    instruction: z.union([z.string(), InstructionBlobRefSchema]).optional(),
    sealing: TaskSealingSchema,
    sealed: SealedTaskInputSchema.optional(),
    routineRef: RoutineRefSchema.optional(),
    ...OFFER_FIELDS,
    preparation: z.never().optional(),
  })
  .strict();

/** server -> daemon: a `task.offer` of a task that is not sealed. */
export const TaskOfferPlainPayloadSchema = TaskOfferPlainFields.superRefine((payload, ctx) => offerRule(payload, ctx, true));
export type TaskOfferPlainPayload = z.infer<typeof TaskOfferPlainPayloadSchema>;

/** server -> daemon: a `task.offer` of a sealed task. */
export const TaskOfferSealedPayloadSchema = TaskOfferSealedFields.superRefine((payload, ctx) => {
  offerRule(payload, ctx, false);
  sealedOfferRule(payload, ctx);
});
export type TaskOfferSealedPayload = z.infer<typeof TaskOfferSealedPayloadSchema>;

/**
 * server -> daemon: the one task-opening offer. Both branches are strict, so a
 * field this decoder does not know stops the daemon's cursor (the long-poll
 * treats it like an unknown type) instead of being stripped. The plaintext
 * branch comes first and refuses `sealing`, so a sealed offer always takes the
 * sealed branch; narrow with `payload.sealing !== undefined`.
 */
export const TaskOfferPayloadSchema = z.union([
  TaskOfferPlainPayloadSchema as typeof TaskOfferPlainPayloadSchema,
  TaskOfferSealedPayloadSchema as typeof TaskOfferSealedPayloadSchema,
]);
export type TaskOfferPayload = z.infer<typeof TaskOfferPayloadSchema>;

const EGRESS_SAFE_VALUE = z
  .json()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 256 * 1024,
    'egress payload exceeds 256KiB',
  );
const EGRESS_SESSION_REF = z.string().min(1).max(512);

/** Daemon -> cloud: one durable reliable-lane item, forwarded as the Agent produced it. */
export const AgentEgressReliablePayloadSchema = z
  .object({
    agentRef: AgentRefSchema,
    sessionRef: EGRESS_SESSION_REF,
    policyRevision: AgentEgressPolicyRevisionSchema,
    eventId: z.uuid(),
    cursor: z.number().int().positive(),
    payload: EGRESS_SAFE_VALUE,
    contentHash: AgentEgressContentHashSchema,
    byteCount: z.number().int().nonnegative().max(256 * 1024),
  })
  .strict();
export type AgentEgressReliablePayload = z.infer<typeof AgentEgressReliablePayloadSchema>;

/** Cloud -> daemon: exact acknowledgement for one reliable egress record. */
export const AgentEgressAckPayloadSchema = z
  .object({
    agentRef: AgentRefSchema,
    sessionRef: EGRESS_SESSION_REF,
    policyRevision: AgentEgressPolicyRevisionSchema,
    eventId: z.uuid(),
    cursor: z.number().int().positive(),
    receiptId: z.uuid(),
  })
  .strict();
export type AgentEgressAckPayload = z.infer<typeof AgentEgressAckPayloadSchema>;

const AGENT_MESSAGE_BODY = z.string().min(1).refine(
  (value) => new TextEncoder().encode(value).byteLength <= AGENT_MESSAGE_MAX_BYTES,
  `Agent message body exceeds ${AGENT_MESSAGE_MAX_BYTES} bytes`,
);

/** Daemon -> server: one Agent-authored message, independent from task activity. */
/** Display-only text. Offsets count UTF-8 bytes within one revision. */
export const AgentMessageDraftPayloadSchema = z.object({
  agentRef: AgentRefSchema,
  revision: z.number().int().min(1),
  offset: z.number().int().nonnegative(),
  text: z.string().refine(
    value => new TextEncoder().encode(value).byteLength <= AGENT_MESSAGE_DRAFT_FRAME_MAX_BYTES,
    `Agent message draft frame exceeds ${AGENT_MESSAGE_DRAFT_FRAME_MAX_BYTES} bytes`,
  ),
  overflow: z.literal(true).optional(),
}).strict();

/** The fields of an Agent message that every branch carries in plaintext. */
const AGENT_MESSAGE_IDENTITY = {
  agentRef: AgentRefSchema,
  sessionRef: EGRESS_SESSION_REF,
  contract: AgentMessageContractSchema,
  messageId: z.uuid(),
  cursor: z.number().int().positive(),
};

/** Daemon -> server: one Agent message in plaintext. */
export const AgentMessagePublishPlainPayloadSchema = z
  .object({
    ...AGENT_MESSAGE_IDENTITY,
    contentType: AgentMessageContentTypeSchema,
    body: AGENT_MESSAGE_BODY,
    contentHash: AgentEgressContentHashSchema,
    byteCount: z.number().int().positive().max(AGENT_MESSAGE_MAX_BYTES),
    ...NO_SEALED_MEMBER,
  })
  .strict()
  .superRefine((value, context) => {
    const actual = new TextEncoder().encode(value.body).byteLength;
    if (actual !== value.byteCount) {
      context.addIssue({ code: 'custom', path: ['byteCount'], message: 'byteCount must equal UTF-8 body bytes' });
    }
  });
export type AgentMessagePublishPlainPayload = z.infer<typeof AgentMessagePublishPlainPayloadSchema>;

/**
 * Daemon -> server: one Agent message of a task whose `sealing` lists
 * `agent-message` (#1045 C2). `body` is sealed; `contentHash` and
 * `byteCount` are not carried, and `messageId` and `cursor` name the write in
 * the AAD and the content MAC. Gated on `sealed-payload-v2`.
 */
export const AgentMessagePublishSealedPayloadSchema = z
  .object({ ...AGENT_MESSAGE_IDENTITY, contentType: AgentMessageContentTypeSchema, sealed: SealedAgentMessageSchema })
  .strict();
export type AgentMessagePublishSealedPayload = z.infer<typeof AgentMessagePublishSealedPayloadSchema>;

/** Narrow with `payload.sealed !== undefined`; the plaintext branch's `sealed` is `never`. */
export const AgentMessagePublishPayloadSchema = z.union([
  AgentMessagePublishPlainPayloadSchema as typeof AgentMessagePublishPlainPayloadSchema,
  AgentMessagePublishSealedPayloadSchema as typeof AgentMessagePublishSealedPayloadSchema,
]);
export type AgentMessagePublishPayload = z.infer<typeof AgentMessagePublishPayloadSchema>;

const AGENT_MESSAGE_DISPOSITION = {
  ...AGENT_MESSAGE_IDENTITY,
  outcome: z.enum(['accepted', 'held', 'refused']),
  receiptId: z.uuid(),
  reasonCode: z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u).optional(),
};

/** Server -> daemon: the disposition of a plaintext message, naming its `contentHash`. */
export const AgentMessageDispositionPlainPayloadSchema = z
  .object({ ...AGENT_MESSAGE_DISPOSITION, contentHash: AgentEgressContentHashSchema, contentMac: z.never().optional() })
  .strict();

/**
 * Server -> daemon: the disposition of a sealed message (#1045 C2). It names
 * the message by its sealed member's `contentMac`, because the sealed message
 * carries no `contentHash`. Gated on `sealed-payload-v2`.
 */
export const AgentMessageDispositionSealedPayloadSchema = z
  .object({
    ...AGENT_MESSAGE_DISPOSITION,
    contentMac: SealedAgentMessageSchema.shape.contentMac,
    contentHash: z.never().optional(),
  })
  .strict();

/** Narrow with `payload.contentMac !== undefined`. */
export const AgentMessageDispositionPayloadSchema = z.union([
  AgentMessageDispositionPlainPayloadSchema as typeof AgentMessageDispositionPlainPayloadSchema,
  AgentMessageDispositionSealedPayloadSchema as typeof AgentMessageDispositionSealedPayloadSchema,
]);
export type AgentMessageDispositionPayload = z.infer<typeof AgentMessageDispositionPayloadSchema>;

const AGENT_CONTENT_TARGET = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\u0000-\u001f\u007f]+$/u, 'content target must not contain control characters')
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.includes('\\') &&
      value.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..'),
    'content target must be a portable relative path without dot segments',
  );
const AGENT_CONTENT_CWD = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\u0000-\u001f\u007f]+$/u, 'cwd must not contain control characters')
  .regex(/^(?:\/|[A-Za-z]:[\\/])/u, 'cwd must be absolute');

/** Server -> daemon: one exact, independently-capability-gated content read. */
export const AgentContentReadPayloadSchema = z
  .object({
    requestId: z.uuid(),
    surface: AgentContentReadSurfaceSchema,
    actor: AgentContentActorSchema,
    agentRef: AgentRefSchema,
    sessionRef: EGRESS_SESSION_REF,
    runtime: RuntimeIdSchema,
    cwd: AGENT_CONTENT_CWD,
    policyRevision: AgentEgressPolicyRevisionSchema,
    target: AGENT_CONTENT_TARGET,
    mimeType: AgentContentMimeTypeSchema,
    decodeAs: AgentContentDecodeAsSchema,
    policy: ContentReadPolicySchema,
  })
  .strict();
export type AgentContentReadPayload = z.infer<typeof AgentContentReadPayloadSchema>;

/** Daemon -> cloud: durable, content-free content-read audit fact. */
export const AgentContentReceiptPayloadSchema = z.discriminatedUnion('decision', [
  z
    .object({
      requestId: z.uuid(),
      /** Stable reliable-delivery identity. Content receipts use their requestId. */
      eventId: z.uuid(),
      /** Stable positive cursor allocated by the durable Agent spool. */
      cursor: z.number().int().positive(),
      surface: AgentContentReadSurfaceSchema,
      actor: AgentContentActorSchema,
      agentRef: AgentRefSchema,
      sessionRef: EGRESS_SESSION_REF,
      runtime: RuntimeIdSchema,
      cwd: AGENT_CONTENT_CWD,
      policyRevision: AgentEgressPolicyRevisionSchema,
      target: AGENT_CONTENT_TARGET,
      mimeType: AgentContentMimeTypeSchema,
      decodeAs: AgentContentDecodeAsSchema,
      decision: z.literal('allowed'),
      byteCount: z.number().int().nonnegative(),
      contentHash: AgentEgressContentHashSchema,
      blobRef: BlobRefSchema,
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      eventId: z.uuid(),
      cursor: z.number().int().positive(),
      surface: AgentContentReadSurfaceSchema,
      actor: AgentContentActorSchema,
      agentRef: AgentRefSchema,
      sessionRef: EGRESS_SESSION_REF,
      runtime: RuntimeIdSchema,
      cwd: AGENT_CONTENT_CWD,
      policyRevision: AgentEgressPolicyRevisionSchema,
      target: AGENT_CONTENT_TARGET,
      mimeType: AgentContentMimeTypeSchema,
      decodeAs: AgentContentDecodeAsSchema,
      decision: z.literal('denied'),
      byteCount: z.literal(0),
      /** Open (#1121): a well-formed reason this version does not know is accepted and kept verbatim. */
      reason: z.union([AgentContentReadDenialReasonSchema, unrecognizedToken(AgentContentReadDenialReasonSchema.options)]),
    })
    .strict(),
]).superRefine((value, ctx) => {
  if (value.decision !== 'allowed') return;
  if (value.blobRef.size !== value.byteCount) {
    ctx.addIssue({ code: 'custom', path: ['blobRef', 'size'], message: 'blobRef size must equal byteCount' });
  }
  if (value.blobRef.contentHash !== value.contentHash) {
    ctx.addIssue({ code: 'custom', path: ['blobRef', 'contentHash'], message: 'blobRef contentHash must equal contentHash' });
  }
  if (value.blobRef.contentType !== value.mimeType) {
    ctx.addIssue({ code: 'custom', path: ['blobRef', 'contentType'], message: 'blobRef contentType must equal mimeType' });
  }
});
export type AgentContentReceiptPayload = z.infer<typeof AgentContentReceiptPayloadSchema>;

/**
 * Server -> daemon: one task-free exact-device Agent-home projection.
 *
 * `agentRef.profileRevision` is the projection contract's canonical comparable
 * revision. It is validated without interpreting the opaque product
 * projection, whose fields are never inspected for product semantics.
 * `hostRevision` (absent means 0) breaks a `profileRevision` tie; a payload
 * carrying it needs the `agent-home-projection-host-revision` device flag.
 */
export const AgentHomeProjectionPayloadSchema = z
  .object({
    requestId: z.uuid(),
    agentRef: AgentHomeProjectionAgentRefSchema,
    hostRevision: AgentHomeProjectionHostRevisionSchema.optional(),
    projectionHash: AgentHomeProjectionHashSchema,
    projection: AgentHomeProjectionValueSchema,
  })
  .strict();
export type AgentHomeProjectionPayload = z.infer<typeof AgentHomeProjectionPayloadSchema>;

/**
 * Server -> daemon: a Host-approved Agent memory intent is waiting for this
 * device (capability `agent-memory-intent.v1`, see `agent-memory-intent.ts`).
 *
 * `.strict()` and exactly two fields. There is deliberately no path, operation,
 * revision or content: the device fetches the immutable intent from the Host
 * under its own device authentication, so a mailbox row or journal line never
 * holds memory content. `agentRef` routes the home lease and the local ledger
 * and must equal the fetched intent's `agentRef`.
 */
export const AgentMemoryIntentAvailablePayloadSchema = z
  .object({
    intentId: z.uuid(),
    agentRef: AgentHomeProjectionAgentRefSchema,
  })
  .strict();
export type AgentMemoryIntentAvailablePayload = z.infer<typeof AgentMemoryIntentAvailablePayloadSchema>;

/**
 * The inlined form of `agent.input.preparation`'s authorized context document.
 *
 * Bounded by the SAME `MAX_INLINE_BYTES` (64 KiB) every other inlined artifact
 * on this wire is bounded by — there is no preparation-specific enlargement.
 * Anything larger uses the blob-ref form below, exactly the way a large task
 * instruction does; it is never implicitly chunked.
 */
const InputPreparationInlineContextSchema = z
  .object({
    inline: z
      .string()
      .refine(isWithinInlineByteLimit, `inline context must not exceed ${MAX_INLINE_BYTES} UTF-8 bytes`),
  })
  .strict();

/**
 * The out-of-band form. `contentHash` is stated a second time next to the
 * `BlobRef` on purpose and must equal it: the device verifies the DECODED
 * bytes against this field, so a blob store that serves different bytes under
 * the same id is caught locally rather than compiled.
 */
const InputPreparationBlobContextSchema = z
  .object({ blobRef: BlobRefSchema, contentHash: InputPreparationContentHashSchema })
  .strict()
  .superRefine((value, ctx) => {
    if (value.blobRef.contentHash !== value.contentHash) {
      ctx.addIssue({
        code: 'custom',
        path: ['blobRef', 'contentHash'],
        message: 'blobRef contentHash must equal contentHash',
      });
    }
  });

/**
 * Server -> daemon: one task-free, exact-device remote input preparation.
 *
 * Distinct message type rather than an optional field on an existing one, for
 * the same N/N-1 reason the Agent offers are: an optional field could be
 * legally STRIPPED by a daemon that predates this contract, which would then
 * answer as though a preparation it never performed had somehow been handled.
 * An unknown type (`parseMessage` -> `UnknownMessageTypeError`) is not skipped
 * cleanly either: on long-poll it freezes the cursor, so the enqueue capability
 * gate is the compatibility boundary.
 *
 * What is deliberately NOT here (§17 B): `tools`, `toolExecutors`, runtime or
 * compiler identity, `tenantId` and `deviceId`. The first three are local
 * observations; the last two come from the device's own authenticated record,
 * never from the payload — a sender that could name them could redirect a
 * preparation's binding to a device it does not own.
 *
 * `deadlineAt` may only ever be TIGHTENED locally: the device clamps to
 * `min(deadlineAt - now, limits.preparationDeadlineMs)`, so a generous Host
 * deadline cannot enlarge a configured local bound.
 */
export const AgentInputPreparationPayloadSchema = z
  .object({
    agentMemory: PreparedAgentMemoryModeSchema,
    requestId: z.uuid(),
    agentRef: AgentRefSchema,
    profileId: InputPreparationProfileIdSchema,
    policyRevision: InputPreparationPolicyRevisionSchema,
    source: InputPreparationSourceSchema,
    selection: InputPreparationSelectionSchema,
    deadlineAt: z.iso.datetime({ offset: true }),
    context: z.union([InputPreparationInlineContextSchema, InputPreparationBlobContextSchema]),
    requiredToolsets: ToolsetSelectionSchema,
    /**
     * The Host's accounting ruling for this preparation, carried verbatim onto
     * the receipt's binding. Optional and defaulted NOWHERE: a payload that
     * omits it produces a receipt that says `accounting_policy_missing`, which
     * is the honest answer — the device rules on no residual key by itself.
     */
    accountingPolicyRef: InputPreparationAccountingPolicyRefSchema.optional(),
  })
  .strict();
export type AgentInputPreparationPayload = z.infer<typeof AgentInputPreparationPayloadSchema>;

/**
 * server -> daemon: approve a pending `task.await_approval` request.
 *
 * Semantics (M1 gap #3): the server's own state is authoritative on its own
 * action — calling the server-side `approve()` API moves the task record
 * `AwaitApproval -> Running` immediately. This wire message is a best-effort
 * *notification* telling the daemon to resume the paused runtime session; the
 * daemon does not send a dedicated ack. Its outcome is observable through the
 * task's existing message stream (e.g. `task.progress` resuming, or
 * `task.fail`/`task.cancelled` if resuming turns out to be impossible) — no
 * new ack message type is introduced. See docs/protocol.md "Approval flow".
 *
 * `approvalId` (required since v4): the SPECIFIC pending approval this
 * decision resolves. The daemon compares it against its own
 * currently-dispatched approval id (`ActiveTask.pendingApprovalId`,
 * `packages/client`'s `task-runner.ts`) and treats a mismatch as a stale,
 * audit-only no-op, so a late decision never lands on the task's next
 * approval — see `TaskRunner.handleApprove`.
 */
export const TaskApprovePayloadSchema = z.object({
  approvalId: z.string().min(1),
});

/**
 * server -> daemon: reject a pending `task.await_approval` request.
 *
 * Same best-effort-notification semantics as `task.approve` (M1 gap #3): the
 * server moves its own record `AwaitApproval -> Failed` immediately; this
 * message just tells the daemon to stop, and the daemon reports the outcome
 * via its existing `task.fail` terminal message.
 *
 * `approvalId` (required since v4): same targeting as
 * `TaskApprovePayloadSchema.approvalId` above, applied to the reject path
 * (`TaskRunner.handleReject`).
 */
export const TaskRejectPayloadSchema = z.object({
  reason: z.string().optional(),
  approvalId: z.string().min(1),
});

/**
 * server -> daemon: cancel a task in any non-terminal state.
 *
 * Same best-effort-notification semantics (M1 gap #3): the server moves its
 * own record to `Cancelled` immediately on its own action and does not wait
 * for a daemon ack; this message just tells the daemon to stop local work.
 * The daemon reports the outcome via the explicit `task.cancelled` terminal
 * message (M1 gap #6) — not `task.fail`.
 */
export const TaskCancelPayloadSchema = z.object({
  reason: z.string().optional(),
});

/**
 * The most UTF-8 bytes a plaintext `task.steer` text carries (wire v7). A
 * sender refuses a longer text before it enqueues the steer. A sealed steer's
 * plaintext is not checked on the device: it is opened after delivery.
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

// ---------------------------------------------------------------------------
// daemon -> server: task.*
//
// Every type in this section carries a *required* envelope `task_id` (M1 gap
// #1 — these all route by task id). Envelope `seq` (the redelivery cursor)
// stays optional in this direction: M1 only specifies at-least-once
// server->daemon redelivery, not a daemon->server one (see
// docs/protocol.md).
// ---------------------------------------------------------------------------

/** Maximum offer admission duration, and of each phase in it (seven days). */
export const OFFER_ADMISSION_MAX_DURATION_MS = 604_800_000;
const OfferAdmissionDurationSchema = z.number().int().nonnegative().max(OFFER_ADMISSION_MAX_DURATION_MS);
/**
 * #1014: how long this device spent admitting an offer, in milliseconds of its
 * monotonic clock, from receiving the offer to sending the claim or decline
 * that ends admission. A phase is present only when it ran; the time no phase
 * names is `totalMs` minus their sum.
 */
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
 * daemon -> server: claim an offered task (idempotent CAS on the server
 * side). `taskId` used to be duplicated here; it is now carried only by the
 * envelope's `task_id` (M1 gap #7).
 *
 * Claiming no longer implies the task is `Running` (M1 gap #2) — see
 * `task.started`.
 *
 * `executor` is the advertised harness identity selected for the task. For
 * an `auto` target the device picks among advertised harnesses that support
 * `device-default`, in device preference order. See {@link ClaimedExecutorSchema}.
 *
 * `capabilities` (S0/D-4, additive-minor — docs/protocol.md §2.4): the
 * TASK-level capability authority — what the claiming adapter reported about
 * itself at the moment it took this task, reusing `RuntimeCapabilitiesSchema`
 * (above) rather than introducing a second capability shape. Same source of
 * truth as `conn.hello.harnesses[].capabilities`, different scope: `conn.hello`
 * is CONNECTION-level discovery ("what could this device run"), which no
 * server-side task control decision may read, because it describes a device,
 * not the adapter that claimed this task. This field is task-shaped: it shares a lifecycle with
 * the task↔runtime binding the claim itself establishes, so a control gate
 * (`steerTask()`, `packages/server`'s `hub.ts`) can key off it and stay
 * correct across reconnects, adapter-set changes, and transports. Plain
 * optional property on this `z.object()`. A consumer that gates on it must
 * fail closed on absence.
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

/**
 * daemon -> server: explicit `Claimed -> Running` transition (M1 gap #2).
 * A `task.claim` no longer implies the task started running; the daemon
 * sends this once it has actually started the runtime session for the task.
 */
export const TaskStartedPayloadSchema = z.object({});

/**
 * daemon -> server: decline an offer *before* claiming it (M1 gap #5) — e.g.
 * no compatible/available runtime. Fail-closed rejections must use this instead of silently
 * dropping the offer.
 *
 * Decision (see docs/protocol.md "Declined vs. Failed" for the full
 * writeup): declining does *not* introduce a new `Declined` terminal state.
 * It maps onto the existing `Failed` state via a new `Offered -> Failed`
 * transition. `reason`/`retryable` intentionally mirror `TaskFailPayload`
 * semantics, because a pre-claim decline and a post-claim failure are the same
 * outcome from the dispatcher's point of view (this attempt produced no
 * result; here's whether retrying — e.g. offering to a different device —
 * makes sense), and keeping the state machine minimal avoids forking every
 * terminal-state consumer into "Failed or Declined, handle both".
 */
const HOME_DECLINE_CODES = ['agent_home_writer_busy', 'agent_home_reader_busy'] as const;
/**
 * Wire v7: the offer admission outcomes that were a `<code>: ` prefix of the
 * decline `reason`, and `runtime_unavailable`, which devices already sent as
 * a code. Each names device state, never user content.
 */
const OFFER_ADMISSION_DECLINE_CODES = [
  'invalid_request',
  'model_unavailable',
  'runtime_unavailable',
  'offer_capability_missing',
  'preparation_store_unavailable',
  'agent_memory_commit_unavailable',
  'agent_memory_unavailable',
  'tool_authorization_unsupported',
  'cloud_runtime_enforcement_unsupported',
  'file_scope_conflicts_with_all',
  'file_scope_unsupported',
  /** The offer names a `bot-turn-outcome.*` result contract that this build does not implement (`unknownSdkResultContract`). */
  'result_contract_unknown',
] as const;
/**
 * Every `task.decline` code this version knows (wire v7). The input
 * preparation rejections and the prepared-offer refusals are referenced from
 * their own vocabularies. A code names device state: on a sealed task it
 * stays plaintext while `reason` is sealed, so no code is ever derived from
 * user content. Append-only.
 *
 * The wire code is open (#1121): a well-formed code this version does not
 * know is accepted and kept verbatim, so the decline is still recorded.
 * {@link readDeclineCode} is the typed reading.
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
 * The typed reason a runtime was unavailable before claim (#1103 D6).
 * Append-only: an unknown well-formed cause is accepted and kept verbatim
 * (#1121). The login-shell capture code travels only with
 * `environment_unavailable` (#1095); it is an open well-formed token so the
 * protocol never owns the client's closed environment-code list.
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
/**
 * #654: a sealed decline code names a fixed, non-retryable outcome and
 * carries no content, so its `reason` is the code itself. A free-text reason
 * or `retryable: true` never goes with it.
 */
const TaskDeclinePlainPayloadSchema = DeclineFields.refine(
  (p) => !(SEALED_DECLINE_CODES as readonly unknown[]).includes(p.code) || (p.reason === p.code && p.retryable !== true),
  { message: 'a sealed code needs reason === code, not retryable' },
).superRefine(permanentOfferDecline);

/**
 * daemon -> server: batch of normalized agent events.
 *
 * `events` elements are known-or-unknown (`AgentEventOrUnknownSchema` —
 * `agent-event.ts`), not bare `AgentEventSchema`: an unrecognized
 * event `type` must not fail the whole batch, since a peer running a newer
 * minor version may have emitted an additive event variant this schema
 * doesn't know about yet. See `agent-event.ts` for the full rationale and
 * `partitionAgentEvents`/`isKnownAgentEvent` for how consumers should skip
 * unknowns instead of choking on them.
 */
const TaskProgressPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  seq: z.number().int(),
  events: z.array(AgentEventOrUnknownSchema),
});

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
 * daemon -> server: task is blocked on an out-of-band approval.
 *
 * `approvalId` (required since v4): the daemon's own locally-generated
 * identity for THIS SPECIFIC pending approval (`ApprovalRegistry`,
 * `packages/client`'s `approvals.ts`). The server echoes it on the
 * `task.approve`/`task.reject` that decides this approval.
 */
const TaskAwaitApprovalPlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  summary: z.string(),
  approvalId: z.string().min(1),
});

/**
 * Hard cap (1 MiB) on a single `task.complete.document` (see
 * {@link TaskCompletePayloadSchema}), measured as the UTF-8 byte length of
 * its canonical JSON encoding — NOT as a node/key count, since a document is
 * schema-neutral and its object shape is unbounded by design.
 *
 * The cap is a REJECT-AT-BOUNDARY limit on both sides: a daemon that
 * produces an over-cap document reports `task.fail` instead of sending it,
 * and a server rejects an over-cap document at schema validation. It is
 * never truncated — a truncated JSON document is not valid JSON, so
 * "shrinking to fit" can only hand the consumer garbage.
 *
 * 1 MiB is the conservative ceiling declared by the first real consumer
 * (`docs/researches/2026-08-12-salesko-consumption-evidence.md` §1/§2:
 * smallest real frame 8.4 KiB, typical 48-96 KiB, 512 KiB comfortable).
 * Producers should stay at or under ~512 KiB (docs/protocol.md); the extra
 * headroom exists because raising a protocol cap later is additive while
 * lowering one is breaking. A result too big for this channel belongs in
 * `artifactRefs` (the multi-file/binary/oversized channel), not here.
 */
export const RESULT_DOCUMENT_MAX_BYTES = 1_048_576;

/**
 * Outcome of {@link checkResultDocument}.
 *
 * `bytes` is the measured canonical JSON UTF-8 byte length, present on both
 * the accept and the over-cap rejection so a caller can name the actual size
 * in a failure reason. `canonical` is the CANONICAL SNAPSHOT — the value a
 * sender must actually put on the wire; see {@link checkResultDocument}.
 */
export type ResultDocumentCheck = PlainJsonCheck;

/**
 * THE single authority for "is this a legal `task.complete.document`", and
 * the one place its canonical form is produced. `TaskCompletePayloadSchema`'s
 * own refinement calls it, and the daemon-side pre-send gate
 * (`packages/client`'s `task-runner.ts`) imports and calls the exact same
 * function rather than re-deriving any part of it: a daemon that measured or
 * judged a document even slightly differently from the server that validates
 * it would either reject documents the wire would have accepted, or hand the
 * server a payload it is about to reject after the runtime session already
 * ended.
 *
 * **The contract is: a document must be PLAIN JSON DATA.** Not "an object
 * that happens to survive `JSON.stringify`" — that bar is far too low, and
 * two concrete attacks/mistakes live under it:
 *
 *   1. `JSON.stringify` succeeding does not mean the value was preserved. An
 *      `undefined`-valued key, a `NaN`, a function-valued property, or a
 *      `Date` all serialize "successfully" while silently becoming something
 *      else (dropped, `null`, or a string). The result is a well-formed,
 *      under-cap document that is not what the producer had — a confidently
 *      wrong terminal result, the worst outcome this channel has.
 *   2. `toJSON(key)` receives the property key it is being serialized under,
 *      so an object can legally answer one way at the root (`key === ''`,
 *      where this function measures it) and a completely different way when
 *      nested inside the envelope payload (`key === 'document'`, where the
 *      codec actually serializes it). A root-only measurement is therefore
 *      not a bound on what goes on the wire at all. The same hole exists for
 *      any getter that answers differently on a second read.
 *
 * Both die together via the same mechanism. The steps:
 *
 *   1. `JSON.stringify` must succeed and not return `undefined`.
 *   2. Its UTF-8 byte length must be within {@link RESULT_DOCUMENT_MAX_BYTES}.
 *   3. `JSON.parse` that string — the CANONICAL SNAPSHOT. It is pure data:
 *      no `toJSON`, no getters, no prototype, nothing left that can answer
 *      differently a second time.
 *   4. The original must be structurally equal to the snapshot
 *      (`isSameJsonData`, `plain-json.ts`). Any mismatch means the value was not plain
 *      JSON data, and it is rejected rather than silently transformed.
 *
 * On success the snapshot is returned as `canonical`, and **every sender
 * must put THAT on the wire, never the original reference** — which is what
 * closes the contextual-`toJSON`/unstable-getter hole for good: pure data
 * serializes identically at the root and nested, so what was measured is
 * necessarily what is sent. The check is idempotent on pure data, so the
 * server re-running it on an already-parsed payload is a no-op that always
 * agrees.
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
 * A bounded, non-billing observation associated with one terminal runtime
 * outcome. It is optional on every terminal payload because the runtime may
 * produce no usage observation. `promptTokens` and `completionTokens` are values a runtime
 * reported in its last root observation; they are not a storage-accounting or
 * invoice authority.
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
 * The prepared-only terminal observation: what the runtime reported about the
 * provider calls of ONE prepared Execution, bound to the frozen request it
 * launched.
 *
 * - `requestDigest` — the frozen artifact's own request digest
 *   (`InputPreparationArtifactSummarySchema.requestDigest`), so the Host
 *   compares these numbers against exactly the D whose `requestBytes` it
 *   ruled on.
 * - `initialPromptTokens` — the prompt tokens of the FIRST provider call. It
 *   is the only call whose request is D; every later call is an ordinary tool
 *   continuation. Prompt tokens are the provider's whole prompt, cache reads
 *   and writes included.
 * - `maxPromptTokens` — the largest prompt of any provider call of the
 *   Execution, so `maxPromptTokens >= initialPromptTokens`.
 *
 * A separate field, deliberately NOT {@link TerminalInferenceUsageSchema}:
 * that one is telemetry and never task-state authority, while this one is the
 * evidence a Host checks its own budget ruling against. The device performs no
 * budget arithmetic over it. Strict, like every other control shape: an
 * unrecognized field is rejected, not stripped.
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
 * The task-free Agent-home projection (`agent.home_projection`) that the
 * device had already applied when an Agent Attempt started. The writer lease
 * keeps a new projection out of the home until the Attempt ends, so this is
 * the persona the Attempt ran with. The SDK does not compare it with the
 * offer's `agentRef.profileRevision`: the host decides whether a mismatch
 * matters. Absent when the task was not Agent-bound, or when the home had no
 * applied projection record.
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

/**
 * Memory-change evidence of one `memory-reader` Attempt. The device hashes
 * `MEMORY.md` and every file under `notes/` when the reader starts and again
 * at its terminal, and compares the two digests.
 *
 * - `unchanged`: the digests are equal.
 * - `reader-attributed`: the digests differ and no writer Attempt of the home
 *   overlapped this reader. A reader Attempt changed memory: this one, or
 *   another reader that overlapped it.
 * - `unattributed`: the digests differ and a writer Attempt overlapped this
 *   reader, so the change has no single source.
 * - `unmeasured`: the digest bound was exceeded, or a read failed.
 *
 * `paths` lists the changed files relative to the home, with `/` separators.
 * The device sees only Attempts it runs; a host that writes memory files
 * itself while readers run makes the attribution ambiguous. Absent on writer
 * terminals and on a claimed failure before the Attempt became active.
 */
export const TerminalAgentHomeMemoryChangeSchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('unchanged') }).strict(),
  z.object({ outcome: z.literal('reader-attributed'), paths: AgentHomeMemoryChangedPathsSchema }).strict(),
  z.object({ outcome: z.literal('unattributed'), paths: AgentHomeMemoryChangedPathsSchema }).strict(),
  z.object({ outcome: z.literal('unmeasured') }).strict(),
]);
export type TerminalAgentHomeMemoryChange = z.infer<typeof TerminalAgentHomeMemoryChangeSchema>;

/**
 * A writer terminal's resident `MEMORY.md` that a runtime left larger than
 * `RESIDENT_MEMORY_MAX_BYTES` with its own file tools (#1439): `byteCount` is
 * the file size at the terminal decision. The device reports it only for a
 * writer Attempt that became active, only when the file is a regular file over
 * the limit, and only to a server that advertises `resident-memory-over-limit`.
 * Absence does not mean the file is within the limit. The schema does not
 * compare `byteCount` with the limit, so lowering the limit later cannot make
 * an older receiver refuse the terminal. Nothing truncates the file.
 */
export const TerminalResidentMemoryOverLimitSchema = z.object({ byteCount: z.number().int().nonnegative() }).strict();
export type TerminalResidentMemoryOverLimit = z.infer<typeof TerminalResidentMemoryOverLimitSchema>;

/**
 * daemon -> server: task finished successfully.
 *
 * `document` (docs/protocol.md §7.2): the OPTIONAL
 * structured terminal result of the task — one JSON value the product on the
 * other side consumes as the task's actual output, as opposed to `summary`
 * (human-readable prose) or `artifactRefs` (files). Deliberately
 * `z.unknown()`: this SDK never understands, validates, or transforms the
 * product's own document schema — that validation belongs to the consumer.
 * The only constraints the wire imposes are the ones
 * {@link checkResultDocument} enforces: it must be PLAIN JSON DATA (equal to
 * its own JSON round trip — see that function for why "stringify succeeded"
 * is not enough), and its canonical JSON UTF-8 encoding must be at most
 * {@link RESULT_DOCUMENT_MAX_BYTES}. An over-cap document is REJECTED here,
 * never truncated (see that constant's own doc comment). A sender puts the
 * check's `canonical` snapshot on the wire, never the original object.
 *
 * Wire v3: every v3 server keeps this field, so no capability flag gates it
 * (the v2 `result-document` flag is gone). For a
 * `terminalProjection.mode: 'result-document'` offer it carries the outcome
 * the daemon validated against the offer's frozen schema
 * (`validateResultOutcome`, `result-schema.ts`, at most
 * `RESULT_OUTCOME_MAX_BYTES`).
 */
const TaskCompletePlainPayloadSchema = z.object({
  ...NO_SEALED_MEMBER,
  /**
   * Wire v7: the claimed executor, echoed. Required: a task completes only
   * from `Running`, so every completion follows a claim.
   */
  executor: ClaimedExecutorSchema,
  summary: z.string(),
  /**
   * The runtime's closing reply: the assistant text after the last tool
   * interaction, or the last whole message for a runtime whose `progress`
   * events are whole messages (Codex). `summary` keeps the whole run's text,
   * so a host reads the final answer here without parsing commentary out of
   * it. Absent when the run ended with no closing text. An older server strips
   * this optional field; the host then sees it absent and keeps `summary`.
   */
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

/** A runtime failure class this version knows (#869). `unknown` means the runtime gave no structured evidence. */
export const RuntimeFailureClassSchema = z.enum(RUNTIME_FAILURE_CLASSES);
export type RuntimeFailureClass = z.infer<typeof RuntimeFailureClassSchema>;

/** Whether a `quota` limit covers the whole account or one model (#1271). */
export const RuntimeQuotaScopeSchema = z.enum(RUNTIME_QUOTA_SCOPES);
export type RuntimeQuotaScope = z.infer<typeof RuntimeQuotaScopeSchema>;

const KNOWN_FAILURE_CLASSES: readonly string[] = [...RUNTIME_FAILURE_CLASSES, ...AGENT_MEMORY_START_REFUSALS];

/**
 * The machine-readable failure of a `task.fail` (#869); `reason` stays display
 * text. `resetsAt` (ISO 8601 UTC) and `scope` exist only on `quota`, and only
 * when the runtime reported them. `scope` is gated on the server's
 * `runtime-quota-scope` flag (#1271).
 *
 * A device-made Agent-memory start refusal carries one of
 * {@link AGENT_MEMORY_START_REFUSALS} (#1843).
 *
 * The class is open (#1121): a well-formed class this version does not know,
 * with whatever fields a newer device put beside it, is accepted and kept
 * verbatim, so the terminal is still recorded. {@link readTaskFailure} is the
 * typed reading.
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
  /**
   * Wire v7: the claimed executor, echoed. Optional on the wire. The server
   * requires it, equal to the claimed executor, on a failure after a claim. A
   * `recovery` report may name the executor its device admitted before a claim
   * the cloud never recorded; the server then only checks it against the
   * offer's target and records no claim (docs/protocol.md §3.1).
   */
  executor: ClaimedExecutorSchema.optional(),
  /**
   * Display text, bounded by `boundFailureReason` on every parse (#1124):
   * credentials redacted, at most `TASK_FAIL_REASON_MAX_BYTES` UTF-8 bytes.
   * `createEnvelope` and every decode apply it, so one place bounds every
   * sender and receiver. A longer reason is truncated, never refused.
   */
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

/**
 * daemon -> server: task ended in the `Cancelled` state (M1 gap #6) — either
 * in response to a server-sent `task.cancel`, or a cancellation the daemon
 * observed/decided locally (e.g. a local stop action) that the server didn't
 * initiate. This is the canonical way to report a `Cancelled` outcome; it
 * supersedes the M0 convention of `task.fail({ reason: 'cancelled' })`.
 *
 * This is deliberately its own message rather than folded into `task.fail`
 * (decision: prefer the explicit message — see docs/protocol.md) because
 * `Cancelled` is semantically distinct from `Failed`: one is an intentional
 * stop, the other an error. Overloading `task.fail` with a magic
 * `reason: 'cancelled'` string convention hid that distinction on the wire.
 *
 * Dual-purpose on receipt: if the server already moved its own record to
 * `Cancelled` (it initiated the cancel — M1 gap #3's "server state is
 * authoritative" rule), this is an idempotent no-op ack. If the server
 * hasn't yet (a locally-observed cancellation), this is the authoritative
 * trigger that moves `Claimed`/`Running`/`AwaitApproval -> Cancelled`.
 */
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

/** Why a device did not deliver a `task.steer` to the runtime (#2009). Append-only. */
export const STEER_REFUSAL_REASONS = ['input_too_large', 'steer_unsupported', 'task_not_active'] as const;
export type SteerRefusalReason = (typeof STEER_REFUSAL_REASONS)[number];

/**
 * daemon -> server (wire v7, #2009): the device received this `task.steer`
 * and did not deliver it to the runtime. It names the refused steer by its
 * envelope id and carries no content, so it is plaintext on a sealed task too.
 * Its envelope id is `steerRefusalEnvelopeId(steerMessageId)`, so every
 * replay of one refusal is the same envelope. The first reason recorded wins.
 *
 * `reason` is open (#1121), like the decline code: a later device may report
 * a reason this version does not know, and {@link readSteerRefusalReason}
 * reads it as `unknown` with the raw token kept.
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
 * daemon -> server: a pending `task.await_approval` was resolved entirely
 * LOCALLY on the device — the local control-socket `approvals.resolve` RPC,
 * a fail-closed `requestApproval` timeout, or a fail-closed eviction/finish
 * rejection (see `packages/client`'s `task-runner.ts`/`approvals.ts`) —
 * *without* a wire `task.approve`/`task.reject` ever having been exchanged
 * for it. Baseline since v4: the daemon reports every local resolution, and
 * this report is the server's only source for one; the server does not infer
 * a resolution from later task activity.
 *
 * Observability-class tolerance applies (not control/security — see the
 * freeze rule's asymmetry, `docs/protocol.md`): this is a daemon reporting
 * what it already did locally, not a payload that grants/denies anything on
 * its own — the receiving server's own state machine (`TASK_TRANSITIONS`,
 * `task-state.ts`) is still what decides whether the reported resolution is
 * legal to apply. Plain `z.object()` (not `.strict()`), same as every other
 * non-control payload in this file.
 *
 * `resolvedBy` is a single-value enum (`'local'`) rather than a bare string:
 * a later wave could add a DISTINCT value as a gated addition, while the
 * shape stays closed and typed today.
 */
export const TaskApprovalResolvedPayloadSchema = z.object({
  approvalId: z.string(),
  decision: z.enum(['approve', 'reject']),
  resolvedBy: z.enum(['local']),
  at: z.iso.datetime({ offset: true }),
});
export type TaskApprovalResolvedPayload = z.infer<typeof TaskApprovalResolvedPayloadSchema>;

// ---------------------------------------------------------------------------
// Sealed payload v1 (#654): the sealed branch of each sealable type
//
// A sealable type's payload is a union: the plaintext branch (which refuses
// `sealed` and `sealing`) and a strict sealed branch. The sealed branch is the
// plaintext fields without the ones `SEALED_SPLIT_TABLE` moves into the
// ciphertext or drops, plus `sealed`. The wire `type` stays plaintext. Each
// sealed branch is gated on `sealed-payload-v1` by its marker field
// (`wire-additions.ts`). `task.offer`'s branches are above.
// ---------------------------------------------------------------------------

/**
 * server -> daemon: sealed steering text. `steerId` names this steer in the
 * AAD and the content MAC, so the Host cannot replay an earlier steer of the
 * same task as a new one.
 */
export const TaskSteerSealedPayloadSchema = z.object({ steerId: z.uuid(), sealed: SealedTaskInputSchema }).strict();
export type TaskSteerSealedPayload = z.infer<typeof TaskSteerSealedPayloadSchema>;

/**
 * daemon -> server: `task.complete` of a sealed task. `summary`,
 * `finalMessage` and `document` are sealed. `artifactRefs` and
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

/** daemon -> server: `task.fail` of a sealed task. `reason` is sealed; `preparedObservation` is not carried in v1. */
export const TaskFailSealedPayloadSchema = TaskFailPlainPayloadSchema.omit({ reason: true, preparedObservation: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

/**
 * daemon -> server: `task.decline` of a sealed task with a sealed `reason`.
 * The sealed decline codes go only on the plaintext branch: a device that
 * cannot open or use the scope key often cannot seal a reply either.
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

/** daemon -> server: `task.cancelled` of a sealed task. `reason` is sealed. */
export const TaskCancelledSealedPayloadSchema = TaskCancelledPlainPayloadSchema.omit({ reason: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

/** daemon -> server: `task.progress` of a sealed task. `events` is sealed; `seq` names the batch. */
export const TaskProgressSealedPayloadSchema = TaskProgressPlainPayloadSchema.omit({ events: true })
  .extend({ sealed: SealedTaskOutputSchema })
  .strict();

/**
 * daemon -> server: an inline artifact of a sealed task. `inline` is sealed; a
 * blob artifact is not carried in v1. `artifactId` names the write in the AAD
 * and the content MAC, because two artifacts of one task may share a `name`.
 */
export const TaskArtifactSealedPayloadSchema = TaskArtifactPlainPayloadSchema.omit({ inline: true, blobRef: true })
  .extend({ artifactId: z.uuid(), sealed: SealedTaskOutputSchema })
  .strict();

/** daemon -> server: `task.await_approval` of a sealed task. `summary` is sealed; `approvalId` is required. */
export const TaskAwaitApprovalSealedPayloadSchema = TaskAwaitApprovalPlainPayloadSchema.omit({ summary: true })
  .extend({ approvalId: z.string().min(1), sealed: SealedTaskOutputSchema })
  .strict();

// Each sealable payload: the plaintext branch first, then the sealed branch.
// Narrow with `payload.sealed !== undefined`; the plaintext branch's `sealed` is `never`.
// Each member is written `X as typeof X` (see `MESSAGE_PAYLOAD_SCHEMAS`).

export const TaskSteerPayloadSchema = z.union([
  TaskSteerPlainPayloadSchema as typeof TaskSteerPlainPayloadSchema,
  TaskSteerSealedPayloadSchema as typeof TaskSteerSealedPayloadSchema,
]);

export const TaskDeclinePayloadSchema = z.union([
  TaskDeclinePlainPayloadSchema as typeof TaskDeclinePlainPayloadSchema,
  TaskDeclineSealedPayloadSchema as typeof TaskDeclineSealedPayloadSchema,
]);
export type TaskDeclinePayload = z.infer<typeof TaskDeclinePayloadSchema>;

export const TaskProgressPayloadSchema = z.union([
  TaskProgressPlainPayloadSchema as typeof TaskProgressPlainPayloadSchema,
  TaskProgressSealedPayloadSchema as typeof TaskProgressSealedPayloadSchema,
]);

export const TaskArtifactPayloadSchema = z.union([
  TaskArtifactPlainPayloadSchema as typeof TaskArtifactPlainPayloadSchema,
  TaskArtifactSealedPayloadSchema as typeof TaskArtifactSealedPayloadSchema,
]);
export type TaskArtifactPayload = z.infer<typeof TaskArtifactPayloadSchema>;

export const TaskAwaitApprovalPayloadSchema = z.union([
  TaskAwaitApprovalPlainPayloadSchema as typeof TaskAwaitApprovalPlainPayloadSchema,
  TaskAwaitApprovalSealedPayloadSchema as typeof TaskAwaitApprovalSealedPayloadSchema,
]);

export const TaskCompletePayloadSchema = z.union([
  TaskCompletePlainPayloadSchema as typeof TaskCompletePlainPayloadSchema,
  TaskCompleteSealedPayloadSchema as typeof TaskCompleteSealedPayloadSchema,
]);

export const TaskFailPayloadSchema = z.union([
  TaskFailPlainPayloadSchema as typeof TaskFailPlainPayloadSchema,
  TaskFailSealedPayloadSchema as typeof TaskFailSealedPayloadSchema,
]);
export type TaskFailPayload = z.infer<typeof TaskFailPayloadSchema>;

export const TaskCancelledPayloadSchema = z.union([
  TaskCancelledPlainPayloadSchema as typeof TaskCancelledPlainPayloadSchema,
  TaskCancelledSealedPayloadSchema as typeof TaskCancelledSealedPayloadSchema,
]);

// ---------------------------------------------------------------------------
// registry — single source of truth mapping message type -> payload schema
// ---------------------------------------------------------------------------

/**
 * Each value is written `X as typeof X`. The assertion is type-only (no
 * runtime code). It makes declaration emit name each schema (`typeof X`)
 * instead of copying its full type, which keeps the published `.d.ts` small.
 * Every new entry follows this rule. Entries are grouped by direction.
 */
export const MESSAGE_PAYLOAD_SCHEMAS = {
  'conn.hello': ConnHelloPayloadSchema as typeof ConnHelloPayloadSchema,
  'task.offer': TaskOfferPayloadSchema as typeof TaskOfferPayloadSchema,
  'agent.egress.ack': AgentEgressAckPayloadSchema as typeof AgentEgressAckPayloadSchema,
  'agent.message.disposition': AgentMessageDispositionPayloadSchema as typeof AgentMessageDispositionPayloadSchema,
  'agent.content.read': AgentContentReadPayloadSchema as typeof AgentContentReadPayloadSchema,
  'agent.home.projection': AgentHomeProjectionPayloadSchema as typeof AgentHomeProjectionPayloadSchema,
  'agent.input.preparation': AgentInputPreparationPayloadSchema as typeof AgentInputPreparationPayloadSchema,
  'provider.provisioning.available': ProviderProvisioningAvailablePayloadSchema as typeof ProviderProvisioningAvailablePayloadSchema,
  'agent.memory.intent.available': AgentMemoryIntentAvailablePayloadSchema as typeof AgentMemoryIntentAvailablePayloadSchema,
  'task.approve': TaskApprovePayloadSchema as typeof TaskApprovePayloadSchema,
  'task.reject': TaskRejectPayloadSchema as typeof TaskRejectPayloadSchema,
  'task.cancel': TaskCancelPayloadSchema as typeof TaskCancelPayloadSchema,
  'task.steer': TaskSteerPayloadSchema as typeof TaskSteerPayloadSchema,
  'e2ee.key_package.available': E2eeKeyPackageAvailablePayloadSchema as typeof E2eeKeyPackageAvailablePayloadSchema,
  'task.claim': TaskClaimPayloadSchema as typeof TaskClaimPayloadSchema,
  'task.started': TaskStartedPayloadSchema as typeof TaskStartedPayloadSchema,
  'task.decline': TaskDeclinePayloadSchema as typeof TaskDeclinePayloadSchema,
  'task.progress': TaskProgressPayloadSchema as typeof TaskProgressPayloadSchema,
  'task.artifact': TaskArtifactPayloadSchema as typeof TaskArtifactPayloadSchema,
  'task.await_approval': TaskAwaitApprovalPayloadSchema as typeof TaskAwaitApprovalPayloadSchema,
  'task.complete': TaskCompletePayloadSchema as typeof TaskCompletePayloadSchema,
  'task.fail': TaskFailPayloadSchema as typeof TaskFailPayloadSchema,
  'task.cancelled': TaskCancelledPayloadSchema as typeof TaskCancelledPayloadSchema,
  'task.approval_resolved': TaskApprovalResolvedPayloadSchema as typeof TaskApprovalResolvedPayloadSchema,
  'task.steer_refused': TaskSteerRefusedPayloadSchema as typeof TaskSteerRefusedPayloadSchema,
  'agent.egress.reliable': AgentEgressReliablePayloadSchema as typeof AgentEgressReliablePayloadSchema,
  'agent.message.draft': AgentMessageDraftPayloadSchema as typeof AgentMessageDraftPayloadSchema,
  'agent.message.publish': AgentMessagePublishPayloadSchema as typeof AgentMessagePublishPayloadSchema,
  'agent.content.receipt': AgentContentReceiptPayloadSchema as typeof AgentContentReceiptPayloadSchema,
} as const;

export type MessageType = keyof typeof MESSAGE_PAYLOAD_SCHEMAS;

export const MESSAGE_TYPES = Object.keys(MESSAGE_PAYLOAD_SCHEMAS) as MessageType[];

/**
 * Message types the server sends to the daemon. Used by {@link EnvelopeSchema}
 * (`envelope.ts`) to decide which branches require envelope `seq` (M1
 * redelivery cursor).
 */
export const SERVER_TO_DAEMON_TYPES = [
  'task.offer',
  'agent.egress.ack',
  'agent.message.disposition',
  'agent.content.read',
  'agent.home.projection',
  'agent.input.preparation',
  'provider.provisioning.available',
  'agent.memory.intent.available',
  'task.approve',
  'task.reject',
  'task.cancel',
  'task.steer',
  'e2ee.key_package.available',
] as const satisfies readonly MessageType[];

/**
 * Message types the daemon sends to the server — the flip side of
 * {@link SERVER_TO_DAEMON_TYPES}. `conn.hello` is deliberately excluded: the
 * inbound gate handles a bearer-authenticated `conn.hello` as a capability
 * snapshot on its own, before the type-allow check.
 *
 * Used by `handleInboundEnvelope` (`@byok-sdk/cloud`'s `inbound.ts`) as the
 * type-allow gate for every inbound `POST /byok/messages` envelope (finding
 * P2): a `type` outside this set — a server -> daemon type arriving inbound,
 * or anything unrecognized — is rejected before it's dispatched to any
 * handler or counted `accepted` on the `/byok/messages` wire.
 */
export const DAEMON_TO_SERVER_TYPES = [
  'task.claim',
  'task.started',
  'task.decline',
  'task.progress',
  'task.artifact',
  'task.await_approval',
  'task.complete',
  'task.fail',
  'task.cancelled',
  'task.approval_resolved',
  'task.steer_refused',
  'agent.egress.reliable',
  'agent.message.draft',
  'agent.message.publish',
  'agent.content.receipt',
] as const satisfies readonly MessageType[];
