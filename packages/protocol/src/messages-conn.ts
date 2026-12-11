import { z } from 'zod';
import { RUNTIME_IDS, RUNTIME_UNAVAILABLE_CAUSES } from './constants.js';
import { BlobRefSchema } from './blob.js';
import { AgentHomeProjectionProfileRevisionSchema } from './agent-home-projection.js';
import { unrecognizedToken } from './open-vocabulary.js';

/** Max size of an inlined artifact payload, per the delivery-model spec (<=64KB). */
export const MAX_INLINE_BYTES = 64 * 1024;

export function isWithinInlineByteLimit(value: string): boolean {
  return new TextEncoder().encode(value).length <= MAX_INLINE_BYTES;
}

/**
 * The plaintext branch of a sealable type refuses the sealed members.
 * Without this, a loose schema would strip them, and a strict schema's
 * unknown-key check only sees enumerable keys.
 */
export const NO_SEALED_MEMBER = { sealed: z.never().optional(), sealing: z.never().optional() };

// ---------------------------------------------------------------------------
// conn.* — connection handshake and shared wire identities
// ---------------------------------------------------------------------------

export const RuntimeIdSchema = z.enum(RUNTIME_IDS);
export type RuntimeId = z.infer<typeof RuntimeIdSchema>;

/**
 * Append-only pre-claim runtime-unavailable cause. An unknown well-formed token
 * is accepted and kept verbatim so a newer device can add one without a protocol bump.
 */
export const RuntimeUnavailableCauseSchema = z.union([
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
 * for one detected runtime (distinct from connection-level `CAPABILITY_FLAGS`).
 * Unrecognized keys are silently stripped so this remains a closed, typed shape.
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
  /** What the runtime's adapter descriptor declares. Discovery data, not a gate. */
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
 * The effective version policy's verdict, projected for discovery.
 * `matched` and the policy's block list stay local; an omitted projection means unknown.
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
 * One non-available runtime or harness in `conn.hello.runtimeUnavailable`.
 * Absence of the whole array means unknown, never "everything is available".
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
 * Logical, host-owned MCP toolset identifier. The executable/server definition
 * exists only in the daemon's local configuration and never crosses the SaaS wire.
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
 * Logical, host-owned skill identifier. The local path or installed skill pack
 * exists only in the daemon's local configuration and never crosses the SaaS wire.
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

export const ToolsetSelectionSchema = z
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

/** Maximum bytes in one input image, independent of the deployment blob limit. */
export const INPUT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export const InputImageBlobRefSchema = z.strictObject({
  blob: BlobRefSchema,
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
});
export type InputImageBlobRef = z.infer<typeof InputImageBlobRefSchema>;
export const InputImagesSchema = z.array(InputImageBlobRefSchema).min(1).max(16);

/** The identity recorded by a successful claim and echoed by its terminal. */
export const ClaimedExecutorSchema = z.strictObject({ id: HarnessIdSchema });
export type ClaimedExecutor = z.infer<typeof ClaimedExecutorSchema>;

/** The most capability flags one `conn.hello` carries (wire v7). */
export const CONN_HELLO_CAPABILITIES_MAX_ITEMS = 64;

/** daemon -> server: opening handshake. */
export const ConnHelloPayloadSchema = z.object({
  protocolVersions: z.array(ProtocolVersionNumberSchema).max(16),
  /** Device capability flags; at most {@link CONN_HELLO_CAPABILITIES_MAX_ITEMS}. An unknown flag is ignored. */
  capabilities: z.array(z.string()).max(CONN_HELLO_CAPABILITIES_MAX_ITEMS),
  deviceId: z.string(),
  productId: z.string(),
  /** Local Agent release identity; this is the sole client-version authority. */
  clientVersion: z.string().min(1).max(128).optional(),
  /** Usable executors from the latest device scan. */
  harnesses: HarnessInventorySchema,
  /** Non-available runtimes and harnesses; absent means unknown. */
  runtimeUnavailable: RuntimeUnavailableListSchema.optional(),
  /** Validated logical IDs configured on this device; definitions and secrets stay local. */
  configuredToolsets: ConfiguredToolsetsSchema.optional(),
  /** Last `seq` this device has seen from the server (redelivery cursor). */
  cursor: z.number().int().optional(),
});
export type ConnHelloPayload = z.infer<typeof ConnHelloPayloadSchema>;
