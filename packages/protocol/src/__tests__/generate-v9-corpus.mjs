#!/usr/bin/env node
/** Generate the initial v9 corpus from the frozen v8 evidence. */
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

writeLines('v9.envelopes.ndjson', readLines('v8.envelopes.ndjson').map(envelope));
writeLines('v9.http.ndjson', readLines('v8.http.ndjson').map(line => ({
  ...line,
  body: JSON.stringify(httpValue(line.surface, JSON.parse(line.body))),
  value: httpValue(line.surface, line.value),
})));
