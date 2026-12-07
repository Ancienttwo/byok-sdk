#!/usr/bin/env node
/** Generate the initial v9 corpus from the frozen v8 evidence and wire v9 additions. */
import { readFileSync, writeFileSync } from 'node:fs';

const golden = name => new URL(`./golden/${name}`, import.meta.url);
const readLines = name => readFileSync(golden(name), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
const writeLines = (name, rows) => writeFileSync(golden(name), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`);

const policyByHarness = {
  claude: { state: 'allow', minimumVersion: '2.1.336' },
  codex: { state: 'block', minimumVersion: '0.174.0' },
  grok: { state: 'allow', minimumVersion: '1.0.100' },
  other: { state: 'block', minimumVersion: '1.0.0' },
};

function discovery(payload) {
  const next = { ...payload };
  if (next.protocolVersions !== undefined) next.protocolVersions = next.protocolVersions.map(v => v === 8 ? 9 : v);
  if (next.harnesses !== undefined) {
    next.harnesses = next.harnesses.map(({ versionPolicy, ...harness }) => {
      const policy = versionPolicy === undefined ? undefined : policyByHarness[harness.id];
      if (policy === undefined) return harness;
      return {
        ...harness,
        ...(policy.state === 'allow' ? { version: policy.minimumVersion } : {}),
        versionPolicy: policy,
      };
    });
  }
  return next;
}

function envelope(previous) {
  return { ...previous, v: 9, payload: previous.type === 'conn.hello' ? discovery(previous.payload) : previous.payload };
}

function httpValue(surface, value) {
  if (surface === 'PresencePublishRequest') return discovery(value);
  if (surface === 'MessagesSendRequest') return { ...value, messages: value.messages.map(envelope) };
  if (surface === 'EventsPollResponse') return { ...value, events: value.events.map(envelope) };
  return value;
}

const agyExecutor = { id: 'agy' };
const agyUsage = {
  runtime: agyExecutor.id,
  promptTokens: 120,
  completionTokens: 45,
  clientVersion: '0.49.0',
  reportedAt: '2026-01-02T00:05:00.000Z',
};
const agyContent = {
  requestId: '00000000-0000-4000-8000-000000004211',
  surface: 'workspace',
  actor: { kind: 'user', id: 'golden-1' },
  agentRef: { agentId: 'golden-1', profileRevision: 'golden-1' },
  sessionRef: 'agy-session-golden',
  runtime: agyExecutor.id,
  cwd: '/workspace/golden',
  policyRevision: 'golden-1',
  target: 'golden-1',
  mimeType: 'text/plain',
  decodeAs: 'bytes',
};
const agyReceipt = { ...agyContent, eventId: agyContent.requestId, cursor: 1 };
const contentHash = `sha256:${'c'.repeat(64)}`;
const v8Envelopes = readLines('v8.envelopes.ndjson');
const agySealedTerminals = ['task.complete', 'task.fail', 'task.cancelled'].map(type => {
  const template = v8Envelopes.find(row => row.type === type && row.payload.sealed && row.payload.usage?.runtime === 'codex');
  return [type, { ...template.payload, executor: agyExecutor, usage: agyUsage }, { task_id: template.task_id }];
});
const agyEnvelopes = [
  ['task.claim', { deviceId: 'golden-1', executor: agyExecutor }, { task_id: 'task-golden-agy-complete' }],
  ['task.complete', { executor: agyExecutor, summary: 'done', sessionRef: agyContent.sessionRef, usage: agyUsage }, { task_id: 'task-golden-agy-complete' }],
  ['task.fail', { executor: agyExecutor, reason: 'runtime failed', retryable: false, usage: agyUsage }, { task_id: 'task-golden-agy-fail' }],
  ['task.cancelled', { executor: agyExecutor, reason: 'operator cancelled', usage: agyUsage }, { task_id: 'task-golden-agy-cancelled' }],
  ['agent.content.read', { ...agyContent, policy: { maxBytes: 1, allowedMimeTypes: ['text/plain'] } }, { seq: 1 }],
  ['agent.content.receipt', {
    ...agyReceipt,
    decision: 'allowed',
    byteCount: 1,
    contentHash,
    blobRef: { blobId: 'golden-1', contentHash, size: 1, contentType: 'text/plain' },
  }, {}],
  ['agent.content.receipt', { ...agyReceipt, decision: 'denied', byteCount: 0, reason: 'byte-limit' }, {}],
  ...agySealedTerminals,
].map(([type, payload, routing], index) => ({
  v: 9,
  id: `00000000-0000-4000-8000-${String(4201 + index).padStart(12, '0')}`,
  ts: agyUsage.reportedAt,
  type,
  ...routing,
  payload,
}));

const sealedDecline = v8Envelopes.find(row => row.type === 'task.decline' && row.payload.sealed && row.payload.code === 'agent_home_reader_busy');
const readerDeclines = [
  { reason: 'Reader handoff is unavailable', retryable: false, code: 'reader_session_unavailable' },
  { ...sealedDecline.payload, retryable: false, code: 'reader_session_unavailable' },
].map((payload, index) => ({
  ...envelope(sealedDecline), id: `00000000-0000-4000-8000-00000000421${2 + index}`, payload,
}));
writeLines('v9.envelopes.ndjson', [...v8Envelopes.map(envelope), ...agyEnvelopes, ...readerDeclines]);
writeLines('v9.http.ndjson', readLines('v8.http.ndjson').map(line => ({
  ...line,
  body: JSON.stringify(httpValue(line.surface, JSON.parse(line.body))),
  value: httpValue(line.surface, line.value),
})));
