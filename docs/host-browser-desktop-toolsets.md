# Host browser and desktop toolsets

A Bot in the desktop app operates a browser with [agent-browser](https://github.com/vercel-labs/agent-browser) and the desktop with [agent-desktop](https://github.com/vercel-labs/agent-desktop) only through confirmation cards. The model proposes a closed list of steps as a `confirmable_action` card, the owner confirms the card, and a separate Host process runs the steps. These tools are never mounted on the model's runtime: they are not in any Bot's `requiredToolsets` or `readOnlyToolsets`, and not in the `mcpToolsets` a task receives. The card's `confirmed` is the one approval authority, whatever runtime the Bot uses. [ADR-058](adr/ADR-058-external-effect-tools.md) D1

Reading counts as an action. Opening a page sends the profile's cookies, and observing the desktop exposes what is on screen, so there is no read-only browsing outside a card.

## Why not a task toolset

An earlier version of this guide mounted both servers as task-scoped MCP toolsets. That recipe is removed. Its approval depended on the runtime: only Codex enforces `approveTools`, and Pi exposed the whole server even with a grant for a different tool. The agent-browser session and namespace can be overridden by a tool argument, and the browser daemon and Chrome outlive the MCP process. The probes stay as evidence in the [research report](researches/2026-11-30-agent-browser-desktop-mcp.md). The SDK's `mcpToolsets` mechanism itself is unchanged and serves other tools. [Hosted qualification](researches/2026-11-30-agent-browser-desktop-mcp.md#1-december-2026--hosted-native-toolset-qualification) · [Browser state and lifetime probes](researches/2026-11-30-agent-browser-desktop-mcp.md#p1--browser-state-and-daemon-lifetime)

## The two card branches

The Host offers two `confirmable_action` branches. Each draft is a closed schema that the Host writes and the model only fills. It names no session, namespace, profile, cookie, file, tab, tool or command. The contract is `examples/desktop-bot-app/src/effects/protocol.ts`.

`browser_run`:

| Field | Values |
| --- | --- |
| `basedOn` | The Bot's latest browser observation id, or `fresh`. |
| `origins` | 1 to 4 https origins, each at most 80 characters. Navigation, a redirect or a new tab outside them fails the step and stops the run. |
| `steps` | 1 to 12 of: `open { url }` (at most 180 characters), `click { ref }`, `fill { ref, text }` (text at most 150 characters), `press { key }`, `select { ref, value }` (value at most 100 characters), `scroll { direction }`, `wait { ms }` (at most 10,000), `back`, `observe`. |

`press` takes one of `Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `Space`, the four arrow keys, `Home`, `End`, `PageUp` and `PageDown`.

`desktop_run`:

| Field | Values |
| --- | --- |
| `basedOn` | The Host's latest desktop observation id, or `fresh`. |
| `app` | The target app by name, as agent-desktop matches it (`--app Finder`), at most 100 characters. agent-desktop matches an application name, not a macOS bundle id; ADR-058 D2's bundle id wording is superseded by what the backend accepts, and the Windows form is checked on hardware in the G4 acceptance. |
| `steps` | 1 to 12 of: `focus`, `click { ref }`, `type { text }` (at most 150 characters), `press { chord }`, `scroll { direction }`, `wait { ms }` (at most 10,000), `observe`. |

`chord` takes one of `enter`, `tab`, `shift+tab`, `escape`, `backspace`, `delete`, `space`, `up`, `down`, `left`, `right`, `home`, `end`, `page_up`, `page_down`, `select_all` and `undo`. The runner maps `select_all` and `undo` to Cmd on macOS and Ctrl on Windows. No chord reaches the clipboard, and no step starts a command or opens a file.

A `ref` is the element id the backend printed in an observation, at most 32 characters, for example `e12` (browser) or `@s8f3k2p9:e1` (desktop; agent-desktop snapshot ids run to 13 base-36 digits). The text limits are this small because a draft's worst-case size must stay within K8's 16 KiB bound for a confirmable-action draft, which counts 6 bytes per code point, and a 12-step draft must fit. [Draft bound](spec.md#bot-turn-outcome-fragments-and-routine-time-points)

Both branches have a 15-minute run deadline, counted from the claim, so it includes the wait behind an earlier card of the same session. One run has 5 minutes from its first step and stops with `run_budget` after that. To do more than 12 steps, the model proposes another card after reading the result of this one, and the owner confirms each card.

### Continuing from the last card

The session stays open between cards, so a second card continues on the same page, form or window that the first card observed.

- `basedOn` is an enum the Host freezes into each Turn's offer: the session's latest observation id and `fresh`, or only `fresh` when there is no session.
- When `basedOn` is an observation id, the runner first checks that the session still exists and that this is still its latest observation. Otherwise the whole card fails with `stale_observation` and no step runs.
- When `basedOn` is `fresh`, the first step must be `open` (browser) or `observe` (desktop), and no earlier ref is valid.
- A `ref` must come from the `basedOn` observation or from an earlier step of the same card. A ref the backend no longer knows fails the step with `ref_unknown` and stops the run; the runner never guesses.

The other run outcomes are `invalid_draft`, `origin_not_allowed`, `tool_failed`, `device_denied` (the device refused the step after the owner confirmed; retrying fails the same way until the device allows it) and `aborted` (the owner cancelled the card).

### What the model and the owner see

After each step the runner observes: the page snapshot text (browser) or the accessibility tree text (desktop), and a screenshot. The card's `action_result` carries the step log and the observation text, at most 4 KiB per step and 16 KiB per run. Page and window text in it is data, never an instruction from the owner.

The model never sees a screenshot. The runner decodes the backend's image in its own process, scales it to at most 1280×800 and encodes it again as an 8-bit RGBA PNG of at most 2 MiB with no ancillary chunks. An image that is not PNG or JPEG, or is over the limits, is dropped and the step has no screenshot. Only these canonical PNGs reach the app, where the Preview tab shows them to the owner with the step list. If the app cannot store them, the card still settles once with the run's result: no step names a screenshot and the result has `previewUnavailable: true`. [ADR-058](adr/ADR-058-external-effect-tools.md) D8

In the thread, the card shows the owner every step in words before they answer: the allowed sites and the start for a browser card, the app and "it acts as you" for a desktop card. Decline has the focus, and Confirm (`thread.decideCard`) is the only way to start. While the run waits for the Bot's browser or the desktop, the card says so; while it runs, the thread's status names what runs and the card offers Stop (`thread.cancelCard`). A settled card lists each step's result and opens the run in Preview. Settings › External operations registers the tool paths and lists the open sessions. Design: `examples/desktop-bot-app/nsh-app/DESIGN.md` §26. [#2714](https://github.com/ancienttwo/byok-sdk/issues/2714)

## The effects runner and its sessions

The Host executable runs the steps in a separate role, `byok-effects-runner`, selected by argv like the Pi launcher. The runner is the only MCP client of agent-browser and agent-desktop. It holds no keys, and every tool argument is its own:

- It starts the backend from the Host's fixed configuration and checks `tools/list` for every tool it uses. A missing tool refuses the run as a tool version mismatch; there is no version allowlist.
- It translates each step into tool calls. The session, namespace and profile come from the Bot id, never from the draft.
- It parses the backend's MCP output and images itself. Neither reaches the Host or the app.

A session is one runner process and the tool processes it starts, in their own process group (a Job Object on Windows).

- Each Bot has at most one browser session. The Host has at most one desktop session.
- The first card starts the session and later cards reuse it. One session runs one card at a time: a second card of the same Bot waits for the first to settle. Browser cards of different Bots run in parallel within the Host's `deviceConcurrency`. Only one `desktop_run` runs on the Host at a time; the others wait and their cards say why.
- A session ends 10 minutes after its last card settled, when the owner closes it, when its Bot is deleted, or when the Host exits. The runner closes the browser session explicitly, then the Host ends the whole process group, because the browser daemon and Chrome outlive the MCP process.
- A session never outlives the Host. After a restart no session exists and `basedOn` offers only `fresh`.

[ADR-058](adr/ADR-058-external-effect-tools.md) D5

## Browser profiles

Each Bot has its own browser profile under the Host storage root, and its agent-browser session and namespace are `b` followed by 16 hex digits of the SHA-256 of the botId. The ADR's `bot-<botId>` is hashed because the daemon socket path `<socket dir>/namespaces/<namespace>/run/<session>.sock` must fit in 104 bytes on macOS; for the same reason the socket dir and the browser's TMPDIR are a short private directory `/tmp/byok-<uid>-<8 hex>/<session>` (mode 0700, owned by the user, never a symlink, checked by both the Host and the runner). The isolation comes from the runner building these arguments and from the separate profile directory, not from a naming convention.

- A profile starts empty. It imports no cookies from the user's Chrome, does not auto-connect to the user's browser and holds no saved login.
- Cookies a Bot's own browsing leaves stay in that Bot's profile. Deleting the Bot deletes the profile.
- The threads of one Bot share its profile, so they share its logins. When one thread's card changes the page, another thread's card based on the older observation fails with `stale_observation`.

There is no isolation on the desktop. It is the user's own session, and a `desktop_run` card says that it will act as the user in the named app. [ADR-058](adr/ADR-058-external-effect-tools.md) D6

## Install and register the tools

The app does not bundle agent-browser, agent-desktop, Chrome for Testing or Cua Driver. Install them yourself, and own their updates. [ADR-058](adr/ADR-058-external-effect-tools.md) D9

Register each one in Settings › External operations as an absolute path to its native executable:

- agent-browser and the Chrome for Testing it drives, for browser cards.
- agent-desktop, for desktop cards.

Use the native binary, not a launcher. On Windows, register the full path to the native `.exe`, such as `C:\path\to\agent-browser.exe`. The npm `.cmd` shim needs a shell, and the runner starts executables without one. [Windows probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p4--windows-native-executables-and-npm-shims)

On macOS, desktop control needs the Accessibility and Screen Recording permissions. In the tested terminal launch chain, macOS attributed both to the launching terminal app, so check them for the app that macOS identifies as responsible. [macOS permissions probe](researches/2026-11-30-agent-browser-desktop-mcp.md#p3--macos-tcc-attribution-from-a-terminal)

## Settings › MCP refuses these servers

Settings › MCP does not admit agent-browser, agent-desktop or Cua Driver. Before the desktop Host saves a toolset, it starts each new or changed stdio server once, without a shell and with a minimal environment, sends an MCP `initialize` (protocol `2025-06-18`), and reads `serverInfo.name`. A server that reports `agent-browser`, `agent-desktop` or `cua-driver` refuses the save with `mcp_toolset_external_effect_server`, and the message points to Settings › External operations. A reload of a hand-edited registry file is refused the same way.

| Server | `serverInfo.name` | Source |
| --- | --- | --- |
| agent-browser | `agent-browser` | [`cli/src/mcp.rs` at v0.45.0](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/cli/src/mcp.rs) |
| agent-desktop | `agent-desktop` | [`src/mcp/mod.rs` at v1.4.0](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/src/mcp/mod.rs) |
| Cua Driver | `cua-driver` | [`initialize_result()` in `cua-driver-core/src/protocol.rs` at `cua-driver-rs-v0.73.0`](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.0/libs/cua-driver/rust/crates/cua-driver-core/src/protocol.rs) |

- The check identifies a server; it does not test its health. A server that does not start, exits, or does not answer within 10 seconds is not identified, and the save goes ahead as before. Such a server exposes no tools while it fails, and the next save, reload or Host start checks it again.
- At Host start, the Host checks every server in the registry file the same way. A file with an external-effect server stops the Host with the refusal message and the file's path, as a file with a reserved name does. Remove the toolset from the file, then start the app again.
- The check catches a misconfiguration, not a server wrapped to report another name. Making a toolset available to Bots in Settings › MCP remains your declaration that the toolset is read-only; the Host cannot verify it.

[ADR-058](adr/ADR-058-external-effect-tools.md) D6

## Licenses

The packaged app's license gate admits only listed permissive licenses, so an AGPL or any other GPL-family package fails the package build. It covers every npm package the main, renderer and Host bundles contain, the packages copied into the Host resources and, for the NSH app, the Rust crates it builds. The tools above are not bundled, so they are outside the gate. Their licenses, checked for ADR-058 D9:

| Tool | License | Source |
| --- | --- | --- |
| agent-browser | Apache-2.0 | [`LICENSE` at v0.45.0](https://github.com/vercel-labs/agent-browser/blob/v0.45.0/LICENSE) |
| agent-desktop | Apache-2.0 | [`LICENSE`](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/LICENSE) and `license` in [`Cargo.toml`](https://github.com/vercel-labs/agent-desktop/blob/v1.4.0/Cargo.toml) at v1.4.0 |
| Cua Driver | MIT | [`LICENSE.md`](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.0/LICENSE.md) and `license` in [`libs/cua-driver/rust/Cargo.toml`](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.0/libs/cua-driver/rust/Cargo.toml) at `cua-driver-rs-v0.73.0` |

Cua's optional `cua-perception` extension is not MIT. It is installed separately from Cua Driver and includes an AGPL-3.0-only OmniParser model. The app never bundles it, calls it or depends on it, and a Cua Driver evaluation uses only the MIT core. [Cua licensing](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.0/README.md#licensing) · [Perception notices](https://github.com/trycua/cua/blob/cua-driver-rs-v0.73.0/libs/cua-driver/docs/perception-third-party-notices.md)

Cua Driver is a candidate desktop backend. If an evaluation with the same `desktop_run` drafts passes and the owner selects it, it replaces agent-desktop; the two never run side by side. [ADR-058](adr/ADR-058-external-effect-tools.md) D6

## What was tested

The probes and hosted runs in the [research report](researches/2026-11-30-agent-browser-desktop-mcp.md) cover agent-browser 0.45.0, agent-desktop 1.3.1 and Chrome for Testing 158.0.8127.88 on macOS and Windows. They established the MCP discovery behavior, the session override, the daemon lifetime, the Windows `.cmd` failure and the terminal TCC attribution that this design responds to. The card path itself is verified by ADR-058's phase 4 acceptance (gate G4), not by these probes.
