import { z } from 'zod';
import { BlobRefSchema } from './blob.js';
import { ServiceTierSchema } from './agent-event.js';
import { AgentEgressPolicySchema, AgentMessageEgressRequirementSchema } from './agent-egress.js';
import { InputPreparationOfferBindingSchema, PreparedAgentMemoryModeSchema } from './input-preparation.js';
import { ProviderProfileBindingSchema } from './provider-profile-binding.js';
import { RoutineRefSchema, SealedTaskInputSchema, TaskSealingSchema, sealedOfferRule } from './sealed-payload.js';
import { TerminalProjectionSelectionSchema } from './terminal-projection.js';
import {
  AgentRefSchema,
  HarnessIdSchema,
  InputImagesSchema,
  NO_SEALED_MEMBER,
  RequiredSkillsSchema,
  RequiredToolsetsSchema,
  type DefaultModelSelectionMode,
  type SelectionMode,
} from './messages-conn.js';

/**
 * Out-of-band-reference form of an offer's `instruction`. `.strict()` enforces
 * the control-payload freeze rule: an unrecognized field must be rejected rather
 * than silently stripped.
 */
const InstructionBlobRefSchema = z.object({ blobRef: BlobRefSchema }).strict();

/** A model-specific reasoning effort reported by a runtime's catalog. */
export const ReasoningEffortSchema = z.string().min(1).max(64).regex(/^[\x21-\x7e]+$/u, 'reasoning effort must be a non-whitespace ASCII token');
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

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
 * directory on the device. Absent names the harness's default sign-in.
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

/**
 * How an Agent Attempt uses its Agent home. `memory-reader` runs in its own run
 * directory beside other readers and at most one writer; absent means a writer.
 * Gated on `agent-home-readers`.
 */
export const AgentHomeAccessSchema = z.literal('memory-reader');
export type AgentHomeAccess = z.infer<typeof AgentHomeAccessSchema>;

/**
 * The `agentMemory` of an ordinary Agent offer: the prepared modes plus
 * `read-if-admitted` and `read-write-if-admitted`. Prepared offers refuse both.
 */
export const AgentMemorySelectionSchema = z.enum([
  ...PreparedAgentMemoryModeSchema.options, 'read-if-admitted', 'read-write-if-admitted',
]);
export type AgentMemorySelection = z.infer<typeof AgentMemorySelectionSchema>;

/**
 * `on-success` keeps what a writer Attempt did to `MEMORY.md` and `notes/` only
 * when the task ends in `task.complete`; any other end restores the starting files.
 */
export const AgentMemoryCommitSchema = z.literal('on-success');
export type AgentMemoryCommit = z.infer<typeof AgentMemoryCommitSchema>;

/**
 * How a `task.offer` starts its runtime session. `resume` continues the named
 * session; `fresh` lets the selected runtime mint one after start.
 */
export const SessionSelectionSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('resume'), sessionRef: z.string().min(1).max(512) }).strict(),
  z.object({ mode: z.literal('fresh') }).strict(),
]);
export type SessionSelection = z.infer<typeof SessionSelectionSchema>;

/**
 * Shared fields of both `task.offer` branches. Both branches are strict so a
 * daemon that does not recognize a field stops its cursor instead of stripping it.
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
 * Structural cross-field rules of `task.offer` (violations stop the receiving cursor).
 * Semantic cross-field rules live only in {@link offerSelectionViolation}.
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

export const OFFER_SELECTION_RULES = ['agent_memory_selection_invalid', 'native_sessions_selection_invalid'] as const;
/** A semantic offer selection rule; also the `task.decline` code a device sends when the rule fails. */
export type OfferSelectionRule = (typeof OFFER_SELECTION_RULES)[number];
export type OfferSelectionViolation = { readonly rule: OfferSelectionRule; readonly path: readonly string[]; readonly message: string };

/** Whether an offer target names Pi explicitly: the built-in Pi runtime or a Pi model lane. */
export function targetsPi(target: { readonly lane: string; readonly harnessId?: string } | undefined): boolean {
  return target?.lane === 'harness' && target.harnessId === 'pi';
}

/**
 * Single definition of the semantic offer selection rules, shared by Host offer
 * schemas and the daemon's decline path. Check order matches docs/protocol.md §3.2.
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
 * The sealed branch of `task.offer`, marked by `sealing`. A prepared Execution
 * is never sealed (`SEALED_SPLIT_TABLE` forbids `preparation`).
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
 * server -> daemon: the task-opening offer. Both branches are strict.
 * Narrow with `payload.sealing !== undefined`.
 */
export const TaskOfferPayloadSchema = z.union([
  TaskOfferPlainPayloadSchema as typeof TaskOfferPlainPayloadSchema,
  TaskOfferSealedPayloadSchema as typeof TaskOfferSealedPayloadSchema,
]);
export type TaskOfferPayload = z.infer<typeof TaskOfferPayloadSchema>;
