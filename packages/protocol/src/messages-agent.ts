import { z } from 'zod';
import { BlobRefSchema } from './blob.js';
import {
  AgentContentActorSchema,
  AgentContentDecodeAsSchema,
  AgentContentMimeTypeSchema,
  AgentContentReadDenialReasonSchema,
  AgentContentReadSurfaceSchema,
  AgentEgressContentHashSchema,
  AgentEgressPolicyRevisionSchema,
  AgentMessageContentTypeSchema,
  AgentMessageContractSchema,
  AGENT_MESSAGE_DRAFT_FRAME_MAX_BYTES,
  AGENT_MESSAGE_MAX_BYTES,
  ContentReadPolicySchema,
} from './agent-egress.js';
import {
  AgentHomeProjectionHashSchema,
  AgentHomeProjectionHostRevisionSchema,
  AgentHomeProjectionValueSchema,
} from './agent-home-projection.js';
import {
  InputPreparationAccountingPolicyRefSchema,
  InputPreparationContentHashSchema,
  InputPreparationPolicyRevisionSchema,
  InputPreparationProfileIdSchema,
  InputPreparationSelectionSchema,
  InputPreparationSourceSchema,
  PreparedAgentMemoryModeSchema,
} from './input-preparation.js';
import { unrecognizedToken } from './open-vocabulary.js';
import { SealedAgentMessageSchema } from './sealed-payload.js';
import {
  AgentHomeProjectionAgentRefSchema,
  AgentRefSchema,
  isWithinInlineByteLimit,
  MAX_INLINE_BYTES,
  NO_SEALED_MEMBER,
  RuntimeIdSchema,
  ToolsetSelectionSchema,
} from './messages-conn.js';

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

/** Daemon -> server: display-only text. Offsets count UTF-8 bytes within one revision. */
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
 * `agent-message`. Gated on `sealed-payload-v2`.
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
 * Server -> daemon: the disposition of a sealed message, naming it by its sealed
 * member's `contentMac`. Gated on `sealed-payload-v2`.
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
      /** Open: a well-formed reason this version does not know is accepted and kept verbatim. */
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
 * `hostRevision` (absent means 0) breaks a `profileRevision` tie and requires
 * the `agent-home-projection-host-revision` device flag.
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
 * device (`agent-memory-intent.v1`). Strictly two fields so no memory content
 * crosses the mailbox or journal.
 */
export const AgentMemoryIntentAvailablePayloadSchema = z
  .object({
    intentId: z.uuid(),
    agentRef: AgentHomeProjectionAgentRefSchema,
  })
  .strict();
export type AgentMemoryIntentAvailablePayload = z.infer<typeof AgentMemoryIntentAvailablePayloadSchema>;

/** Inlined form of `agent.input.preparation`'s context document, bounded by `MAX_INLINE_BYTES`. */
const InputPreparationInlineContextSchema = z
  .object({
    inline: z
      .string()
      .refine(isWithinInlineByteLimit, `inline context must not exceed ${MAX_INLINE_BYTES} UTF-8 bytes`),
  })
  .strict();

/** Out-of-band form; the device verifies decoded bytes against `contentHash`. */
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
 * Deliberately omits runtime/compiler identity, `tenantId`, and `deviceId`,
 * which come from local observation and device authentication.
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
    accountingPolicyRef: InputPreparationAccountingPolicyRefSchema.optional(),
  })
  .strict();
export type AgentInputPreparationPayload = z.infer<typeof AgentInputPreparationPayloadSchema>;
