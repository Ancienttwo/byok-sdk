# Host browser and desktop toolsets

Add `agent-browser` for browser use or `agent-desktop` for desktop use as experimental, task-scoped MCP toolsets. The SaaS requests a logical ID in `requiredToolsets`. The Host operator owns the executable and arguments in the device's `DaemonConfig.mcpToolsets`. Configure these toolsets manually, including in Settings › MCP if your Host provides it. [Host MCP toolset spec](spec.md#task-scoped-host-mcp-toolsets)

## Install and configure

Install the native tools you intend to use and, for browser use, install Chrome for Testing. The SDK does not install, pin, download, or verify any of these binaries. You own installation and updates. [agent-browser](https://github.com/vercel-labs/agent-browser) · [agent-desktop](https://github.com/vercel-labs/agent-desktop)

Use the absolute path to each native executable as `command`.

- A bare name would depend on the child's `PATH`. The registry rejects it.
- `npx` adds package resolution and can download a package at launch. Point directly at the installed binary.
- On Windows, use the full path to the native `.exe`, such as `C:\path\to\agent-browser.exe`. The npm `.cmd` shim needs a shell and failed in the shell-free spawn probe. [Windows probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p4--windows-native-executables-and-npm-shims)

Add the entries you need to your existing device config. The registry expects `mcpToolsets.<toolsetId>.mcpServers.<serverName>`, with both toolsets and servers keyed by name. Use direct exposure. The browser entry includes an exact grant for Codex.

```json
{
  "mcpToolsets": {
    "browser-scope": {
      "exposure": "direct",
      "mcpServers": {
        "browser": {
          "command": "/absolute/path/to/agent-browser",
          "args": ["mcp", "--config", "/absolute/path/to/browser-scope.json"],
          "approveTools": ["agent_browser_open"]
        }
      }
    },
    "desktop": {
      "exposure": "direct",
      "mcpServers": {
        "desktop": {
          "command": "/absolute/path/to/agent-desktop",
          "args": ["mcp"]
        }
      }
    }
  }
}
```

Leave `taskContext` unset for both servers. The early report describes an SDK version that appended a positional context-file path, which both native binaries rejected. Since #2624, a server without `taskContext` starts with exactly its configured arguments. The registry has no `env` field, so you cannot pass cloud-browser keys through the toolset configuration. [Device setup](device-setup.md#cli-path) · [Argument probe](researches/2026-11-30-agent-browser-desktop-mcp.md#task-launch-control)

## Choose the runtime and grant

Selecting a toolset mounts its servers for the task. Selection alone leaves the tools within each server unrestricted. Among bundled adapters, only Codex declares `mcpToolApprovals`. On Codex, `approveTools` exposes and preapproves the exact named tools on that server. An omitted or empty grant exposes zero tools, as the no-grant Codex probe observed with a synthetic server. [Grant contract](spec.md#task-scoped-host-mcp-toolsets) · [Grant probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p5b--callability-with-an-exact-grant-or-no-grant)

To use the browser grant above, request `requiredToolsets: ["browser-scope"]` on the SaaS task and select the Codex runtime (`harnessId: "codex"`). That grant exposes `agent_browser_open` on the `browser` server. The ungranted `desktop` entry exposes zero tools on Codex.

Pi and the other bundled runtimes ignore `approveTools`. Selecting a toolset on one of these runtimes is an opt-in to the whole tool surface its servers expose. The tested Pi run exposed `agent_browser_open` even when the only listed grant was `agent_browser_tools_profiles`. Review the tools you expose, including browser evaluation, which can reach the browser state available to its session. [Hosted qualification](researches/2026-11-30-agent-browser-desktop-mcp.md#1-december-2026--hosted-native-toolset-qualification)

## Browser state and desktop permissions

Use one toolset ID and one operator-owned browser config per intended browser state scope. For the `browser-scope.json` above, start with just `{"session":"browser-scope","namespace":"browser-scope"}`. Keep saved logins, auto-connect, persistent profiles, and credentials out of this setup.

A fixed config selected the same session across different working directories. Treat tasks using the same session and namespace as sharing browser state. Tool calls can override both values, so separate configs are a convention and do not isolate tasks. The browser daemon and Chrome can stay alive after the MCP process exits. [Browser state and lifetime probes](researches/2026-11-30-agent-browser-desktop-mcp.md#p1--browser-state-and-daemon-lifetime)

On macOS, check Accessibility and Screen Recording for the app macOS identifies as responsible. In the one tested terminal launch chain, macOS named the launching terminal app for both permissions. Another terminal or the packaged app can have a different responsible app. The packaged app was untested. Windows evidence covers startup and tool discovery only. [macOS permissions probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p3--macos-tcc-attribution-from-a-terminal) · [Windows probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p4--windows-native-executables-and-npm-shims)

## What was tested

These versions identify the tested combinations only. The hosted SDK runs used a scripted loopback provider and a browser launcher with a private socket directory. [Research report](researches/2026-11-30-agent-browser-desktop-mcp.md) · [Final qualification job](https://github.com/Ancienttwo/byok-sdk/actions/runs/46639501010/job/142614638489)

| Platform | Runtime | Tool versions | Result | Evidence |
| --- | --- | --- | --- | --- |
| macOS 15.8.2 arm64 | Pi 1.7.0 | agent-browser 0.45.0, agent-desktop 1.3.1 | Selected catalogs reached the model request. Unselected catalogs stayed absent. Pi exposed the browser tool outside the listed grant. Desktop received discovery only. | [Hosted qualification run](https://github.com/Ancienttwo/byok-sdk/actions/runs/46638897129) |
| macOS 15.8.2 arm64 | Codex CLI 0.169.0 | agent-browser 0.45.0, Chrome for Testing 158.0.8127.88 | Granted navigation reached a loopback fixture. With a grant for a different tool, navigation was hidden and the scripted call was refused. The fixture received zero requests for that call. | [Hosted qualification run](https://github.com/Ancienttwo/byok-sdk/actions/runs/46638897129) |
| macOS 26.5 arm64 | Native stdio or terminal, no SDK runtime | agent-browser 0.45.0, agent-desktop 1.3.1, Chrome for Testing 158.0.8127.88 | Both servers initialized and listed tools. The session override worked. In the inconclusive navigation probe, the daemon and Chrome survived MCP exit. The permission probe observed attribution for two existing grants. | [Report, P1 to P3](researches/2026-11-30-agent-browser-desktop-mcp.md#p1--browser-state-and-daemon-lifetime) |
| Windows x64 | Native stdio, no SDK runtime | agent-browser 0.45.0, agent-desktop 1.3.1 | Both native executables initialized and listed tools. Both npm `.cmd` shims failed to spawn without a shell. | [Report, P4](researches/2026-11-30-agent-browser-desktop-mcp.md#p4--windows-native-executables-and-npm-shims) |
| macOS 26.5 arm64 | Codex CLI 0.172.0 and Pi 1.7.0 | Synthetic MCP server | Codex exposed only the named tool with an exact grant and zero tools without a grant. Pi exposed both tools with or without a grant. | [Report, P5](researches/2026-11-30-agent-browser-desktop-mcp.md#p5--selection-and-exact-grants) |

Still unverified for these native toolsets:

- Sharing cookies, logins, and tabs across tasks, and behavior with separate browser profiles.
- Calls to interactive desktop tools, desktop use on Windows, and permissions in the packaged macOS app.
- Linux, other SDK runtimes, search exposure with these tools, and use with a live model.
