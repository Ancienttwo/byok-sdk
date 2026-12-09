# win2 Mica check: #2736 (PR #2829)

- **Date**: 2026-12-10 local (2026-12-09 ~20:00Z run window on win2)
- **Owner approval**: "可以用 win2 验证 Mica" (2026-12-09T16:33Z); "那也是我的机器，你可以装。" (18:50Z, toolchain install on win2); "同意" (19:39Z) to running `portable-msvc.py --accept-license` into `C:\tools\pmsvc`.
- **Packaged commit**: `origin/main` `8242e7203` (contains `2baa921`, #2829, on the NSH v0.9.0 pin from #2965)
- **Machine**: win2, Windows 11 23H2 build **22631.5039**, zh-Hans UI, 1920×1080 at 100 %, NVIDIA GTX 1660 SUPER, console session, wallpaper type Windows Spotlight (`BackgroundType=3`)
- **Transparency effects** (read only): `EnableTransparency=1` (on). System and apps theme: light. `ColorPrevalence=0`.
- **Product code changes**: none (evidence only)

## Verdict

| Area | Client area shows the system backdrop (not opaque) | Wallpaper tint visible |
| --- | --- | --- |
| Title row | **Yes** | Only in some states (see below) |
| Sidebar | **Yes** | Only in some states |
| Main page | **Yes** | Only in some states |
| Inspector | **Yes** | Only in some states |

The window really has Mica: `DWMWA_SYSTEMBACKDROP_TYPE = 2` (`DWMSBT_MAINWINDOW`). All four areas show the expected 50 % tint over Mica's base colour, not an opaque fill. Light is `#f6f6f4`, which is `#faf9f5`/50 % over `#f3f3f3`. Dark is `#1d1d1c`, which is `#191918`/50 % over `#202020`. An opaque canvas would read `#faf9f5` / `#191918`.

In the steady state, Mica on win2 draws its flat base colour with no wallpaper detail, whether the window is active or inactive. Windows' own Explorer window behaves the same way on this machine. One transitional state (after a theme switch) shows the wallpaper's mountain outline through all four areas, so the app's canvas does let wallpaper-sampled Mica through.

**Defect found**: after a theme change *inside the app* (Settings › 通用 › 主题), Mica keeps the previous theme's base colour. The app's 50 % canvas then sits on the wrong base, and the whole window turns mid-grey (`#868685` / `#8d8d8b`). Details below.

## Sampled values

Window rect 1202×802 at (7,0), 96 DPI. Captures use `CopyFromScreen` after `SetProcessDPIAware`, which includes the DWM backdrop. Each box is sampled every 3 px. "flat" means min = max on every channel.

| State | Title row (400,8)-(800,44) | Sidebar (20,300)-(220,600) | Main page (300,200)-(800,700) | Inspector (860,200)-(1190,700) | Mica base it implies |
| --- | --- | --- | --- | --- | --- |
| Light, first launch, active (`light-active.png` same values) | `#f6f6f4` flat | `#f6f6f4` flat | `#f6f6f4` flat | `#f6f6f4` flat | `#f2f3f3` ≈ light `#f3f3f3` |
| Light, inactive (`light-inactive.png`) | `#f6f6f4` flat | `#f6f6f4` flat | `#f6f6f4` flat | `#f6f6f4` flat | same |
| Dark, settled, active (`dark-active.png`) | `#1d1d1c` flat | `#1d1d1c` flat | `#1d1d1c` flat | `#1d1d1c` flat | `#212120` ≈ dark `#202020` |
| Dark, settled, inactive (`dark-inactive.png`) | `#1d1d1c` flat | `#1d1d1c` flat | `#1d1d1c` flat | `#1d1d1c` flat | same |
| Right after switching to dark, active (`after-switch-to-dark-active.png`) | `#868685` flat | `#868685` flat | `#868685` flat | `#868685` flat | `#f3f3f2`: **light** Mica under a dark canvas |
| Right after switching to dark, inactive (`after-switch-to-dark-inactive.png`) | `#848788` | `#888685`, 133–136 | `#868687`, 132–136 | `#858688`, 132–136 | light Mica *with* wallpaper detail |
| Right after switching to light, active (`after-switch-to-light-active.png`) | `#8d8d8b` flat | `#8d8d8b` flat | `#8d8d8b` flat | `#8d8d8b` flat | ≈ `#202020`: **dark** Mica under a light canvas |

Control (Windows Explorer, `DWMWA_SYSTEMBACKDROP_TYPE = 4`, tabbed): its title strip read `#e8e8e8`, flat, identical active and inactive. The taskbar's acrylic over the same wallpaper does vary (`#e3e0f1`…`#eae7f8`), so DWM blur works on this machine. Mica's wallpaper sampling is what stays flat here. That may be the Spotlight wallpaper; I did not change the wallpaper to check.

## The theme-switch defect

Reproduced twice on a fresh window (system theme → 深色 → back, and 浅色 → 深色 → 浅色):

1. The app sets `DWMWA_USE_IMMERSIVE_DARK_MODE` at once (read back as 1 after 深色, 0 after 浅色).
2. The Mica layer does not follow. It keeps the previous theme's base through several activate/deactivate cycles, and during that time the canvas reads `#868685` (dark) or `#8d8d8b` (light). Text contrast on that grey is far below the 4.5:1 that `theme.test.tsx` gates against `#f3f3f3` / `#202020`.
3. A maximize → restore followed by an activation cycle settled it: inactive first, then active. After that, values match the table's "settled" rows.

Following the OS theme ("系统", the default) and starting up were correct in every capture. Only a runtime in-app switch is affected. Inference, not tested: NSH changes the dark-mode attribute without making DWM re-render the system backdrop. Re-applying `DWMWA_SYSTEMBACKDROP_TYPE`, or a `SetWindowPos(SWP_FRAMECHANGED)`, after the attribute change is the usual remedy.

## How the run reached win2

- win-ci was unreachable (Cloudflare tunnel "websocket: bad handshake"), so the package was built on win2 itself.
- **Toolchain installed on win2 and kept** (owner-approved), all at user level:
  - scoop: `rustup-msvc` 1.29.3 (Rust stable 1.100.1), `go` 1.27.5, `llvm` 23.1.7, `inno-setup` 7.1.1 (+ `innounp`)
  - portable MSVC 14.52.37025 + Windows SDK 10.0.28000.0 at `C:\tools\pmsvc\msvc` (`setup_x64.bat`). The script was `portable-msvc.py` (SHA-256 `1791cccc…0a51`), run with scoop's Python 3.15.
- **Build** in `C:\src\mica-build\repo` (shallow clone of `8242e7203`): `bun install`, `bun run build`, then `build:agent-memory-helper`. That last step now needs the three native helper inputs, and win2 cannot build the Darwin ones. I used the `byok-memory-helper-*` artifacts of CI run 48370227211 (same commit), and the repo's check accepted them against the committed pin. Then `nsh.mjs ensure` and `nsh.mjs package --out C:\src\mica-build\pkg`, with `setup_x64.bat`, `SEA_NODE` = official Node v24.22.3 (SHA-256 checked against nodejs.org), `LIBCLANG_PATH`, `RUST_MIN_STACK=268435456`, `CARGO_INCREMENTAL=0`, `RUSTUP_TOOLCHAIN=stable`. Exit 0. Inno Setup 7 produced `BYOK Bots-setup.exe` too (not used).
- **Isolation**: portable folder copied to `%USERPROFILE%\mica-win2\app`. Launched by a temporary per-user Task Scheduler task `mica-win2-byok` (Interactive, Limited) through a `cmd` wrapper that redirected `USERPROFILE`, `HOME`, `LOCALAPPDATA`, `APPDATA`, `XDG_DATA_HOME` to `%USERPROFILE%\mica-win2\home`. Onboarding: 使用自己的密钥配置 Pi → 继续 → 返回 Bot. No key entered, no model turn run.
- **Driving**: PowerShell UI Automation (Invoke/SelectionItem by AutomationId) and the Alt + `SetForegroundWindow` trick for activation. Deactivation moved the foreground to the taskbar.

## win2 before / after

| Value | Before | After |
| --- | --- | --- |
| Input idle | 123,807 s | 53 s (this run) |
| Transparency / theme | `EnableTransparency=1`, apps & system light | unchanged (never written) |
| Display | `\\.\DISPLAY6` 1920×1080 primary | unchanged |
| Real `%LOCALAPPDATA%\BYOK Bots` / `%APPDATA%\io.byok-sdk.byok-desktop-bots` | 2026-12-05T18:41:21 / 18:30:58 | identical |
| Credential Manager `byok` targets | none | none: the run created `com.byok.client.device.4ab4…` and I deleted it |
| Task `mica-*`, `%USERPROFILE%\mica-win2`, BYOK processes | absent | absent (removed) |
| Explorer window on `C:\src\mica-build\pkg` (opened for the control) | — | closed |
| `C:\src\mica-build` (clone, package, Node, helper inputs, scripts) | absent | **kept** for re-checking a fix; delete with `rmdir /s /q C:\src\mica-build` |

## Not checked

- Wallpaper-tinted Mica in the steady state: win2's Mica draws flat even for Explorer. Checking it needs a static picture wallpaper, which means changing personalization.
- Whether the in-app theme persists across restarts: my restart was a forced `Stop-Process`, which also lost onboarding, so it says nothing about a normal quit.
