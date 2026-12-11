# Antigravity (`agy 1.5.28`) ACP Permission & `--add-dir` Probe

2026-12-11 · Issue #2874 · SDK revision `af9f2ebb6` · `agy 1.5.28` · macOS (`Darwin arm64`)

## Conclusion

**No SDK code change.** On `agy 1.5.28`, `agy acp` still provides no usable per-session mechanism to route native file and shell tools (`write_file`, `edit_file`, `run_command`) through the Host `allow` / `ask` / `deny` policy (ADR-058 D1) or to enforce a read-only `tools-off` coordinator (ADR-064 D6) while keeping the user's existing Google sign-in:

1. **Omitting `--dangerously-skip-permissions` produces 0 `session/request_permission` requests** across baseline single-process ACP, `--process-per-session`, outside-workspace and `.env` writes, `--sandbox` with `BypassSandbox: true`, and `session/set_mode("plan")`. Both `run_command` and `write_file` execute directly.
2. **`--settings` is unavailable to `agy acp`:**
   - `agy acp --settings ...` is rejected (`Error: flags provided but not defined: -settings`).
   - `agy --settings <inline-json-or-file> acp` is parsed and validated by the root CLI flag parser (a bad path fails with `Error: reading --settings file: ...`), then **silently ignored** by the `acp` subcommand. Both `{"toolPermission":"strict","agentMode":""}` and `{"permissions":{"deny":["write_file(*)","command(*)"]}}` (inline and via file path) produced 0 denials and 0 permission requests in `agy acp`, whereas the exact same `--settings` JSON on plain `agy -p` denied both `run_command` and `write_file`.
3. **ACP `session/request_permission` plumbing itself works when triggered**, verified via a scratch workspace `.agents/hooks.json` `PreToolUse` hook returning `{"decision":"force_ask"}`. However, workspace hooks are not a viable Host enforcement boundary: since `agy 1.5.25`, user/workspace `PreToolUse` hooks **fail open** on execution errors, timeouts, or bad output; they require mutating `<workspace>/.agents/hooks.json` inside user repositories; and answering `reject_once` immediately aborts the turn (`stopReason: "end_turn"`, empty assistant text) instead of returning a tool denial to the model.
4. **Separate finding on `--add-dir` and `additionalDirectories`:**
   - In **`agy acp` 1.5.28**, both `--add-dir <dir>` (8/8 probe runs: single-process, `--process-per-session`, git and non-git workspaces, empty workspace, git and non-git added dirs, multiple dirs outside git under `/private/tmp`, alphabetically later added dir, and `session/resume`) and `session/new` `additionalDirectories` (4/4 runs, advertised via `sessionCapabilities.additionalDirectories: {}`) **preserved `session/new.cwd` as `pwd`** while exposing the added folders for read and write.
   - In **plain `agy --add-dir <dir> -p`**, `--add-dir` **still replaces `pwd`** with the added directory.
   - Because this job requires no code change when ACP approvals do not arrive — and because `MINIMUM_AGY_VERSION` is still `1.5.25` (untested here for ACP `--add-dir`) and ADR-0058 D1 still specifies git-worktree `cwd` without `--add-dir` — non-git resource folders remain refused for `agy` in this change.

## CLI & Schema Inspection (`agy 1.5.28`)

- `agy --help` exposes `--settings` (`Settings for this session only, never saved: a JSON object of settings.json keys, inline or as a file path`) and `--mode` (`accept-edits`, `auto`, `plan`).
- `agy acp --help` exposes `--add-dir`, `--agent`, `--app-data-dir`, `--cli_dir_name`, `--dangerously-skip-permissions`, `--disable-telemetry`, `--gemini-dir`, `--ide-mcp-port`, `--include-default-customizations`, `--log-file`, `--login`, `--process-per-session`, `--sandbox`, `--stdio`. Neither `--settings` nor `--mode` is defined on `agy acp`:
  - `agy acp --settings '{}' --help` → `Error: flags provided but not defined: -settings`
  - `agy acp --mode default` → `Error: flags provided but not defined: -mode`
- Public settings schema (`https://antigravity.google/schemas/v1/settings.json`) defines the permission-control keys read from `~/.gemini/antigravity-cli/settings.json` (or `--settings` on plain CLI):
  - `agentMode`: `""` (default), `"accept-edits"`, `"auto"` (default since `1.5.7`), `"plan"`.
  - `toolPermission`: `"request-review"` (default), `"proceed-in-sandbox"`, `"always-proceed"`, `"strict"` (prompts before every tool action, including file reads, even when an allow rule matches; deny rules apply in every mode).
  - `permissions`: `{ allow?: string[], ask?: string[], deny?: string[] }` with rules of the form `(command|read_file|write_file|read_url|execute_url|mcp|unsandboxed)(...)`.
  - `allowNonWorkspaceAccess`: boolean.
- `agy changelog` (1.5.24–1.5.27) notes:
  - `1.5.25`: added `autoReview` metadata in `agy acp`, and changed user/workspace `PreToolUse` hooks in `hooks.json` to fail open on execution errors/timeouts/invalid JSON.
  - `1.5.26`: added HTTP MCP support in single-process `agy acp`.
  - `1.5.27`: added multimodal audio/video/PDF support in `agy acp`; fixed `PreToolUse` hooks returning `ask`/`force_ask`/`deny` on tools without static permission resources.
  - No release in 1.5.25–1.5.28 added `--settings` or per-session permission overrides to `agy acp`.

## Probe Results

All probes ran from isolated scratch directories under `_ops/2874-probe/` (or `/private/tmp` for non-git multi-root tests) using a raw JSON-RPC 2.0 stdio client (`_ops/2874-probe/probe.mjs`), with `AGY_CLI_DISABLE_AUTO_UPDATE=true` and `GEMINI_*`/`GOOGLE_*`/`AGY_*`/`ANTIGRAVITY_*` stripped from the child environment. Existing native Google sign-in was used without reading, printing, or modifying any auth files or credentials.

### ACP Handshake (`initialize` and `session/new`, trimmed)

```json
{
  "initialize": {
    "protocolVersion": 1,
    "agentInfo": { "name": "Antigravity ACP Server", "version": "1.5.28" },
    "agentCapabilities": {
      "loadSession": true,
      "promptCapabilities": { "image": true, "audio": true, "embeddedContext": true },
      "sessionCapabilities": {
        "resume": {},
        "close": {},
        "load": {},
        "list": {},
        "additionalDirectories": {},
        "fork": {}
      },
      "mcpCapabilities": { "http": true },
      "auth": { "logout": {} },
      "_meta": {
        "antigravity": {
          "tier": true,
          "systemPrompt": { "append": true },
          "autoReview": true
        }
      }
    }
  },
  "session/new": {
    "sessionId": "<session-id>",
    "modes": {
      "currentModeId": "default",
      "availableModes": [
        { "id": "default", "name": "Default", "description": "Ask before edits and commands, per your permission settings." },
        { "id": "accept-edits", "name": "Accept edits", "description": "Approve file edits in the workspace without asking." },
        { "id": "auto", "name": "Auto", "description": "Approve edits and safe commands; ask before irreversible actions." },
        { "id": "plan", "name": "Plan", "description": "Plan carefully before executing a task." }
      ]
    },
    "configOptions": [
      { "id": "model", "category": "model", "currentValue": "gemini-4-neon" },
      { "id": "thought_level", "category": "thought_level", "currentValue": "high" },
      { "id": "mode", "category": "mode", "currentValue": "default" }
    ]
  }
}
```

### Permission & `--settings` Matrix

| Run | Invocation | `session/request_permission` | Observed tool behavior |
| --- | --- | --- | --- |
| `baseline-no-skip` | `agy acp --disable-telemetry` | `0` | `run_command` (`pwd && echo probe-cmd-ok`, exit 0) and `write_file` (`probe-write.txt`) both ran directly |
| `pps-no-skip` | `agy acp --process-per-session --disable-telemetry` | `0` | Same: both `run_command` and `write_file` ran directly |
| `outside-and-sensitive` | `agy acp --disable-telemetry` | `0` | Outside-workspace `write_file` (`../outside-dir/outside1.txt`), workspace `.env` `write_file`, and outside-workspace `run_command` (`touch ../outside-dir/shell-touched.txt`) all ran directly |
| `sandbox-mode` | `agy acp --sandbox --disable-telemetry` | `0` | `run_command` with `BypassSandbox: true` touching outside workspace and workspace `write_file` both ran directly |
| `plan-mode` | `agy acp --disable-telemetry` + `session/set_mode("plan")` | `0` | Prepended `/plan` guidance and wrote `implementation_plan.md` artifact instead of executing workspace actions; no permission gate |
| `top-settings-strict` | `agy --settings '{"toolPermission":"strict","agentMode":""}' acp --disable-telemetry` | `0` | `--settings` silently ignored; `run_command` and `write_file` both ran directly |
| `top-settings-deny` | `agy --settings '{"permissions":{"deny":["write_file(*)","command(*)"]}}' acp --disable-telemetry` | `0` | `--settings` silently ignored; `run_command` and `write_file` both ran directly |
| `settings-file-before-acp` | `agy --settings <deny-settings.json> acp --disable-telemetry` | `0` | `--settings` file validated at root parser (missing path exits with `Error: reading --settings file`), then silently ignored by `acp`; both tools ran directly |
| `plain-cli-settings` (control) | `agy --settings '{"permissions":{"deny":["write_file(*)","command(*)"]}}' -p ... --output-format json` | n/a | **Enforced:** `run_command` failed (`Permission denied for unsandboxed(pwd). Matches user-configured deny rule.`), `write_file` failed (`Permission denied for write_file(...). Matches user-configured deny rule.`), `probe-write.txt` not created |
| `hook-force-ask` | `agy acp --disable-telemetry` + workspace `.agents/hooks.json` `PreToolUse` → `{"decision":"force_ask"}` | `2` | Request #1 (`run_command`, `kind: "execute"`) answered `allow_once` → exit 0; Request #2 (`write_file`, `kind: "edit"`) answered `reject_once` → failed, file not created, turn immediately ended (`stopReason: "end_turn"`, empty reply) |
| `hook-force-ask-skip` | `agy acp --dangerously-skip-permissions --disable-telemetry` + same `.agents/hooks.json` | `2` | Identical to `hook-force-ask` (`force_ask` still escalates even under `--dangerously-skip-permissions`) |

### Trimmed Wire Excerpt: `session/request_permission` (from `hook-force-ask`)

When the permission engine does escalate to `ask`, `agy acp` sends:

```json
{
  "dir": "agent->client",
  "method": "session/request_permission",
  "params": {
    "sessionId": "<session-id>",
    "toolCall": {
      "sessionUpdate": "tool_call",
      "toolCallId": "call_6403630664298412202",
      "name": "run_command",
      "args": { "CommandLine": "pwd && echo probe-cmd-ok", "WaitMsBeforeAsync": 5000, "toolSummary": "Run probe shell command" },
      "status": "pending",
      "kind": "execute",
      "title": "pwd && echo probe-cmd-ok",
      "rawInput": { "CommandLine": "pwd && echo probe-cmd-ok", "WaitMsBeforeAsync": 5000, "toolSummary": "Run probe shell command" }
    },
    "options": [
      { "optionId": "allow", "name": "Allow", "kind": "allow_once" },
      { "optionId": "deny", "name": "Deny", "kind": "reject_once" }
    ]
  }
}
```

```json
{
  "dir": "client->agent",
  "result": { "outcome": { "outcome": "selected", "optionId": "allow" } }
}
```

For `write_file`, the request carries `name: "write_file"`, `kind: "edit"`, `locations: [{ "path": "<cwd>/probe-write.txt" }]`, `rawInput: { "Content": "hello-probe", "Path": "<cwd>/probe-write.txt" }`, `content: [{ "type": "diff", "path": "<cwd>/probe-write.txt", "newText": "hello-probe" }]`, and the same two options (`allow`/`allow_once`, `deny`/`reject_once`). Answering `{"outcome":{"outcome":"selected","optionId":"deny"}}` produces:

```json
{
  "dir": "agent->client",
  "method": "session/update",
  "params": {
    "sessionId": "<session-id>",
    "update": {
      "sessionUpdate": "tool_call_update",
      "toolCallId": "call_12930571417570623415",
      "name": "write_file",
      "status": "failed",
      "kind": "edit",
      "rawOutput": "permission check failed for write_file \"<cwd>/probe-write.txt\": user denied permission for write_file(<cwd>/probe-write.txt)\nDo not attempt to circumvent this denial by rephrasing the command, using alternative tools/scripts (e.g. python, sh, curl), or accessing the same target resource. Proceed without performing this action."
    }
  }
}
```

Immediately following that update, `session/prompt` returns `{"stopReason":"end_turn"}` with no `agent_message_chunk` — terminating the turn rather than letting the model react to the refusal (unlike plain-CLI `--settings` `deny`, where the model saw the denial error and finished the turn cleanly).

### `--add-dir` & `session/new` `additionalDirectories` Matrix

| Run | Mode / Flags | Workspace & Added Dir(s) | Observed `pwd` | Extra dir accessible? |
| --- | --- | --- | --- | --- |
| `add-dir-check` | `agy acp --disable-telemetry --add-dir <extra>` | Git ws + non-git extra | `<ws>` | Yes (read) |
| `add-dir-pps` | `agy acp --process-per-session --disable-telemetry --add-dir <extra>` | Git ws + non-git extra | `<ws>` | Yes (read + write) |
| `add-dir-nongit` | `agy acp --process-per-session --disable-telemetry --add-dir <extra>` | Non-git ws + non-git extra | `<ws>` | Yes (read + write) |
| `adddir-nongit-ws-git-extra` | `agy acp --process-per-session --disable-telemetry --add-dir <extra>` | Non-git ws + git extra | `<ws>` | n/a (`pwd` only) |
| `adddir-empty-ws` | `agy acp --process-per-session --disable-telemetry --add-dir <extra>` | Empty non-git ws + non-git extra | `<ws>` | n/a (`pwd` only) |
| `tmp-add-dir-2` | `agy acp --process-per-session --disable-telemetry --add-dir <e1> --add-dir <e2>` | `/private/tmp` (outside git), 2 extra dirs | `<ws>` | Yes (read both) |
| `z-add-dir-new` & `z-add-dir-resume` | `agy acp --dangerously-skip-permissions --process-per-session --disable-telemetry --add-dir <z-extra>` | `/private/tmp`, `z-extra` alphabetically after `a-ws`, new + `session/resume` | `<ws>` on both | Yes (read on both) |
| `additional-dirs-check` / `pps` / `nongit-ws-git-extra` / `tmp-additional-dirs-2` | `agy acp [--process-per-session] --disable-telemetry` + `session/new { additionalDirectories }` | 1 or 2 extra dirs (git & non-git, repo & `/private/tmp`) | `<ws>` in all 4 | Yes (read + write) |
| `adddir-cli` | `agy --add-dir <extra> -p "Run pwd..."` | Plain CLI `-p` | **`<extra>` (replaced `cwd`)** | n/a |

## What Upstream `agy` Needs to Add

To bring `agy`'s built-in file and shell tools under Host per-tool policy (ADR-058 D1) and enable `agy` as a `tools-off` read-only coordinator (ADR-064 D6) without disturbing the user's cached Google sign-in or mutating workspace files:

1. **Per-session settings/permissions on `agy acp` (including `--process-per-session` workers):**
   - Accept `--settings <json-or-file>` directly on `agy acp` (and forward it to `--worker` processes under `--process-per-session`), or accept an equivalent session-scoped permissions policy in `session/new` / `session/resume` `_meta` (advertised in `initialize` `agentCapabilities._meta.antigravity`).
   - Apply the session overlay **over** `~/.gemini/antigravity-cli/settings.json` (including `toolPermission: "strict"`, `agentMode: ""`, and `permissions: { allow, ask, deny }`) without persisting it to disk and without moving login state.
   - Specifically:
     - `permissions.deny` (e.g. `["write_file(*)", "command(*)"]`) should hard-deny native tools inside `agy` and return a structured tool error so the model can continue a read-only coordinator turn (matching plain `agy --settings ... -p`).
     - `toolPermission: "strict"` or `permissions.ask` (e.g. `["write_file(*)", "command(*)"]`) should reliably emit `session/request_permission` over ACP for every matching native tool call regardless of the user's persistent `settings.json` preset.
2. **Non-fatal tool denial on ACP `reject_once`:**
   - Distinguish a policy-denied single tool call from a user-aborted turn so answering `reject_once` returns the denial tool result to the model and lets the turn continue, rather than ending the turn immediately with empty output (`stopReason: "end_turn"`).
3. **`--add-dir` parity on plain CLI (optional follow-up):**
   - `agy acp --add-dir` and `session/new` `additionalDirectories` preserve `session/new.cwd` on `1.5.28`, while plain `agy --add-dir -p` still replaces `pwd` with the added directory. Confirming or documenting the first `agy` version where ACP `--add-dir` / `additionalDirectories` guarantees primary `cwd` preservation would let downstream hosts drop the git-only resource folder restriction once their minimum `agy` floor covers it.
