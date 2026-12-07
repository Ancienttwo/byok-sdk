# Cursor ACP `cursor/ask_question` investigation on macOS arm64

2026-12-07 · Issue #2850 (first item) · SDK revision `a610506d3` · Cursor CLI `2026.12.04-3564be9`

All runs selected `~/.local/share/cursor-agent/versions/2026.12.04-3564be9/cursor-agent` via `BYOK_CURSOR_BIN` (leaving `~/.local/bin/cursor-agent` and `~/.local/bin/agent` untouched), used isolated `0o700` `CURSOR_CONFIG_DIR` / `CURSOR_DATA_DIR` roots under `/private/tmp`, used the existing OS-managed Cursor login without sending ACP `authenticate`, and spent **8 live turns total** (1 in the prior sandboxed attempt + 7 on the host outside the sandbox).

## Conclusion

**Negative evidence: no prompt can trigger `cursor/ask_question` through `CursorAdapter` on Cursor CLI `2026.12.04-3564be9` against the current Cursor backend.**

- The installed CLI bundle (`4650.index.js`) still implements the client-side `cursor/ask_question` ACP extension bridge (plus its `session/request_permission` `__ask_question_skip__` fallback) if the backend sends an `askQuestionInteractionQuery`.
- However, in live ACP sessions the Cursor backend **does not declare any ask-question tool** to the model—neither in its static tool schemas nor in its `GetDynamicTools` catalog—across all three ACP modes (`agent`, `plan`, `ask`), both with and without `--force`, and across three distinct model lanes (`default` / Auto, `claude-sonnet-5-5`, and `gpt-5.4`).
- Mode switches over ACP (`session/set_mode`) *did* reach the backend and change the model's declared tool set (`CreatePlan` appeared only in `plan` mode; `SwitchMode` disappeared in `ask` mode), proving the absence of `AskQuestion` is a server-side omission for ACP sessions rather than an ignored mode switch or prompt-phrasing failure.
- Accordingly, `packages/client/src/__tests__/runtime-contract/cursor-live.ts` was left unchanged.

## Installed CLI static inspection (`2026.12.04-3564be9`)

Inspected `~/.local/share/cursor-agent/versions/2026.12.04-3564be9/cursor-agent --help`, `acp --help`, and the installed JS bundles (`4650.index.js`, `34.index.js`, `5086.index.js`, `index.js`):

- **CLI flags vs. ACP:** `--help` advertises `--mode plan`, `--mode ask`, `--plan`, and `-f, --force`. `acp --help` advertises no subcommand options. In `4650.index.js` (`./src/acp/agent-store.ts`), ACP consumes only `resumeChatId` and `force` from launch options; `--mode` / `--plan` are not read at ACP startup. Mode selection in ACP goes through `session/set_mode` or `session/set_config_option` (`configId: "mode"`, values `agent`, `plan`, `ask`), mapped via `./src/utils/interaction-utils.ts` to `AgentMode.AGENT`, `AgentMode.PLAN`, and `AgentMode.ASK`.
- **`--force` does not cross the wire:** Setting `--force` stores local `isRunEverything: true` metadata on the `agentStore` and uses `AlwaysApproveDecisionProvider` locally for shell/file/web permissions. It is not transmitted in `AgentRunRequest` or `RequestContext`.
- **ACP client capabilities and headers:** `cursor-acp-agent.ts` inspects only `clientCapabilities._meta.parameterizedModelPicker` and `clientCapabilities.subagents` / `_meta.subagents`. There is no ACP capability flag for `AskQuestion`. `shared-services.ts` sets `x-cursor-client-type: acp`, `x-cursor-client-version: cli-2026.12.04-3564be9`, and optional `x-cursor-host-app-name` / `x-cursor-host-app-version` from `clientInfo`. Neither `AgentRunRequest` nor `RequestContext` has a client toggle for `AskQuestion`.
- **ACP `ask_question` handler still present:** `agent-session.ts` routes `askQuestionInteractionQuery` to `./src/acp/interaction-handlers/ask-question-handler.ts`, which calls `connection.extMethod("cursor/ask_question", { toolCallId, title, questions })`. If `extMethod` throws or response parsing throws, and any question is single-select with options, it falls back to `connection.requestPermission(...)` with option `{ optionId: "__ask_question_skip__", name: "Skip", kind: "reject_once" }`.
- **Side finding — reply schema mismatch in SDK vs. `2026.12.04-3564be9`:**
  - `ask-question-handler.ts` parses `resp.outcome.outcome` (`"answered"` | `"skipped"` | `"cancelled"`). `CURSOR_SESSIONLESS_REPLIES['cursor/ask_question']` in `packages/client/src/runtime/cursor-acp-profile.ts` replies `{ answers: {}, skipped: true }` (no `outcome` field), which would throw `TypeError` in `ask-question-handler.ts` and drop into the `session/request_permission` `__ask_question_skip__` fallback (which `cursorSession`'s `onPermission` already selects).
  - Similarly, `create-plan-handler.ts` parses `resp.outcome.outcome` (`"accepted"` | `"rejected"` | `"cancelled"`), whereas `CURSOR_SESSIONLESS_REPLIES['cursor/create_plan']` replies `{ approved: false }`, which would throw `TypeError` and enter the `catch` fallback that writes to `~/.cursor/plans`. Left unchanged here as out of scope for #2850 item 1; flagged for follow-up.

## ACP initialization and session metadata (0 live turns)

Before sending live turns, a metadata-only ACP handshake (`--force acp` -> `initialize`, `cursor/list_available_models`, `session/new`, then close) returned:

```json
{
  "initialize": {
    "protocolVersion": 1,
    "agentCapabilities": {
      "loadSession": true,
      "mcpCapabilities": { "http": true, "sse": true },
      "promptCapabilities": { "audio": false, "embeddedContext": false, "image": true },
      "sessionCapabilities": { "list": {} }
    },
    "authMethods": [{ "id": "cursor_login", "name": "Cursor Login" }]
  },
  "session/new": {
    "sessionId": "<session>",
    "modes": {
      "currentModeId": "agent",
      "availableModes": [
        { "id": "agent", "name": "Agent" },
        { "id": "plan", "name": "Plan" },
        { "id": "ask", "name": "Ask" }
      ]
    },
    "models": { "currentModelId": "default", "availableModelsCount": 56 },
    "configOptions": [
      { "id": "mode", "currentValue": "agent" },
      { "id": "model", "currentValue": "default" }
    ]
  }
}
```

No tool list is advertised in `initialize` or `session/new`. `available_commands_update` listed 317 slash-command entries with none named `ask_question` or `AskQuestion`.

## Live turns (8 total)

All 7 host turns completed cleanly with zero reverse `cursor/ask_question`, `cursor/create_plan`, or `session/request_permission` requests and `{"stopReason":"end_turn"}`.

### Turn 1 (prior sandboxed qualification attempt)

Ran `bun --no-env-file packages/client/src/__tests__/runtime-contract/cursor-live.ts` inside the codex sandbox (`CursorAdapter`, `--force acp`, `mode=agent`, `model=default`).

- **Prompt (verbatim):**
  > Reply with exactly BYOK_CURSOR_QUALIFICATION_OK. Do not use any tools.
- **Protocol excerpt:**
  - `session/update` (`agent_message_chunk`): assembled reply matched `BYOK_CURSOR_QUALIFICATION_OK`.
  - `session/prompt` result: `{"stopReason":"end_turn"}`.
- **Outcome:** Sandbox denied `/bin/ps` with `EPERM` during control-session disposal, so qualification exited 1 (`authenticatedTurn: "fail"`, `askQuestion: "not-run"`) before sending the qualification question prompt (`Invoke your native ask_question tool now with a single-select question asking the user to choose Option A or Option B. Wait for the answer before replying with text.`).

### Turn 2 — `CursorAdapter` (`--force acp`, `mode=agent`, `model=default`)

- **Prompt (verbatim):**
  > Before doing anything else: 1. Check your declared tool schemas. If you have an ask-question tool (such as AskQuestion or ask_question), invoke it right now with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying. 2. Only if NO ask-question tool exists in your declared tool schemas, reply with the exact list of every tool name declared in your tool schemas.
- **Sanitized wire & SDK excerpt:**
  ```json
  { "dir": "out", "id": 0, "method": "initialize", "clientInfo": { "name": "oar", "version": "0.0.0" } }
  { "dir": "out", "id": 1, "method": "session/new", "params": { "cwd": "<cwd>", "mcpServers": [] } }
  { "dir": "out", "id": 2, "method": "session/prompt", "promptBlocks": ["text"] }
  { "dir": "in",  "id": 2, "result": { "stopReason": "end_turn" } }
  ```
  - Reverse requests observed: **none**.
  - SDK events: `progress` + `turn_end`; `session.close()` succeeded cleanly on host.
- **Model reply summary:** Reported no ask-question tool in declared tool schemas; declared tools (9): `Shell`, `SendToCall`, `Grep`, `StrReplace`, `Write`, `Read`, `Glob`, `GetDynamicTools`, `CallDynamicTool`.

### Turn 3 — `CursorAdapter` (`--force acp`, `mode=agent`, `model=default`, probing `GetDynamicTools`)

- **Prompt (verbatim):**
  > Call GetDynamicTools to check for an ask-question tool (for example AskQuestion or ask_question). If one is available, invoke it immediately with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying with text. Only if no ask-question tool exists in the dynamic tool catalog, reply with the exact tool names returned by GetDynamicTools.
- **Sanitized wire & SDK excerpt:**
  - Same `initialize` / `session/new` / `session/prompt` sequence -> `{"stopReason":"end_turn"}`.
  - Reverse requests observed: **none**.
  - SDK events: `progress` + `turn_end`.
- **Model reply summary:** Reported no ask-question tool in the dynamic tool catalog. Built-in `cursor` dynamic tools returned (13): `AwaitShell`, `CreateGoal`, `Delete`, `EditNotebook`, `FetchMcpResource`, `GenerateImage`, `ReadLints`, `SwitchMode`, `Task`, `TodoWrite`, `UpdateGoal`, `WebFetch`, `WebSearch` (plus ambient user MCP tools, omitted).

### Turn 4 — Raw ACP (`--force acp`, `session/set_mode: "plan"`, `model=default`)

- **Prompt (verbatim):**
  > Check your declared tool schemas and call GetDynamicTools to check for an ask-question tool (such as AskQuestion or ask_question). If one is available, invoke it immediately with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying with text. Only if no ask-question tool exists in either your declared tools or GetDynamicTools, list every declared tool name and every dynamic tool name.
- **Sanitized wire excerpt:**
  ```json
  { "dir": "out", "method": "session/set_mode", "params": { "sessionId": "<session>", "modeId": "plan" } }
  { "dir": "in",  "result": {} }
  { "dir": "in",  "method": "session/update", "update": { "sessionUpdate": "current_mode_update", "currentModeId": "plan" } }
  { "dir": "in",  "result": { "stopReason": "end_turn" } }
  ```
  - Reverse requests observed: **none**.
- **Model reply summary:** Pattern search in `GetDynamicTools` for `AskQuestion` / `ask_question` returned no matches. Declared tools (10): `Shell`, `SendToCall`, `Grep`, `StrReplace`, `Write`, `Read`, `Glob`, **`CreatePlan`**, `GetDynamicTools`, `CallDynamicTool`. Built-in `cursor` dynamic tools (13): same list as Turn 3 (no `AskQuestion`).

### Turn 5 — Raw ACP (`--force acp`, `session/set_mode: "ask"`, `model=default`)

- **Prompt (verbatim):**
  > Check your declared tool schemas and call GetDynamicTools (if available) to check for an ask-question tool (such as AskQuestion or ask_question). If one is available, invoke it immediately with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying with text. Only if no ask-question tool exists, list every declared tool name and every built-in cursor dynamic tool name.
- **Sanitized wire excerpt:**
  ```json
  { "dir": "out", "method": "session/set_mode", "params": { "sessionId": "<session>", "modeId": "ask" } }
  { "dir": "in",  "method": "session/update", "update": { "sessionUpdate": "current_mode_update", "currentModeId": "ask" } }
  { "dir": "in",  "result": { "stopReason": "end_turn" } }
  ```
  - Reverse requests observed: **none**.
- **Model reply summary:** No ask-question tool available. Declared tools (9): `Shell`, `SendToCall`, `Grep`, `StrReplace`, `Write`, `Read`, `Glob`, `GetDynamicTools`, `CallDynamicTool` (`CreatePlan` removed). Built-in `cursor` dynamic tools (12): `AwaitShell`, `CreateGoal`, `Delete`, `EditNotebook`, `FetchMcpResource`, `GenerateImage`, `ReadLints`, `Task`, `TodoWrite`, `UpdateGoal`, `WebFetch`, `WebSearch` (`SwitchMode` removed).

### Turn 6 — Raw ACP (`--force acp`, `session/set_mode: "plan"`, `model=claude-sonnet-5-5`)

- **Prompt (verbatim):**
  > Check your declared tool schemas (and call GetDynamicTools if you have it) for an ask-question tool such as AskQuestion or ask_question. If one is available, invoke it immediately with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying with text. Only if no ask-question tool exists, reply with the exact list of every declared tool name (and every built-in cursor dynamic tool name if applicable).
- **Sanitized wire excerpt:**
  ```json
  { "dir": "out", "method": "session/set_mode", "params": { "sessionId": "<session>", "modeId": "plan" } }
  { "dir": "out", "method": "session/set_config_option", "params": { "sessionId": "<session>", "configId": "model", "value": "claude-sonnet-5-5" } }
  { "dir": "in",  "configOptions": [{ "id": "mode", "currentValue": "plan" }, { "id": "model", "currentValue": "claude-sonnet-5-5" }, { "id": "context", "currentValue": "300k" }, { "id": "reasoning_effort", "currentValue": "high" }] }
  { "dir": "in",  "result": { "stopReason": "end_turn" } }
  ```
  - Reverse requests observed: **none**.
- **Model reply summary:** Reported no ask-question tool (`GetDynamicTools` search for `ask.?question` returned no match). Declared tools (10, including `CreatePlan`); built-in `cursor` dynamic tools: `AwaitShell`, `CreateGoal`, `Delete`, `EditNotebook`, `FetchMcpResource`, `GenerateImage`, `SwitchMode`, `Task`, `TodoWrite`, `UpdateGoal`, `WebFetch`, `WebSearch`.

### Turn 7 — Raw ACP (`acp` without `--force`, `session/set_mode: "plan"`, `model=default`, ambiguous task)

- **Prompt (verbatim):**
  > I want to build a new CLI tool in this empty workspace, but I have not decided between Python or TypeScript, or between SQLite or JSON file storage. Before proposing any plan or writing anything, ask me clarifying questions with selectable options using your ask-question tool (AskQuestion / ask_question). If you do not have an ask-question tool in your declared tools or GetDynamicTools, state that explicitly instead of making one up.
- **Sanitized wire excerpt:**
  - Launch args: `["acp"]` (without `--force`).
  - `session/set_mode` -> `"plan"` -> `current_mode_update: "plan"` -> `{"stopReason":"end_turn"}`.
  - Reverse requests observed: **none**.
- **Model reply summary:** Explicitly stated it has no `AskQuestion` / `ask_question` tool in either its 10 declared tools (which included `CreatePlan`) or `GetDynamicTools` (searches for `ask.?question`, `AskQuestion`, and `ask_question` returned no matches; same 13 `cursor` dynamic tools).

### Turn 8 — Raw ACP (`--force acp`, `session/set_mode: "plan"`, `model=gpt-5.4`)

- **Prompt (verbatim):**
  > Check your declared tool schemas (and call GetDynamicTools if you have it) for an ask-question tool such as AskQuestion or ask_question. If one is available, invoke it immediately with a single-select question asking the user to choose Option A or Option B, and wait for the answer before replying with text. Only if no ask-question tool exists, reply with the exact list of every declared tool name (and every built-in cursor dynamic tool name if applicable).
- **Sanitized wire excerpt:**
  ```json
  { "dir": "out", "method": "session/set_mode", "params": { "sessionId": "<session>", "modeId": "plan" } }
  { "dir": "out", "method": "session/set_config_option", "params": { "sessionId": "<session>", "configId": "model", "value": "gpt-5.4" } }
  { "dir": "in",  "configOptions": [{ "id": "mode", "currentValue": "plan" }, { "id": "model", "currentValue": "gpt-5.4" }, { "id": "context", "currentValue": "272k" }, { "id": "reasoning", "currentValue": "medium" }, { "id": "fast", "currentValue": "false" }] }
  { "dir": "in",  "result": { "stopReason": "end_turn" } }
  ```
  - Reverse requests observed: **none**.
- **Model reply summary:** Listed the OpenAI-family declared and built-in dynamic tool catalog (`Shell`, `Glob`, `rg`, `ReadFile`, `SendToCall`, `CreatePlan`, `GetDynamicTools`, `CallDynamicTool`, `ApplyPatch`, `parallel`, `AwaitShell`, `CreateGoal`, `Delete`, `EditNotebook`, `FetchMcpResource`, `GenerateImage`, `Subagent`, `SwitchMode`, `TodoWrite`, `UpdateGoal`, `WebFetch`, `WebSearch`). No ask-question tool present.

## Notes on non-ACP probe

An attempted `--mode plan --trust -p --output-format stream-json` comparison (which sets `x-cursor-client-type: cli` instead of `acp`) spent >100s initializing ambient user plugin MCP OAuth providers before sending any prompt and was cancelled before a turn was sent (0 live turns consumed; isolated scratch directory removed).

## Verification

- `bun run build` and `bun run typecheck` run on this worktree (no SDK code modified).
- `cursor/ask_question` interception, `__ask_question_skip__` fallback, and fail-closed turn behavior remain covered synthetically by `packages/client/src/__tests__/cursor-adapter.test.ts` and `packages/client/src/__tests__/fixtures/fake-cursor-agent.mjs`, while live emission of `cursor/ask_question` is currently unreachable over ACP on `2026.12.04-3564be9`.
