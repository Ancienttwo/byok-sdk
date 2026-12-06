# Live Verification & Design Notes: Native-Login `agy` (#2808)

- **Date:** 2026-12-06
- **Issue:** `Ancienttwo/byok-sdk#2808` — Make `agy` a first-class Bot runtime on the user's own Google sign-in
- **Host:** macOS (arm64), Node.js v24.18.0 / Bun v1.4.5
- **Runtime:** Antigravity CLI `agy 1.5.25` at `~/.local/bin/agy` (`minimumVersion: 1.5.22`), signed in via Google login under `~/.gemini`

## Live check against `new AgyAdapter()` (no options)

Executed via an uncommitted throwaway script importing the built `AgyAdapter` from `packages/client/dist/adapters/index.js` with no constructor options (no `home`, no `resolveKey`, no Gemini API key, no `HOME` override, no `--gemini-dir`, no local Gemini proxy).

Checks executed:
1. `adapter.descriptor` inspection.
2. `adapter.detect()` with default auth check (`checkAuth: true` -> OAR `readAntigravityAuthStatus` via `agy models`).
3. `adapter.listModels()` against native default state.
4. `adapter.accountUsage()` against native default state.
5. Fresh `device-default` turn with no `modelId` (`"Reply with the word pong"`).
6. Fresh `subscription` turn with explicit `modelId` from `listModels()` (`"gemini-4-neon"`, `"Reply with the word pong"`).
7. Fresh `device-default` turn (`"Write two short sentences about ocean waves."`) confirming incremental `message_draft_delta` streaming prior to `progress` + `turn_end`.

### Observed output (sanitized: local home prefix redacted, no tokens)

```text
descriptor: {"id":"agy","selectionModes":["device-default","subscription"],"messageDraft":true,"isolation":{"userInstructions":false,"userOutputStyle":true,"userMemory":false,"userSkills":false,"userHookContext":false,"userMcpServers":false,"sessionPersistence":false}}
detect: {"kind":"available","sessionCapabilities":{"steer":true},"version":"1.5.25","authPresent":true,"executableSource":"path","executablePath":"<HOME>/.local/bin/agy","versionVerdict":{"state":"allow","minimumVersion":"1.5.22"}}
listModels: {"kind":"ok","count":8,"models":["gemini-4-neon","gemini-4-carbon","gemini-4-hydrogen","gemini-pro-orchestrator-neon","gemini-pro-orchestrator","gemini-pro-orchestrator-argon","claude-opus-5-5","claude-sonnet-5-5"]}
accountUsage: {"kind":"available","rateLimited":false,"windows":4}
turn_device_default: {"label":"device-default","selection":{"mode":"device-default"},"sessionRef":"d55729f3-d83b-49a2-aa42-65bdceadf470","eventTypes":["message_draft_delta","progress","usage","turn_end"],"draftChunkCount":1,"draftChunks":["pong"],"finalText":"pong"}
turn_explicit_model: {"label":"explicit-model","selection":{"mode":"subscription","modelId":"gemini-4-neon"},"sessionRef":"c60c3e22-c99f-4e18-a0bf-6aac16a95b97","eventTypes":["message_draft_delta","progress","usage","turn_end"],"draftChunkCount":1,"draftChunks":["pong"],"finalText":"pong"}
turn_draft_stream: {"label":"draft-stream","selection":{"mode":"device-default"},"sessionRef":"3e5bf432-c31d-4ed1-a363-7e8a5fac49aa","eventTypes":["message_draft_delta","message_draft_delta","progress","usage","turn_end"],"draftChunkCount":2,"draftChunks":["Ocean waves roll endlessly toward the shore, driven by the steady rhythm of wind and tide. They crest in white"," foam and scatter across the sand before slipping quietly back into the deep."],"finalText":"Ocean waves roll endlessly toward the shore, driven by the steady rhythm of wind and tide. They crest in white foam and scatter across the sand before slipping quietly back into the deep."}
```

## Decisions taken

### 1. Session retention
- **Decision:** Native-lane `agy` conversations are exempt under `runtime-session-external` (`packages/client/src/daemon/retention/registry.ts`). The SDK never brands, measures, or sweeps `~/.gemini/antigravity-cli`. Only the optional keyed BYOK lane (`home` + `resolveKey`) brands its SDK-owned store (`brandAgySessionStore`), attaches `acquireSessionLease`, and participates in `agy-session-store` retention.
- **Rationale:** On the native lane, `agy` writes conversations into the user's `~/.gemini/antigravity-cli` alongside interactive user conversations and shared SQLite index (`conversation_summaries.db`). Codex's `codex-session-store` similarly sweeps only SDK-owned `<Agent home>/.byok/codex/` directories created under `agentUserContext: 'excluded'`, never `~/.codex` (`ledgerHolds` in `daemon/retention/producers.ts` protects active session ledgers within an SDK-owned store rather than whitelisting user directories for deletion).

### 2. Isolation capability bits
- **Decision:** `AGY_RUNTIME_CAPABILITIES.isolation` reports:
  - `userInstructions: false`
  - `userOutputStyle: true` (`yes (no source)` via `AGY_ABSENT_ISOLATION_SOURCES`)
  - `userMemory: false`
  - `userSkills: false`
  - `userHookContext: false`
  - `userMcpServers: false`
  - `sessionPersistence: false`
- **Rationale:** Because `AgyAdapter` always supports the native lane and vendored OAR has no verified separation of user-level configuration from `agy`'s native login, the descriptor must not promise user-context or user-MCP isolation for the default lane. The optional keyed BYOK lane (`home` + `resolveKey`) continues isolating those sources via its SDK-owned `home`, and `agy.contract.ts` continues exercising keyed isolation checks.

### 3. Display-only `messageDraft` (G6)
- **Decision:** Enabled (`messageDraft: true` in `AGY_RUNTIME_CAPABILITIES`, `draft: true` in `AgyProjection`, `AgySession extends AcpBaseSession<AgentEvent | MessageDraftDelta>`).
- **Rationale:** Verified both via unit/contract tests (`grok-adapter.test.ts`, `agy.contract.ts`) and live against `agy 1.5.25` above: `agy acp` streams incremental `agent_message_chunk` (`text_delta`) updates over ACP that `AcpProjection` projects into display-only `message_draft_delta` events ahead of the flushed `progress` + `turn_end`, matching Cursor and Grok.

### 4. Auto-select preference
- **Decision:** `DEFAULT_RUNTIME_PREFERENCE` in `packages/client/src/daemon/task-runner/support.ts` is `['claude', 'codex', 'agy', 'pi']` (typed `readonly string[]` until the separate wire-v9 job adds `'agy'` to `RUNTIME_IDS` in `packages/protocol`). Pi remains last as fallback.
