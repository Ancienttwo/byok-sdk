# Host browser and desktop MCP toolsets

30 November 2026 · [Issue #2595](https://github.com/Ancienttwo/byok-sdk/issues/2595) · [Owner's P5 clarification](https://github.com/Ancienttwo/byok-sdk/issues/2595#issuecomment-7251283364) · SDK base `08fc67858b5e25928a40ec3499f7fd6bf702c3d9`

## Recommendation

Keep Settings › MCP on manual configuration and document the integration as experimental. The pinned SDK appends a positional context path at task launch, and both native MCP binaries reject it before initialization. Publish a runnable operator recipe after the native launch works through the existing `requiredToolsets` and `DaemonConfig.mcpToolsets` contract. The Host supplies the absolute native executable and fixed arguments, maintains the installation and decides which Bots may select the toolset. Qualify each runtime's launch and exact grant before offering that combination as a default. Treat mounting on other runtimes as an explicit opt-in to the whole tool surface exposed by the selected server.

### The three decisions

1. **Recipe location.** Put the canonical recipe in `docs/` for operators. Settings › MCP can link to that guide from its existing toolset editor. The guide should own the supported launcher form, browser state lifetime, runtime-specific grant semantics and device setup. The SaaS and Bot configuration continue to refer to logical ids. [Host registry contract](../spec.md#task-scoped-host-mcp-toolsets) · [Settings › MCP #2561](https://github.com/Ancienttwo/byok-sdk/issues/2561) · [BotProfile #2592](https://github.com/Ancienttwo/byok-sdk/issues/2592)
2. **Browser state.** Document the shared-state limit and use a dedicated toolset id and operator-owned config for each intended browser state scope. The same id can be used repeatedly, so it cannot express a fresh profile for each concurrent task. Keep saved logins, auto-connect and persistent profiles out of a template. Request upstream enforcement of a fixed session and profile per server, with a separate process-lifetime option or an explicit task/workspace-scoped mode. Treat distinct settings as an operational convention until the server refuses caller overrides and the launch chain proves boundary isolation.
3. **One-click presets.** Defer them. Binary discovery alone cannot establish correct launch, isolated browser state, tool authorization or the packaged app's TCC principal. If a follow-up qualifies a combination, a preset can prefill the detected absolute native executable and a minimal exact grant. Activation should state the device scope. A runtime that ignores grants can be documented as a separate, plainly labeled whole-toolset opt-in.

This is the proposed registry shape after the native launch blocker is resolved. Populate the exact tool list from the installed binary and review what each granted capability can do. Browser evaluation, for example, can reach the browser state available to that session. Device installation, upgrades and Chrome for Testing remain operator responsibilities.

```ts
mcpToolsets: {
  'browser-operator-profile': {
    mcpServers: {
      browser: {
        command: '/absolute/path/to/agent-browser',
        args: ['mcp', '--config', '/absolute/path/to/operator-browser.json'],
      },
    },
  },
  desktop: {
    mcpServers: {
      desktop: {
        command: '/absolute/path/to/agent-desktop',
        args: ['mcp'],
      },
    },
  },
}
```

This shape illustrates the zero-grant configuration. On Codex, a useful recipe needs exact per-server `approveTools`. On Pi and other adapters that do not declare `mcpToolApprovals`, adding those names supplies no tool-level boundary. Browser MCP tool profiles and SDK search exposure govern which tools are presented or discovered. Use direct exposure for the introductory guide. Search qualification depends on the exact runtime, platform, launcher and lane. [Adapter capabilities](../adapter-capabilities.md#mcp-toolset-search)

## Probe environment

Mac host was macOS 26.5 (25F71), arm64, with Node v24.18.0, npm 10.9.8, Bun 1.4.3 and hc 0.1.22. The native binaries were obtained from npm with lifecycle scripts disabled. Their MCP server identities reported agent-browser 0.45.0 and agent-desktop 1.3.1. Chrome for Testing was 158.0.8127.88. These are observation versions. [agent-browser v0.45.0](https://github.com/vercel-labs/agent-browser/releases/tag/v0.45.0) · [agent-desktop v1.3.1](https://github.com/vercel-labs/agent-desktop/releases/tag/v1.3.1)

```sh
scratch=/Volumes/D/byok-2595
mkdir -p "$scratch"/{home,mac,cache,tmp,sockets}
cd "$scratch"
env HOME=/Volumes/D/byok-2595/home npm_config_cache=/Volumes/D/byok-2595/cache \
  npm install --prefix /Volumes/D/byok-2595/mac --ignore-scripts --no-audit --no-fund \
  agent-browser agent-desktop
cd "$scratch/mac/node_modules"
cat agent-browser/scripts/postinstall.js agent-desktop/scripts/postinstall.js
cd "$scratch"
env -i PATH="$PATH" HOME=/Volumes/D/byok-2595/home TMPDIR=/Volumes/D/byok-2595/tmp \
  ./mac/node_modules/@agent-browser/cli-darwin-arm64/bin/agent-browser install
```

npm reported three installed packages. The browser package's script prefers its platform package and falls back to a GitHub release download. The desktop script checks bundled binaries and release checksums, links the launcher and can invoke the installed binary to stop legacy command hosts. The probes used the bundled native executables directly and skipped both scripts. The Chrome installer reported `Chrome 158.0.8127.88 installed successfully` in `/Volumes/D/byok-2595/home/.agent-browser/browsers/chrome-158.0.8127.88`. All browser state belonged to this synthetic home or its sibling scratch directories.

## P1 · Browser state and daemon lifetime

### Session selection

The state-only control sent P2's initialization frames to four live MCP children, then issued `tools/call` with `name: "agent_browser_session"` and `arguments: {}`. Both workspaces were empty scratch directories. The two JSON configs were `{"session":"shared","namespace":"labels2595"}` and `{"session":"isolated","namespace":"labels2595"}`.

```sh
hc exec --timeout 45 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p1-session.mjs p1
```

| PID | Native argv and cwd | `response.data` |
| --- | --- | --- |
| 54546 | `mcp --tools core,state --config /Volumes/D/byok-2595/label-shared.json`, `cwd-a` | `{"session":"shared"}` |
| 54547 | Same argv, `cwd-b` | `{"session":"shared"}` |
| 54548 | `mcp --tools core,state --config /Volumes/D/byok-2595/label-isolated.json`, `cwd-b` | `{"session":"isolated"}`. A second call with `arguments: {"session":"shared"}` returned `{"session":"shared"}`. |
| 54549 | `mcp --tools core,state --session directflag`, `cwd-a` | `{"session":"default"}` |

Each server listed 60 tools and exited 0. The fixed config selected the same session key across different working directories. The per-call override also worked. A bare `--session` startup flag did not carry through to the MCP tool's CLI call. The tagged entry code explicitly forwards the config path via `AGENT_BROWSER_CONFIG`. Tool calls can supply their own typed session and namespace. The browser's session key selects its daemon, so equal keys in a namespace should be treated as shared state. [CLI startup](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/main.rs) · [MCP dispatch](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/mcp.rs) · [Upstream browser lifecycle](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/README.md)

### Browser state and lifetime

```sh
hc exec --timeout 95 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p12.mjs p1
hc exec --timeout 180 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p12.mjs p1
hc exec --timeout 165 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p1-cdp.mjs p1
```

In the native-launch attempts both MCP children used `mcp --config /Volumes/D/byok-2595/shared.json` with distinct cwd values. The config set `session=shared`, `namespace=byok2595`, `headed=false` and `executablePath` to the installed Chrome for Testing binary. The child environment also supplied that binary as `AGENT_BROWSER_EXECUTABLE_PATH` and set `AGENT_BROWSER_NO_VERSION_CHECK=1`. The loopback fixture served `/a` with `Set-Cookie: byok2595_marker=alpha; Path=/; SameSite=Lax`. The planned sequence after opening `/a` was `tab_new` with `{"url":"<origin>/second","label":"fromA"}` from child A, then `tab_list` and `eval` with `{"script":"document.cookie"}` from B.

- The first `agent_browser_open` of the loopback fixture exceeded the client's 12 s deadline. With the client deadline extended to 45 s, A (33402) received `exitCode: 1`, `code: "outcome_unknown"` and `Failed to read: Resource temporarily unavailable (os error 35)`. The response said the command reached the daemon without a known outcome and was never retried by the tool. Both MCP children then exited 0. The snapshot 600 ms after EOF still showed detached daemon PID 33405 (PPID 1), its Chrome PID 33407 and helpers, with a session socket under `sockets/namespaces/byok2595/run/shared.sock`.
- The diagnostic repeat set `AGENT_BROWSER_DEBUG=1`, configured Chrome args `--disable-background-networking` and sent `agent_browser_open` with `{"url":"about:blank","webmcp":false}`. It returned the same `outcome_unknown`. MCP PIDs 50296 and 50297 exited 0. Daemon PID 50309 and Chrome PID 50312 were still present at the cleanup snapshot.
- The optional loopback CDP control started Chrome PID 53584 directly with `--headless --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --user-data-dir=/Volumes/D/byok-2595/profile-cdp-shared --disable-background-networking --no-first-run --no-default-browser-check --use-mock-keychain about:blank`. Its readiness check polled the port from `DevToolsActivePort` and required HTTP success at `/json/version`. It ended with `Chrome CDP unavailable for shared` before opening an MCP child.

Daemon survival past MCP shutdown was observed. The one-hour default is upstream documentation and CLI help, with exceptions for headed and externally attached browsers. This run did not wait an hour. The failed launch left actual cookie, login and tab sharing and separate-profile behavior **unverified**. The config key and override observations justify excluding shared authenticated browser state from defaults.

## P2 · MCP discovery before any tool call

Run the scratch stdio client with each native binary and argv `["mcp"]`. It uses newline-delimited JSON-RPC over pipes, with no shell, and sends these frames in order:

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"byok-2595","version":"1.0.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
```

```sh
hc exec --timeout 35 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p12.mjs p2
```

The scratch client used `spawn(command, args, { shell: false, stdio: ['pipe', 'pipe', 'pipe'] })` and sampled `/bin/ps -wwax -o pid=,ppid=,lstart=,command=` before spawn, immediately after the list reply, 750 ms later and after stdin EOF. `HOME`, `TMPDIR` and `AGENT_BROWSER_SOCKET_DIR` were the scratch `home`, `tmp` and `sockets` directories. It closed stdin to stop each server.

| Binary | Observed initialize and list | Process observation |
| --- | --- | --- |
| `agent-browser mcp` | Protocol `2025-06-18`, version `0.45.0`, 33 tools. First three were `agent_browser_tools_profiles`, `agent_browser_open`, `agent_browser_flow_list`. | Only MCP PID 32165 in scope at both samples. Socket directory stayed empty. EOF exit 0. |
| `agent-desktop mcp` | Protocol `2025-06-18`, version `1.3.1`, 75 tools. First three were `desktop_snapshot`, `desktop_find`, `desktop_screenshot`. | Only MCP PID 32173 in scope at both samples. EOF exit 0. |

Chrome and the browser daemon were absent from the samples. The desktop server ran no tool. The tagged desktop code constructs the catalog for `tools/list` and dispatches a command in `tools/call`. The macOS binary does check for owned legacy command hosts before entering MCP mode, so discovery is not literally a process-list-only operation in every environment. A precheck found no running `agent-desktop` in this run. The probe did not instrument every native call or generalize to arbitrary startup config. This bounds the observed cost and behavior of Pi/agy admission on this host. [Browser MCP implementation](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/mcp.rs) · [Desktop MCP implementation](https://github.com/vercel-labs/agent-desktop/blob/v1.3.1/src/mcp/mod.rs) · [macOS legacy startup check](https://github.com/vercel-labs/agent-desktop/blob/v1.3.1/crates/macos/src/system/process/legacy_host.rs)

### Task launch control

The pinned SDK's `withHostToolsetContext` appends a generated positional context-file path after the configured args. It does this for both direct and search target servers, even when no task nonce is available to write into a file. Pi admission observes the configured argv before this append. A successful discovery probe can therefore miss a runtime launch failure. [Context argv projection](../../packages/client/src/daemon/task-runner/mcp-contexts.ts) · [Admission argv](../../packages/client/src/daemon/task-runner/offer-runtime.ts)

```sh
hc exec --timeout 20 --cwd /Volumes/D/byok-2595 /Users/kito/.local/bin/node \
  /Volumes/D/byok-2595/p2-argv.mjs
```

For each native binary this client used argv `["mcp","/Volumes/D/byok-2595/host-toolset-probe.json"]`, wrote the P2 initialize frame and closed stdin. The path was a synthetic positional argument. The browser process (53991) exited 1 without a JSON-RPC response and wrote `Unknown mcp option: /Volumes/D/byok-2595/host-toolset-probe.json`. Desktop (53994) exited 2 and returned its CLI JSON error, `INVALID_ARGS` with `unexpected argument '/Volumes/D/byok-2595/host-toolset-probe.json' found`. Both failed before discovery or model use. A runnable native-only recipe needs an upstream launch form compatible with the existing SDK argv contract.

## P3 · macOS TCC attribution from a terminal

The terminal chain was Herdr Core PID 24944 → Node parent PID 33304 → native `agent-desktop`. A scratch Node launcher spawned the same native binary twice, with argv `["permissions"]` and `["permissions","--request"]`, in the isolated HOME and TMPDIR. The launcher captured stdout/exit and isolated relevant unified log rows by binary path and TCC message id.

```sh
hc run --no-notify --name byok2595-tcc --timeout 55 --cwd /Volumes/D/byok-2595 \
  /bin/sh -c 'exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/Volumes/D/byok-2595/home TMPDIR=/Volumes/D/byok-2595/tmp /Users/kito/.local/bin/node /Volumes/D/byok-2595/p3.mjs > /Volumes/D/byok-2595/p3.out 2>&1'

/usr/bin/log show --start '2026-11-30 03:18:57' --info --debug --style compact \
  --predicate 'subsystem == "com.apple.TCC" AND (eventMessage CONTAINS "Accessibility" OR eventMessage CONTAINS "ScreenCapture" OR eventMessage CONTAINS "AUTHREQ_ATTRIBUTION")'
```

Both CLI processes exited 0. Before and after the request the JSON envelope returned:

```json
{"version":"2.6","ok":true,"command":"permissions","data":{"accessibility":{"state":"granted"},"automation":{"state":"unknown"},"screen_recording":{"state":"granted"}}}
```

The envelope version is independent of the CLI's 1.3.1 release. Existing grants were reported before the request. No grant was made and System Settings stayed closed.

| Service | Message id and context | `AUTHREQ_ATTRIBUTION` fields |
| --- | --- | --- |
| `kTCCServiceAccessibility` | `33307.1` CLI preflight, `33310.1` request helper, `preflight=yes` | `responsible=dev.herdr.core pid=24944`, `accessing=requesting=agent_desktop-4624558c128ed245` with PID 33307 or 33310 |
| `kTCCServiceScreenCapture` | `33307.2` CLI preflight, `33312.1` asynchronous helper request, `preflight=no` on `33312.1` | `responsible=dev.herdr.core pid=24944`, `requesting=agent_desktop-4624558c128ed245` with PID 33307 or 33312 |

TCC named the launching terminal app as responsible in this chain. The helper re-execs the desktop CLI for permission requests. Accessibility was already granted, so the run observed the helper attribution and preflight, without testing a new Accessibility consent dialog. A different terminal or packaged app can have a different attribution chain. **Packaged nsh-app half not probed.** The empty post-run desktop process snapshot and exited terminal were recorded before removing the finished hc entry. [Desktop request helper](https://github.com/vercel-labs/agent-desktop/blob/v1.3.1/crates/macos/src/system/permissions/permission_helper.rs)

## P4 · Windows native executables and npm shims

`win-ci` reported Windows NT 10.0.26200.0 x64, Node v26.13.0, npm 11.20.0 and bsdtar 3.8.9. The orchestrator authorized `C:\byok-2595` as the Windows-only disposable root because that machine exposes only `C:\`. All probe children inherited `HOME=USERPROFILE=C:\byok-2595\home`. `APPDATA` and `LOCALAPPDATA` were the synthetic home's `AppData\Roaming` and `AppData\Local`. `TEMP`, `TMP`, npm cache and npm user config also pointed into the root.

```sh
hc exec --on win-ci --timeout 20 powershell.exe -NoProfile -NonInteractive -Command \
  '[Environment]::OSVersion.VersionString; [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture; foreach ($name in @("node.exe", "npm.cmd", "gh.exe", "curl.exe")) { $cmd = Get-Command $name -ErrorAction SilentlyContinue; if ($cmd) { "$name $($cmd.Source)" } else { "$name absent" } }'
p4_encoded=$(iconv -f UTF-8 -t UTF-16LE /Volumes/D/byok-2595/p4.ps1 | base64 | tr -d '\n')
hc exec --on win-ci --timeout 150 powershell.exe -NoProfile -NonInteractive -EncodedCommand "$p4_encoded"
```

Inside that PowerShell batch, `$root` was `C:\byok-2595`, `$node` was the installed `node.exe` and `$npm` was its sibling `node_modules\npm\bin\npm-cli.js`. The script used these commands after establishing the synthetic environment and creating the subdirectories:

```powershell
& $node --version
& $node $npm --version
& $node $npm install --prefix "$root\npm" --ignore-scripts --no-audit --no-fund agent-browser@0.45.0 agent-desktop@1.3.1
curl.exe -fsSL --max-time 45 -o "$root\native\agent-browser.exe" https://github.com/vercel-labs/agent-browser/releases/download/v0.45.0/agent-browser-win32-x64.exe
$desktop = 'https://github.com/vercel-labs/agent-desktop/releases/download/v1.3.1'
$asset = 'agent-desktop-v1.3.1-x86_64-pc-windows-msvc.tar.gz'
curl.exe -fsSL --max-time 45 -o "$root\$asset" "$desktop/$asset"
curl.exe -fsSL --max-time 45 -o "$root\checksums.txt" "$desktop/checksums.txt"
tar.exe -tzf "$root\$asset"
tar.exe -xzf "$root\$asset" -C "$root\native"
& $node "$root\spawn.cjs"
```

`Get-FileHash` matched the browser release executable to the npm platform executable (SHA-256 `191A4A04BED6FBECC0260EB0FE73F1AB3779A9595BB74E414606B4F57A0FF120`). The desktop tarball matched its release checksum (SHA-256 `6EE4B1E078F4E78792E79F16E32E4A78B9919464AA3C55629B7E27ED53A08C13`) and listed only `agent-desktop.exe`. The browser release shipped a native `.exe` directly.

The scratch Node script invoked `spawn(file, ['mcp'], { shell: false, stdio: ['pipe','pipe','pipe'] })` for each native executable and each existing npm `.bin\*.cmd` shim. Native children received the P2 JSON-RPC frames and stdin EOF. The initial run stopped on the browser shim's synchronous error. The repeat caught synchronous and asynchronous spawn errors and ran all four cases.

| File relative to scratch | Observed output |
| --- | --- |
| `native\agent-browser.exe` | PID 11440, agent-browser 0.45.0, protocol `2025-06-18`, 33 tools, exit 0. Initial run PID 6700 gave the same result. |
| `npm\node_modules\.bin\agent-browser.cmd` | Existing 339-byte shim. Synchronous `spawn EINVAL`; no PID. |
| `native\agent-desktop.exe` | PID 8796, agent-desktop 1.3.1, protocol `2025-06-18`, 75 tools, exit 0. |
| `npm\node_modules\.bin\agent-desktop.cmd` | Existing 336-byte shim. Synchronous `spawn EINVAL`; no PID. |

`tasklist.exe /FI "PID eq <pid>"` reported `INFO: No tasks are running which match the specified criteria.` for each spawned PID. The batch then ran `Get-CimInstance Win32_Process` filtered to the scratch executable paths and `Remove-Item -Recurse -Force -LiteralPath $root`. Both runs returned `cleanup dirExists=False scratchExecutableProcesses=0`. No signal was needed. Document the full path to the native `.exe` for this spawn model. This covers startup and discovery on win-ci. Interactive Windows desktop use and OS policy on other Windows machines require separate evidence.

## P5 · Selection and exact grants

### Setup and command

The scratch harness used the SDK's `TaskRunner`, `McpToolsetRegistry`, admission, start resource and bundled adapters at the pinned base. It reused the repository's claim settlement, Agent-home and loopback model fixtures. Every offer sent `requiredToolsets: ['chosen']`. The registry defined `chosen/mounted` with `allowed_probe` and `ungranted_probe`, and `excluded/outside` with `outside_probe`. All were read-only synthetic markers. The server answered stdio requests and recorded its PID and any tool call in scratch. It parsed a single comma-delimited catalog argument, leaving the SDK's trailing context path outside the catalog.

The model fixture emitted explicit calls for both tools in the exact-grant arm and an explicit `ungranted_probe` call in the no-grant arm. Where Codex omitted the requested tool from the model view, the fixture still emitted the exact Responses namespace and name. Claude exposed MCP tools through native `ToolSearch`. The fixture selected each exact name and called it after discovery. No target opened a browser or accessed the desktop.

```sh
cd /private/tmp/byok-sdk-wt-2595
env HOME=/Volumes/D/byok-2595/home TMPDIR=/Volumes/D/byok-2595/tmp \
  BUN_INSTALL_CACHE_DIR=/Volumes/D/byok-2595/cache/bun bun ci --ignore-scripts
env HOME=/Volumes/D/byok-2595/home TMPDIR=/Volumes/D/byok-2595/tmp \
  BUN_INSTALL_CACHE_DIR=/Volumes/D/byok-2595/cache/bun bun run build
hc exec --timeout 145 --cwd /private/tmp/byok-sdk-wt-2595 /usr/bin/env -i \
  HOME=/Volumes/D/byok-2595/home TMPDIR=/Volumes/D/byok-2595/tmp \
  BYOK_RUNTIME_CONTRACT_TMP=/Volumes/D/byok-2595/tmp \
  PATH=/Users/kito/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin \
  /Users/kito/.local/bin/node node_modules/vitest/vitest.mjs run \
  --config /Volumes/D/byok-2595/p5.config.mts
```

Each runtime child used `/usr/bin/sandbox-exec -f /Volumes/D/byok-2595/p5-loopback.sb <runtime> ...`. The profile denied outbound IP except localhost and access to the mDNSResponder Unix socket. The providers used Chat Completions, Responses, Anthropic Messages or Gemini wire fixtures on `127.0.0.1`, with synthetic homes and placeholders. No real model or auth file was needed. Pi ran the SDK's ordinary bundled launcher and Pi 1.7.0. Codex, Claude and agy used the installed binaries under `/Users/kito/.local/bin`. The final run recorded six completed tasks and six passing cleanup/exclusion checks. An earlier run misread the appended context path as a synthetic tool name, failed to pass Codex's test-only provider variable and passed an undersized agy placeholder. The subsequent run corrected those fixture inputs.

### P5a · Pi toolset mount

Pi's first model request in both arms contained `mcp__mounted__allowed_probe` and `mcp__mounted__ungranted_probe`. No request contained `outside_probe`. The unselected fixture recorded zero starts and zero calls. The exact-grant arm received three model requests and two target calls. The no-grant arm received two model requests and one target call. This establishes task-scoped selection for direct toolsets in this Pi combination. The native tool argv issue from P2 is independent of this fixture's result.

### P5b · Callability with an exact grant or no grant

| Runtime and version | Grant on the selected server | Model-visible and target observations |
| --- | --- | --- |
| Pi 1.7.0 | `['allowed_probe']` | Start resource omitted grants. Both tools visible. Target PID 53700 recorded one call to each tool, both `isError: false`. |
| Pi 1.7.0 | Omitted | Both tools visible. Target PID 53732 recorded the ungranted call, `isError: false`. |
| Codex CLI 0.172.0 | `['allowed_probe']` | Start resource carried `{"mounted":["allowed_probe"]}`. The model saw only `mcp__mounted/allowed_probe`, which returned `fixture reply allowed_probe`. A scripted `mcp__mounted/ungranted_probe` attempt produced no target receipt. Target PID 53804 recorded only the allowed call. |
| Codex CLI 0.172.0 | Omitted | The server started (PID 53859). Two model requests carried zero tools from it. The scripted ungranted call produced zero target receipts. |
| Claude Code 2.1.332 | `['allowed_probe']` | Start resource omitted grants. `ToolSearch` exposed both names. Target PID 53893 received both calls and returned both fixture replies. |
| agy 1.5.20 | `['allowed_probe']` | Start resource omitted grants. Provider saw `mcp_mounted_allowed_probe` and `mcp_mounted_ungranted_probe`. Target PID 53919 received both calls and returned both fixture replies. |

Every P5 task used direct exposure. The installed Codex and agy versions returned `warn` against SDK qualification pins 0.169.0 and 1.5.18. Claude returned `allow` against a qualified version of 2.1.326. These observations cover the tested versions and ordinary start lane. Codex resume, other exposure modes, other runtimes and a live provider turn remain outside the run. The existing SDK contract and the fixture result support limiting defaults to a tested exact-grant combination once the native argv blocker is addressed. [Host grant projection](../../packages/client/src/daemon/task-runner/offer-runtime.ts) · [Codex start grant injection](../../packages/client/src/adapters/codex/codex-adapter.ts) · [Toolset spec](../spec.md#task-scoped-host-mcp-toolsets)

## Follow-up and cleanup

First obtain an upstream native invocation that accepts the SDK's runtime argv and retest it through a real SDK toolset launch with a harmless call. Then propose an operator guide containing the native install requirements, direct registry examples, authorization matrix and browser lifetime guidance. Link it from the Settings › MCP editor. If the spec needs clarification, add a cross-reference explaining that a browser daemon can outlive the SDK's task-scoped mount.

- P1 native MCP children exited or were terminated by their owning client. The client recorded the started daemon, Chrome and helper PIDs, then checked executable and process start identity before signaling. In the decisive run, PID 33405 required `SIGKILL`. Final native snapshots showed `liveSameIdentities: []` and `scratchProcesses: 0`. The CDP control sent `SIGTERM` to its recorded Chrome child PID 53584. The first snapshot still had it and crashpad PIDs 53656 and 53659. The subsequent verification found all three gone and sent no further signal. The four session label controls exited 0.
- P2 PIDs 32165 and 32173 exited 0 on EOF, and the argv controls 53991 and 53994 exited with the argument errors above. P3 recorded two CLI exits and an empty scoped desktop process list. P5's six cases each emitted an empty live-PID list after SDK shutdown and never started the unselected fixture.
- A final Mac check used `/bin/ps -wwax -o pid=,ppid=,lstart=,command=` and filtered executable paths to `/Volumes/D/byok-2595/`. It returned `final scratch-path executable count 0`. Windows returned `cleanup dirExists=False scratchExecutableProcesses=0` in both batches. No other processes were signaled.

## 1 December 2026 · Hosted native toolset qualification

The dedicated job passed both contract cases at `694839ae8e2b47517057809b9256558c0116f7d0` on macOS 15.8.2 (24H232), arm64. It used Pi 1.7.0, Codex CLI 0.169.0, agent-browser 0.45.0, agent-desktop 1.3.1 and Chrome for Testing 158.0.8127.88. The real SDK paired to a local fixture and configured the toolsets through `DaemonConfig.mcpToolsets`. The browser launcher supplied a short private socket directory and executed the native CLI with its configured `mcp` arguments. A scripted loopback provider drove both runtimes. Ordinary PR CI also passed its required check. [Draft PR #2641](https://github.com/Ancienttwo/byok-sdk/pull/2641) · [Qualification run 46638897129](https://github.com/Ancienttwo/byok-sdk/actions/runs/46638897129) · [PR CI run 46638896942](https://github.com/Ancienttwo/byok-sdk/actions/runs/46638896942)

| Case | Hosted observation |
| --- | --- |
| Pi direct selection | The selected browser and desktop catalogs reached the model. The unselected catalogs were absent from its requests. Pi exposed `agent_browser_open` even though `approveTools` listed only `agent_browser_tools_profiles`, consistent with its whole-server mount. The desktop server was initialized and listed; the script issued zero desktop calls. |
| Codex exact grant | With `agent_browser_open` granted, the approved URL received a request. With only `agent_browser_tools_profiles` granted, `agent_browser_open` was absent from the catalog. The scripted exact call returned `unsupported call` and the ungranted URL received zero requests. |

The two earlier runs also passed Pi. The first Codex case ended before dispatch and its cleanup exceeded the macOS Unix socket path limit. After cleanup was isolated, the second run showed the SDK rejecting `BYOK_*` names in the probe's child allowlist. The passing harness kept the executable selector in the Host process and passed a distinctly named synthetic provider value to the child. [Run 46637363559](https://github.com/Ancienttwo/byok-sdk/actions/runs/46637363559) · [Run 46638359724](https://github.com/Ancienttwo/byok-sdk/actions/runs/46638359724)

The hosted evidence covers direct selection and exact grants on these versions. Shared browser profiles, packaged-app TCC and interactive desktop use still need separate evidence before a preset is offered.
