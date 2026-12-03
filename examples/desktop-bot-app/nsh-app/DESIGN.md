# BYOK Bots Desktop UI — Design Standards (`nsh-app`)

This document defines the design system for the NSH Mixed desktop frontend of `examples/desktop-bot-app` (`macOS`, `Windows`, `Linux`). It follows the NSH Design and Coding Guides (`nsh-design-guides`, `nsh`). Every feature screen and `src/ui/` primitive reads from these tokens and rules.

---

## 1. Target Platforms & Interaction Posture

- **Supported targets**: Desktop only — **macOS** (AppKit), **Windows**, **Linux** (GTK4). Mobile and TUI targets are out of scope for this app.
- **Window constraints**: Minimum comfortable content baseline `840 × 560` pt. The shell (§16) is a `240` pt sidebar (`w-60`), the conversation (absorbs surplus), and a `280` pt inspector (`w-70`) that collapses when the window narrows below `1100` pt.
- **Input & focus**: Pointer and keyboard first.
  - Every clickable control shows an intentional hover wash and pressed response without layout shift.
  - Every focusable control exposes a clear `focus-visible:` ring using `ring-ring` / `ring-offset-background`.
  - Default cursor on buttons (never `cursor-pointer` on application action buttons); `cursor-pointer` is reserved strictly for URL links.
  - Dialogs, alert dialogs, sheets, menus, and popovers dismiss on `Escape` and manage focus cleanly.
- **Desktop density scale**:
  - `sm` (compact toolbars / inline badges): `24` pt height (`h-6`), compact horizontal padding (`px-2.5`), `12` pt text (`text-xs`), `14` pt icons.
  - `md` (default desktop controls): `32` pt height (`h-8`), `px-3`, `14` pt body text (`text-sm`), `16` pt icons.
  - `lg` (prominent actions / primary composers): `36` pt height (`h-9`), `px-4`, `14`–`16` pt text, `16` pt icons.
  - List rows: `28`–`36` pt comfortable desktop rhythm.

---

## 2. Visual Language, Alignment & Geometry

- **Three token layers (ADR-054)**: (1) platform defaults — a macOS set, a Windows (Fluent) set, Linux takes the semantic defaults; (2) semantic tokens in `nsh.json` `"theme"` — the only layer components read and the only layer a downstream brand overrides; (3) components in `src/ui/` — no hex, radius or font-size literal and no `platform` check. Status glyphs and copy are not tokens: a brand cannot change them, so a status stays legible after a recolor.
- **iOS inset grouped hierarchy (no brand color)**: The public desktop edition carries no brand palette. The canvas uses `systemGroupedBackground` (`bg-background`), and inset grouped sections (`Card` / `Surface` / `Disclosure`) sit on `secondarySystemGroupedBackground` (`bg-card`) framed by a **1 px `border-subtle` hairline** and no drop shadow. Text inputs (`Input`, `Textarea`, `Select` trigger) take the same hairline plus the very light `shadow-raised` lift in light mode only. Dark mode separates layers by three system grays (`background` `#1c1c1e` → `card` `#2c2c2e` → `popover` `#3a3a3c`), never pure black, and drops `shadow-raised`. The stronger `separator` hairline (`border-border`) stays for dividers inside sections, sidebar edges, and around elevated overlays (`Popover`, `Menu`, `Dialog`, `Sheet`, `Toast`), which float over cards of the same white in light mode.
- **Radius scale, decreasing from outside in** (window `12` → card `14` → control `10` → inner `8`; message input and bubbles `20`). Components ask `src/ui/tokens.ts` `radiusClass(role)` for a role and never name a radius:

  | Role | Token (macOS / Linux) | Windows (Fluent) interim token | Used by |
  | --- | --- | --- | --- |
  | `card` | `radius` `14` pt | `windows-radius` `8` pt | `Card`, `Surface`, `Disclosure`, `Empty`, `Dialog`, `Popover`, `Menu`, `Select` popup, `Toast` |
  | `control` | `radius-control` `10` pt | `windows-radius-control` `4` pt | `md` / `lg` buttons and icon buttons, `Input`, `Textarea`, `Select` trigger, segmented-control track |
  | `inner` | `radius-inner` `8` pt | `windows-radius-inner` `4` pt | compact `sm` buttons, segmented-control thumb and tabs, `ListItem`, menu / select rows, `Disclosure` trigger, `Tooltip` |
  | `composer` | `radius-composer` `20` pt | `windows-radius-composer` `12` pt | message input (`Textarea variant="composer"`), message bubbles (`Bubble`) |

  The `windows-*` tokens are the Windows platform-default layer, held in the semantic file only until NSH themes take per-platform values (ADR-054 interim); `src/ui/tokens.ts` is the single place that picks a set by `platform.os`. Circular switches, badges, avatars, and progress bars use `rounded-full`; the checkbox box and skeleton bars keep `rounded-sm`.
- **iOS component defaults**:
  - Grouped list rows (`ListItem`) keep a `44` pt minimum height (`min-h-11`).
  - Toggle switches (`Switch`) render borderless pills with `systemFill` off tracks, `systemGreen` (`bg-success`) on tracks, and white thumbs (`bg-success-foreground`).
  - Segmented controls (`Tabs`) render borderless `systemFill` (`bg-muted`) tracks with a sliding `bg-segmented-thumb` (`#ffffff` light / `#636366` `systemGray2` dark) indicator and semibold active labels.
  - Filled buttons (`Button` `primary` in `systemBlue`, `danger` in `systemRed`) render borderless with the iOS filled-button text weight (`font-semibold`).
- **Semantic spacing scale**: Use Tailwind spacing steps exclusively (`gap-0.5` = `2` pt, `gap-1` = `4` pt, `gap-2` = `8` pt, `gap-3` = `12` pt, `gap-4` = `16` pt, `gap-6` = `24` pt, `gap-8` = `32` pt). No arbitrary point classes (`p-[13px]`, `text-[15px]`) in components or pages.
- **Alignment spines**: Sibling sections share leading content insets (`p-6` page canvas, `p-4` card/panel padding). Form fields align along a consistent label -> control -> helper/error vertical spine.
- **Fit at the minimum width**: Every row fits its card at the `840` pt minimum window. In a row of text next to actions or a badge, the text side takes `flex-1` (a text column also takes `min-w-0`) so its text wraps and the actions keep their natural width. A table column that holds a badge takes a fixed Tailwind width with `shrink-0` (`w-36 shrink-0`) on its header and on every cell, so the badge fits and the columns stay aligned.
- **UI layer isolation**: Feature screens and `App.tsx` compose exclusively from `src/ui/` plus layout primitives (`View`, `Text`, `Scroll`, `List`) from `"nsh"`. Pages never import `"nsh/base"` controls directly, never embed raw hex/RGB/HSL literals or palette classes (`bg-zinc-*`, `bg-blue-*`), never write arbitrary radius / font-size / color values (`rounded-[…]`, `text-[13px]`), never branch on `platform` for a look, and never invent one-off control heights or radii. `scripts/nsh.test.mjs` guards the literal forms.

---

## 3. Semantic Theme Tokens (`nsh.json` `"theme"`)

All colors below are declared once in `nsh.json` (`theme.cssVars`) as static `light` and `dark` iOS system-palette sets — no brand hexes, no custom tweaks, and no runtime system-accent lookup — and consumed strictly via semantic tokens (`bg-*`, `text-*`, `border-*`, `ring-*`, `rounded-(--…)`, `token(...)`). Radii live in `theme.cssVars.theme` (one value for both appearances). NSH `2964346` leaves shadows out of `theme.cssVars`, so `shadow-raised` is the one texture token declared in `nsh.json` `"tailwind"` `"shadow"`; `src/ui` turns it off in dark mode (`dark:shadow-none`). Appearance defaults to `"system"` (`store.ts`) and switches exclusively through `store.setAppearance` → NSH `setColorScheme(mode)`. State never relies on color alone — every status indicator pairs color with an explicit text label and distinct symbol/glyph.

| Token Role | iOS Semantic Source | Usage | Light | Dark |
| --- | --- | --- | --- | --- |
| `radius` | Inset grouped section | `card` radius role | `0.875rem` (`14` pt) | `0.875rem` (`14` pt) |
| `radius-control` | Button / text field | `control` radius role | `0.625rem` (`10` pt) | `0.625rem` (`10` pt) |
| `radius-inner` | Nested row / thumb | `inner` radius role | `0.5rem` (`8` pt) | `0.5rem` (`8` pt) |
| `radius-composer` | Message field / bubble | `composer` radius role | `1.25rem` (`20` pt) | `1.25rem` (`20` pt) |
| `windows-radius` / `-control` / `-inner` / `-composer` | Fluent `8` / `4` / `4`, message input `12` | Windows platform defaults (ADR-054 interim; read only by `src/ui/tokens.ts`) | `0.5rem` / `0.25rem` / `0.25rem` / `0.75rem` | same |
| `background` / `foreground` | `systemGroupedBackground` / `label` | Primary app canvas & primary text | `#f2f2f7` / `#000000` | `#1c1c1e` / `#ffffff` |
| `card` / `card-foreground` | `secondarySystemGroupedBackground` / `label` | Inset grouped sections & cards (1 px `border-subtle` frame) | `#ffffff` / `#000000` | `#2c2c2e` / `#ffffff` |
| `popover` / `popover-foreground` | `secondarySystemGroupedBackground` (elevated) / `label` | Elevated menus, popovers, dialogs, sheets, tooltips | `#ffffff` / `#000000` | `#3a3a3c` / `#ffffff` |
| `primary` / `primary-foreground` | `systemBlue` / white | Filled primary CTAs, active tint, focus ring | `#007aff` / `#ffffff` | `#0a84ff` / `#ffffff` |
| `bubble-user` / `bubble-user-foreground` | = `primary` / `primary-foreground` | The user's own message bubbles (`Bubble`); a brand overrides these to color messages apart from the primary button | `var(--primary)` / `var(--primary-foreground)` | `var(--primary)` / `var(--primary-foreground)` |
| `secondary` / `secondary-foreground` | `systemFill` / `label` | Quiet actions, neutral pills | `rgba(120, 120, 128, 0.2)` / `#000000` | `rgba(120, 120, 128, 0.36)` / `#ffffff` |
| `muted` / `muted-foreground` | `systemFill` / `secondaryLabel` | Subtle wells, switch off track, captions | `rgba(120, 120, 128, 0.2)` / `rgba(60, 60, 67, 0.6)` | `rgba(120, 120, 128, 0.36)` / `rgba(235, 235, 245, 0.6)` |
| `tertiary-foreground` | `tertiaryLabel` | Input & select placeholder text | `rgba(60, 60, 67, 0.3)` | `rgba(235, 235, 245, 0.3)` |
| `accent` / `accent-foreground` | `systemFill` / `label` | Hovered / focused rows & menu items | `rgba(120, 120, 128, 0.2)` / `#000000` | `rgba(120, 120, 128, 0.36)` / `#ffffff` |
| `destructive` / `destructive-foreground` | `systemRed` / white | Destructive actions & validation errors | `#ff3b30` / `#ffffff` | `#ff453a` / `#ffffff` |
| `success` / `success-foreground` | `systemGreen` / white | Switch on track, verified confirmations | `#34c759` / `#ffffff` | `#30d158` / `#ffffff` |
| `warning` / `warning-foreground` | `systemOrange` / white | Cautions & degraded states | `#ff9500` / `#ffffff` | `#ff9f0a` / `#ffffff` |
| `border` / `input` / `ring` | `separator` / `separator` / `systemBlue` | Dividers and overlay frames, checkbox frame, focus ring | `rgba(60, 60, 67, 0.29)` / `rgba(60, 60, 67, 0.29)` / `#007aff` | `rgba(84, 84, 88, 0.6)` / `rgba(84, 84, 88, 0.6)` / `#0a84ff` |
| `border-subtle` | black / white `8%` | 1 px hairline frame of cards and text inputs | `rgba(0, 0, 0, 0.08)` | `rgba(255, 255, 255, 0.08)` |
| `shadow-raised` (`nsh.json` `"tailwind"` `"shadow"`) | very light lift | Text inputs in light mode only (`shadow-raised dark:shadow-none`) | `0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 12px rgba(0, 0, 0, 0.04)` | none |
| `segmented-thumb` | `secondarySystemGroupedBackground` / `systemGray2` | Native segmented-control sliding thumb | `#ffffff` | `#636366` |
| `chart-1` .. `chart-5` | `systemBlue` / `systemGreen` / `systemOrange` / `systemRed` / `secondaryLabel` | Data series tokens (iOS semantic) | `#007aff` / `#34c759` / `#ff9500` / `#ff3b30` / `rgba(60, 60, 67, 0.6)` | `#0a84ff` / `#30d158` / `#ff9f0a` / `#ff453a` / `rgba(235, 235, 245, 0.6)` |
| `sidebar*` | `secondarySystemGroupedBackground` (dark: `systemGroupedBackground`) / `label` / `systemBlue` / `systemFill` / `separator` | Persistent sidebar chrome & active item | `#ffffff` / `#000000` / `#007aff` / `rgba(120, 120, 128, 0.2)` / `rgba(60, 60, 67, 0.29)` | `#1c1c1e` / `#ffffff` / `#0a84ff` / `rgba(120, 120, 128, 0.36)` / `rgba(84, 84, 88, 0.6)` |
| `badge-primary` / `-success` / `-warning` / `-danger` | `systemBlue` / `systemGreen` / `systemOrange` / `systemRed` tint | Generic status pills paired with `foreground` (`label`) text | `color-mix(in srgb, var(--primary\|success\|warning\|destructive) 16%, transparent)` | `color-mix(in srgb, var(--primary\|success\|warning\|destructive) 24%, transparent)` |
| `host-starting` / `-foreground` | `systemBlue` tint / `label` | Host `starting` state (`◐ Starting`) | `var(--badge-primary)` / `#000000` | `var(--badge-primary)` / `#ffffff` |
| `host-running` / `-foreground` | `systemGreen` tint / `label` | Host `running` state (`● Running`) | `var(--badge-success)` / `#000000` | `var(--badge-success)` / `#ffffff` |
| `host-restarting` / `-foreground` | `systemOrange` tint / `label` | Host `restarting` state (`↻ Restarting`) | `var(--badge-warning)` / `#000000` | `var(--badge-warning)` / `#ffffff` |
| `host-stopped` / `-foreground` | `systemFill` / `label` | Host `stopped` state (`■ Stopped`) | `rgba(120, 120, 128, 0.2)` / `#000000` | `rgba(120, 120, 128, 0.36)` / `#ffffff` |
| `host-failed` / `-foreground` | `systemRed` tint / `label` | Host `failed` state (`▲ Failed`) | `var(--badge-danger)` / `#000000` | `var(--badge-danger)` / `#ffffff` |

There is no `attention` token: an item that waits on the user uses `warning` (same value and meaning); a separate token is added only when a downstream needs the two apart (#2694 D10). `ai-surface` is not a token yet either (#2694 D13).

**Contrast gate**: `src/ui/theme.test.tsx` resolves the tokens in both appearances and fails when a body-text pair drops below WCAG `4.5:1` (`foreground` on `background`, `card-foreground` on `card`, `popover-foreground` on `popover`, `sidebar-foreground` on `sidebar`, the `-foreground` of the `secondary` / `accent` / `muted` fills on a card or popover) or a status pill (`Badge` and `host-*` label on its tint over a card) drops below `3:1`. The accepted trade-offs below are held at a `3:1` floor so an override cannot push them further down.

**Accepted contrast trade-off (#2540)**: Using the iOS system values as-is leaves white labels on `systemBlue` filled buttons below WCAG 4.5:1 (`4.0:1` light `#007aff`, `3.65:1` dark `#0a84ff`) and on `systemRed` danger buttons (`3.55:1` light, `3.41:1` dark), `bubble-user-foreground` on `bubble-user` likewise (it defaults to `primary`), `muted-foreground` (`secondaryLabel`) measures `3.3:1`–`3.4:1` on light surfaces, and `systemOrange` / `systemGreen` status text is lighter on light backgrounds. This is accepted to match iOS: status never relies on color alone (glyph + label), and status pills (`Badge` and `host-*`) use `label` text (`#000000` / `#ffffff`) on a system-color tint. If a target later requires WCAG AA, adopt Apple's iOS Increase Contrast variants rather than custom hexes.

---

## 4. Platform Typography & CJK Invariant (ADR-052 D4)

- **Default UI font**: Platform native sans (`font-sans` omitted/default).
- **Monospace**: Used only for identifiers, bridge method names, shortcuts, and `tabular-nums` aligned numbers (`font-mono`).
- **Windows CJK `<Input>` / `<Textarea>` invariant**:
  - `nsh.json` defines `"tailwind": { "fontFamily": { "cjk": "Microsoft YaHei UI" } }`.
  - `Input`, `Textarea` and `MarkdownView` apply `platformTextFont()` from `src/ui/tokens.ts` (`font-cjk` whenever `platform.os === "windows"`) so Chinese characters never fall back to Windows `"Segoe UI"` tofu (`□□□□`). Feature screens never import raw `"nsh/base"` `Input` and never specify font families individually.
- **No uppercase or expanded tracking on CJK labels**.

---

## 5. Motion Tokens & Policy

Motion explains state transitions without delaying immediate desktop actions:

| Token | Value | Use |
| --- | --- | --- |
| `instant` | `duration-100` (`~100–120ms`) | Hover wash, border/color state transition (`ease-out`) |
| `fast` | `duration-150` (`~150–180ms`) | Button press scale (`0.97`), icon button press (`0.95`), popup exit (`ease-in`) |
| `base` | `duration-200` (`~200–240ms`) | Toggle switch thumb slide, collapsible height reveal, overlay enter (`ease-out` / `ease-in-out`) |
| `slow` | `duration-300` (`~300–360ms`) | Dialog / Sheet presentation (`fade` + subtle scale/slide) |
| **Reduced motion** | `motion-reduce:*` & `reduceMotion()` | Transitions become instant; press scale clamps to `1.0`; collapsible `reveal` and continuous spinner animations pause or simplify cleanly. |

---

## 6. Motion Inventory — Foundations & Gallery Screen

Written before `src/ui/` implementation. Every state change on the Gallery screen accounts for tool, tokens, and `reduceMotion`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Hover & press on `Button`, `IconButton`, `MenuItem` | Transition colors (`duration-100 ease-out`), press scale `active:scale-[0.97]` (`active:scale-[0.95]` on `IconButton`) with `duration-150 ease-out` | `motion-reduce:transition-none motion-reduce:active:scale-100` |
| Glyph / label swap (Disclosure chevron, Copy/Submitted status, Spinner active) | Disclosure chevron & expand state swap cleanly; interactive state color fade `duration-150` | `motion-reduce:transition-none`; state remains explicit via label & symbol |
| Selection movement (`Tabs` Gallery appearance switcher and platform-look preview, `Switch` thumb, `Checkbox` tick) | Switch thumb `transition-transform duration-200 ease-in-out`; Tab/Checkbox state wash `duration-150`; a platform-look switch swaps radius classes in place with no transition (`none`), as an appearance switch does | `motion-reduce:transition-none` (thumb jumps cleanly to end state) |
| Content arriving or leaving (`Toast` banner, Host-state preview swap) | `Toast` enters/exits natively; Gallery list sections are static so no staggered wave needed (`none`) | Instant appearance/disappearance; state remains legible via text + glyph |
| Surface opening or closing (`Dialog`, `Sheet`, `Popover`, `Menu`, `Tooltip`) | `Dialog` (`animation="slide"` or `"fade"` when `reduceMotion()`); Popover/Menu/Tooltip share `duration-150` fade/scale popup chrome | `reduceMotion()` forces `animation="none"` on `Dialog`/`Sheet`; popups appear immediately |
| User-triggered layout change (`Disclosure` / `Collapsible` expand/collapse) | `Collapsible reveal={!reduceMotion()}` native clipped height spring | `reveal={false}` — expands/collapses immediately without height animation |
| Drag / swipe / throw | None (Foundations Gallery contains no draggable sliders/splitters/drawers) | N/A |
| Loading & progress (`Button loading`, `Spinner`, `Skeleton`) | Spinner shows visual + accessible loading status (`accessibilityState={{ busy: true }}`), `Skeleton` subtle muted bar | Continuous spin omitted/static indicator shown under `reduceMotion()`, busy state label preserved |
| Live / continuous updates | None in Gallery (live Host stream belongs to Shell/Conversation feature slices) | N/A |

---

## 7. Motion Inventory — Keys Screen (Slice 2)

Written before `KeysScreen.tsx` implementation. Every state transition accounts for tool, tokens, and `reduceMotion()`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Stored provider row selection & hover wash (`keys.list`) | `ListItem` `MOTION_CLASSES.interactiveColor` (`transition-colors duration-100 ease-out`) highlighting selected `bg-sidebar-accent` row | `motion-reduce:transition-none`; selection state stays explicit via `accessibilityState={{ selected }}` and trailing active indicator |
| Busy section lock during `keys.list` / `keys.submit` / post-receipt reload | `Button loading={busy()}` shows inline `Spinner` + `accessibilityState={{ busy: true }}`; fields disable immediately with `disabled:opacity-50` without layout shift | `motion-reduce:` stops continuous spin animation while preserving busy text & disabled state |
| Dynamic visible fields from `modelRouteView()` (vendor / auth / pi_model swaps) | Clean instant conditional mount (`<For>` / `<If>`) aligned along uniform `Field` vertical spine; zero jittery reflow | Identical instant mount/unmount; error and required markers stay explicit in text |
| Select dropdown open/close (`provider_kind`, `adapter`, `auth_mode`, `thinking_level`, `model`) | `Select` popup chrome uses `MOTION_CLASSES.popupTransition` + `popupStarting` / `popupEnding` (`duration-150` fade/scale) | `motion-reduce:transition-none` — opens/closes immediately |
| Secret input clearing & submission feedback | Masked `Input` `MOTION_CLASSES.interactiveColor`; secret signal clears synchronously before `keys.submit` FFI transfer; `Receipt` (`role="region"` + `accessibilityLiveRegion="polite"`) or `RefusalNote` (`role="alert"`) appears cleanly in-flow | `motion-reduce:transition-none`; secret-free receipt and typed refusal code appear immediately |
| `ReplaceKeyForm` mount when editing `auth_mode !== "none"` stored profile | Conditional card section for stored-profile credential replacement + `configuration_pending` `Badge` (`warning` symbol + label) | Instant show/hide; status relies on explicit label & symbol, never color alone |

---

## 8. Motion Inventory — Shell & Recovery (Slice 3)

Written before Slice 3 implementation. Every state change across workspace navigation, Host supervision, recovery dialogs, tray/window lifecycle, and login item toggles accounts for tool, tokens, and `reduceMotion()`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Shell navigation (Bot list, settings mode, inspector) | See §16; the workspace sections and their `mod+1..4` shortcuts are gone | See §16 |
| Toast notices (Keys save receipt or refusal, Gallery demos) | `ToastRegion` stacks up to four `Toast`s bottom-right with `closeOnEscape={false}`; each enters and leaves with `MOTION_CLASSES.popupTransition` (`duration-150 ease-out`) from `popupStarting` to `popupEnding` (`opacity-0 scale-95`), auto-dismisses after 5s (paused while hovered/expanded) or via its Dismiss button, and never intercepts Escape from open dialogs | `motion-reduce:transition-none`; a toast appears and leaves at once, its tone stays explicit via icon and title |
| Live Host status badge transitions (`HostStateBadge`) | Semantic host-state token colors + distinct symbol (`◐`/`●`/`↻`/`■`/`▲`) + label; Gallery previews write to an isolated preview signal so live `hostReady()` is unaffected | Instant pill swap without color transition; non-color symbol & label always shown |
| Recovery panel (`stopped` / `failed`), `Dialog` confirmations, and diagnostics export | `Dialog` (`role="alertdialog"`, `animation={dialogAnimation()}`) handles Escape dismissal and focus restore cleanly; shared `recoveryBusy` (and, for the diagnostics export, quitting) disables buttons without layout shift; diagnostics output (stopped card only: the failed card's Host has exited, so it points to Restart Host) announces via `accessibilityLiveRegion="polite"` | `dialogAnimation()` resolves to `"none"`; status & refusal banners appear immediately |
| Restart Host from the recovery card, application menu, or its `mod+shift+r` shortcut | No animation: every entry calls the guarded store `restartHost()`; the menu item and its shortcut disable on the shared quitting / recovery-busy / starting predicate; the recovery card's button shows `Button loading` while the restart runs | Spinner stops under `motion-reduce:`; busy and disabled states stay explicit |
| Tray menu, close-to-tray hide, and `reopen` / `secondInstance` show | Window hides in place (`closeOnPress: false` -> `win.hide()`) and restores via unified store `showMainWindow()`, preserving mounted UI state & in-flight locks | Identical instant hide/show window transitions |
| Login item toggle (`settings.loginItem` / `settings.setLoginItem`) | `Switch` thumb `MOTION_CLASSES.switchThumb` (`transition-transform duration-200 ease-in-out`) reflects OS-authoritative state after bridge resolution; Linux displays explicit unsupported notice | `motion-reduce:transition-none`; switch state jumps cleanly to resolved OS boolean |

---

## 9. Motion Inventory — Conversation Workspace (Slice 4)

Written before `src/features/conversation/` implementation. Every state change in the bot rail, profile editor, transcript, and composer accounts for tool, tokens, and `reduceMotion()`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Bot rail selection & hover wash | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the selected Bot's conversation swaps in only once its own `k8.view` read lands (no stale transcript under the new header) | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bot state badge changes (`Idle`, `Working`, `Waiting for you`, `Profile updating`, `Runtime unavailable`, `Archived`) | `Badge` pill swap: semantic tone plus symbol and label, so state never relies on color alone | Instant swap; symbol and label always shown |
| Profile editor replacing the conversation pane (create / edit / close) | Instant conditional `<If>` mount on the same `Field` spine; Save and Archive show `Button loading` while their command runs | Identical instant mount; busy and error text stay explicit |
| Archive confirmation | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`; focus moves into the dialog and returns on close; Escape keeps the Bot | `dialogAnimation()` resolves to `"none"`: the dialog appears and leaves at once |
| Streaming reply (`working` row draft) | `MarkdownView streaming` (`TextView` `options={{ streaming: true }}`): only changed blocks re-render, with a static `▍` caret after the last block; no fade or typewriter effect | Same: text appears as it arrives; the caret is static, never blinking |
| New rows and row updates in the transcript | `List` keyed by the Host's stable item keys (`e<seq>` / `t<turnId>` / `q<questionId>` / `w<widgetId>`; a widget's new rev replaces its card in place under the same key), `alignment="bottom"`, `initialScrollAtEnd`, and `maintainVisibleContentPosition` so streaming text and new messages keep the reading position; rows insert without enter animation | No animation either way; scroll position rules are unchanged |
| Folded history toggle (rows above the latest clear) | `Button` label swap (`Show N earlier messages` / `Hide N earlier messages`); the open state lives in the store per Bot, so switching Bots or sections keeps it; a Bot that leaves the Host's snapshot drops it | Instant show/hide of the folded rows |
| Send / Cancel Turn / Clear context / Answer | `Button loading` while the command runs; a failed command shows `role="alert"` text in flow without layout shift of the controls | Spinner stops under `motion-reduce:`; busy and disabled states stay explicit |
| `k8.view` failure | The last snapshot stays on screen; a `role="alert"` banner with Retry appears above it | Instant appearance |
| Drag / swipe / throw | None in this workspace | N/A |

---

## 10. Motion Inventory — Activity & Settings (Slice 5)

Written before `src/features/activity/` and `src/features/settings/` implementation. Every state change in the activity cards, approval decisions, device facts, and Dreaming preferences accounts for tool, tokens, and `reduceMotion()`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Activity cards arriving, updating, or leaving (`activity.cards` on section entry, each Host state hint, Retry, and after a decision) | `List` (`viewport="parent"`) keyed by `taskId`; each recycled cell mounts its card by the current `taskId`, so a reused cell carries no state of the card it showed before; rows insert and update without enter animation | No animation either way; content is the same |
| Card timeline expand/collapse | `Disclosure` (`Collapsible reveal={!reduceMotion()}`); the expanded set lives in the store by `taskId`, so a reload, a recycled cell, or a section switch keeps it | `reveal={false}`: expands and collapses at once |
| Approval status changes (`pending` → `approved` / `rejected`, by either entry) | `Badge` pill swap: semantic tone plus symbol (`◐` / `✓` / `✕`) and label, so status never relies on color alone; a pending approval sits outside the `Disclosure`, so it shows while the card is folded | Instant swap; symbol and label always shown |
| Approve / Reject confirmation | Native `confirmAlert` (`AlertDialog`, the OS alert dialog): the platform presents it, moves focus in and back, and Escape cancels it (`closeOnEscape`) | The OS alert follows the system's reduced-motion setting |
| Approve / Reject running and its result | `Button loading` while the decision runs (both buttons disabled); a Host refusal (a stale approval included) shows `role="alert"` text in flow and the cards reload to the decided state | Spinner stops under `motion-reduce:`; busy and disabled states stay explicit |
| `activity.cards` failure | A `role="alert"` banner with Retry replaces the list; no stale cards stay on screen | Instant appearance |
| Settings load and Refresh (`settings.device`, `settings.get`) | Loads only when the section shows or Refresh is pressed; `Button loading` on Refresh; device facts, runtimes, and doctor checks swap in at once when the read lands | Spinner stops under `motion-reduce:`; content appears at once |
| Runtime and health check status | See §17: `runtimeStatus.ts` glyph + label, `quiet` unless the status waits on the user | Instant swap; symbol and label always shown |
| Dreaming switch and model choice | `Switch` thumb `MOTION_CLASSES.switchThumb` (`duration-200 ease-in-out`); `Checkbox` state wash `duration-150`; the `#1` / `#2` order label swaps in the row label | `motion-reduce:transition-none`: thumb and tick jump to the end state; order stays explicit in text |
| Dreaming save | `Button loading` while `settings.setDreaming` runs; Refresh shows `Button loading` and stays disabled until the save settles, also after a section switch remounts Settings (its read waits for the save); Save in turn disables while a settings read runs; the result shows in a polite live region, a failure as `role="alert"` text | Spinner stops under `motion-reduce:`; result text appears at once |
| Diagnostics export while the Host is not running | The button disables and a muted note explains why, in flow without layout shift | Identical |
| Drag / swipe / throw | None in these workspaces | N/A |

## 11. Language

Settings › General uses the shared Select. The current choice remains selected as the renderer updates in place,
with the native Select focus and keyboard behavior. The change has no added motion. Language names use their own
scripts so the setting remains usable in every locale. Status rows retain glyphs and use translated labels. The
sidebar and fact columns size proportionally, and action rows can wrap. Windows Inputs and Textareas retain
`font-cjk` for every selected language.

---

## 12. Motion Inventory — Conversation Widget Cards (#2555)

Written before `src/features/conversation/widgets/` implementation. It covers the read-only cards (S1) and the `choice`, `form` and `confirm_action` cards (S2). Every state change accounts for tool, tokens, and reduced motion:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Card state changes (`ready`, `partial`, `empty`, `degraded`, `failed`, `upgrade_required`) | Instant swap inside a body of one fixed height per component and a notice line that keeps its height when it is blank, so the card keeps its height; every notice is text, never color alone | Identical |
| A newer rev replaces the card's content | Instant: the body is drawn again for the new rev, which also clears a failed drawing. While each rev stays a supported card, the header, the footer and the Expand button stay mounted; a change to or from `upgrade_required` replaces the whole card | Identical |
| `Progress` value changes | Instant: the indicator takes its new width with the new rev, and the percentage is always shown as text | Identical |
| `Progress` without a value (indeterminate) | The indicator keeps a fixed third of the track and pulses (`animate-pulse`); text says that the work is in progress | `motion-reduce:animate-none`: the indicator stays still, and the text stays |
| Tab selection in a `tabs` card | `Tabs` sliding `segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`); the blocks swap at once inside the fixed-height body | `motion-reduce:transition-none` on the label color; selection stays explicit via `accessibilityState={{ selected }}` and the semibold label |
| Expand and link hover, press and focus | `Button` `MOTION_CLASSES.buttonPress`; `LinkText` hover opacity; both show `FOCUS_RING_CLASS` | Button transitions and press scale are off; the link's hover change is instant |
| Expand panel opening or closing | `Sheet` from the right, with Escape and backdrop dismissal | The native `Sheet` settles at once |
| `choice` and `form` values change | `Checkbox` and `Switch` with their own `MOTION_CLASSES`; the `Select` popup uses `popupTransition`. A check mark, the thumb position or the chosen title shows the value, never color alone | Each control follows its own reduced-motion rule; the value changes at once |
| Submit becomes available or unavailable | Instant `disabled` style on `Button`, in a row that keeps its height in every state | Identical |
| A submission runs, fails or is accepted | Instant: the controls are disabled while it runs and after it is accepted. The values stay visible while it runs and after it fails; once it is accepted the store clears the draft, so the locked card shows its spec defaults (the item carries no submitted values). Submit shows its `loading` icon while it runs. The notice line shows "Submitting…", "✕" and the error, or "✓ Submitted", and is announced politely. The card keeps its height | Identical |
| Confirmation opens or closes | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`. Cancel, the close button, Escape and the backdrop submit nothing. A newer rev closes it | `dialogAnimation()` resolves to `"none"`: the dialog appears and leaves at once |
| Drag / swipe / throw | None in these cards | N/A |

---

## 13. Motion Inventory — App Updates (Settings › Updates, #2677)

Covers `src/features/settings/UpdateSettings.tsx` and its backing `store.ts` updater state (`updateView()`). Every updater call runs only on an explicit button press (never on mount, a Host hint, or quit):

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Status, update-available, failure, and manual download swaps (`update-none`, `update-available`, `update-error`, `update-repair`, `update-recovered`, `update-recovery-failed`, `update-manual-link` / `update-manual-text`) | Instant conditional `<If>` mounts inside `Card` (`testID="update-card"`) with zero enter/exit animation; `update-error` uses `role="alert"`; `ManualDownload` mounts `LinkText` (`hover:opacity-80`, `cursor-pointer`) only when `parseAllowedExternalUrl` accepts `releasePageUrl`, else plain text | Identical instant swap; status, repair, and recovery guidance remain explicit in text |
| Action button presses & busy states (`update-restart-host`, `update-download`, `update-install`, `update-discard`, `update-check`) | `Button` (`size="sm"`, `MOTION_CLASSES.buttonPress`) in a `flex-row flex-wrap items-center gap-2` row; `loading` matches active `"restart"`, `"stage"`, `"install"`, `"discard"`, or `"check"` step (inline `spinner` `Icon` + `busy={true}`) while `disabled` blocks concurrent presses (plus `isQuitting()` or `isRecoveryBusy()` on `update-restart-host` and `update-install`) without layout shift | `motion-reduce:transition-none motion-reduce:active:scale-100`; spinner motion stops while busy and disabled states stay explicit |
| Install confirmation (`update-install-dialog`) | `Dialog` (`role="alertdialog"`, `animation={dialogAnimation()}`, `closeOnEscape`, `closeOnBackdropPress`); `update-install-cancel`, close, Escape, and backdrop dismiss without installing; `update-install-confirm` (disabled on `isQuitting()` or `isRecoveryBusy()`) closes the dialog and triggers `installUpdate()` | `dialogAnimation()` resolves to `"none"`: the alert dialog opens and closes at once |
| Drag / swipe / throw | None in Settings › Updates | N/A |

---

## 14. Motion Inventory — Bot Memory & Dreaming Switch (`BotMemoryPanel.tsx` / `ProfileEditor.tsx`, #2679)

Covers the Memory tab and per-Bot dreaming preference across `src/features/conversation/ProfileEditor.tsx` and `src/features/conversation/BotMemoryPanel.tsx`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Profile editor tab switch to Memory (`conv-profile-tabs` -> `conv-profile-tab-memory`) | `Tabs` native sliding `bg-segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`); `<BotMemoryPanel>` mounts via instant `<If when={tab() === "memory"}>` while `conv-profile-save` and `conv-profile-close` stay visible in the footer (`conv-profile-archive` mounts only on `activeTab() === "profile"`) | `motion-reduce:transition-none` on tab label color; active tab stays explicit via `selected` (`accessibilityState={{ selected }}`) and semibold text; panel swaps at once |
| Memory read states (`conv-memory`: loading, `conv-memory-error`, ready rows) | Instant conditional `<If>` swaps: `Spinner` (`accessibilityState={{ busy: true }}`) while loading, `role="alert"` `conv-memory-error` with `conv-memory-retry` (`Button` `variant="outline" size="sm"`) on failure, or `conv-memory-resident` (plus `role="alert"` `conv-memory-over-limit`), `conv-memory-notes`, `conv-memory-last-dream`, and `conv-memory-next-dream` | Spinner stops under `motion-reduce:`; loading, error, and over-limit text appear at once |
| Per-Bot dreaming toggle (`conv-memory-dreaming`) and save (`conv-profile-save`) | `Switch` (`testID="conv-memory-dreaming"`, `checked={props.dreaming}`, `disabled={command.busy()}`) animates track color (`MOTION_CLASSES.interactiveColor`) and white thumb (`MOTION_CLASSES.switchThumb`: `duration-200 ease-in-out`) as `toggleDreaming` updates `dreamingDraft`; `conv-profile-save` shows `Button` `loading={command.busy() && !confirmArchive()}` | `motion-reduce:transition-none` jumps thumb and track color immediately; `conv-profile-save` spinner stops while busy and disabled states stay explicit |
| Drag / swipe / throw | None in `BotMemoryPanel` or `ProfileEditor` | N/A |

---

## 15. Motion Inventory — Onboarding, Toolsets, Skills, Price Convention & Finance Views

Covers post-Slice-5 screens and panels across `src/features/onboarding/OnboardingScreen.tsx`, `src/features/settings/McpPanel.tsx`, `src/features/conversation/BotToolsPanel.tsx`, `src/features/settings/SkillsSettings.tsx`, `src/features/settings/SkillsPanel.tsx`, `src/features/conversation/BotSkillsPicker.tsx`, `src/features/settings/PriceConventionSetting.tsx`, and `src/features/conversation/finance/{FinanceBody.tsx,charts.tsx,cards.tsx}`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Onboarding CLI discovery & Check again (`OnboardingScreen.tsx`: `onboarding-loading`, `onboarding-check-again`, `onboarding-device-error`, `onboarding-cli-list`) | `Spinner` (`onboarding-loading`) mounts while `device() === undefined` and `deviceFailure() === null`; `onboarding-check-again` (`Button` `variant="outline" size="sm"`, `MOTION_CLASSES.buttonPress`) shows `loading={checkingAuth()}` and disables during `device.loading()` or `saveCommand.busy()`; error (`role="alert"`) or `onboarding-cli-list` mounts via instant `<If>` without stagger | `motion-reduce:transition-none motion-reduce:active:scale-100`; spinner stops while busy, disabled, and alert states stay explicit |
| Onboarding CLI selection & status details (`onboarding-cli-<id>`, `onboarding-no-selectable`) | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) highlighting `selected` (`bg-sidebar-accent`) with trailing `Badge` (`onboarding-cli-<id>-status` variant, symbol, label); `onboarding-cli-<id>-signin` (with `Surface` command box), `onboarding-cli-<id>-detail`, and `onboarding-no-selectable` swap via instant `<If>` | `motion-reduce:transition-none`; selection remains explicit via `accessibilityState={{ selected }}` and trailing `Badge` |
| Onboarding Continue & Pi setup (`onboarding-continue`, `onboarding-pi-key`, `onboarding-save-error`) | `Button` (`MOTION_CLASSES.buttonPress`); `onboarding-continue` shows `loading={saveCommand.busy()}` and disables when `!hostReady()`, `device.loading()`, `saveCommand.busy()`, or `selectedEntry() === undefined`; failure renders in-flow `role="alert"`; completion switches section at once via `setActiveSection` (`"conversation"` or `"keys"`) | Button transitions and press scale are off; spinner stops while busy and error text stay explicit |
| Settings › MCP page, editor, and list (`McpPanel.tsx`, `store.ts`) | Opening from `ProfileEditor` (`openMcpSettings`) routes to Settings › MCP, which mounts at the top of its own scroll (§16), so nothing scrolls into view; `mcp-reload`, `mcp-add`, `mcp-save`, and `mcp-pick-executable-<key>` use `Button` (`MOTION_CLASSES.buttonPress`, `loading` on `mcp-save` and `mcp-pick-executable-<key>`); `Spinner` shows during `registry.loading()`; draft editor (`Input`/`Textarea` `MOTION_CLASSES.interactiveColor`, `Select` `exposure` `MOTION_CLASSES.popupTransition` + `popupStarting`/`popupEnding`, `Switch` `mcp-bot-admitted` `MOTION_CLASSES.switchThumb`), `ToolsetRow` `Badge` pills, and `mcp-error` (`role="alert"`) swap via instant `<If>`/`<Each>` | The page swap is instant; `motion-reduce:transition-none` disables button, field, popup, and switch transitions; spinner stops while badges and disabled states stay explicit |
| Settings › Skills list, add draft, and remove dialog (`SkillsSettings.tsx`, `SkillsPanel.tsx`) | `skills-reload`, `skills-add`, `skills-add-confirm`, and `skills-remove-confirm` (`Button` `MOTION_CLASSES.buttonPress`) show `loading` during `running` (`"reload"`, `"add"`, or `"remove"`); `Spinner` shows while `library === undefined` and `failure === null`; `skills-add-draft` (`Input` `skills-add-id`), `SkillRow` (`STATUS_BADGE` `verified` ✓ / `missing` ! / `invalid` ✕ `Badge`), `skills-agents` (`Badge`), and `skills-error` (`role="alert"`) mount via instant `<If>`/`<Each>`; `Dialog` (`testID="skills-remove-dialog"`, `role="alertdialog"`, `animation={dialogAnimation()}`) guards dismissal on `props.running !== "remove"` | `dialogAnimation()` resolves to `"none"`; button and input transitions and spinner stop under `motion-reduce:` while status symbols and alerts stay explicit |
| Bot Tools & Skills pickers in Profile Editor (`BotToolsPanel.tsx`, `BotSkillsPicker.tsx`) | `conv-tools-settings`, `conv-tools-refresh`, and `conv-skills-refresh` (`Button` `MOTION_CLASSES.buttonPress`); loading `Spinner`; `role="alert"` errors (`conv-tools-collision`, `conv-skill-<id>-broken`) and empty notes swap via instant `<If>`. `Checkbox` (`conv-toolset-<id>`, `conv-skill-<id>`) uses `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out` indicator) and disables when unsupported, not admitted, busy, loading, or locked | `motion-reduce:transition-none` makes checkbox and button updates instant; check marks, disabled styling, and alert messages stay explicit |
| Settings › Price Convention (`PriceConventionSetting.tsx`) | `Select` (`testID="settings-price-convention"`) uses `MOTION_CLASSES.interactiveColor` on trigger/items and `MOTION_CLASSES.popupTransition` + `popupStarting` / `popupEnding` (`duration-150` fade/scale) on the popup; disables while `saving()` or while `priceConventionPreference() === undefined && !props.loadFailed`; load/save errors mount in-flow `role="alert"` text | `motion-reduce:transition-none` opens/closes the popup at once; preference updates in place with no added motion |
| Finance widget cards, charts & sparklines (`finance/FinanceBody.tsx`, `charts.tsx`, `cards.tsx`) | All 11 components draw statically inside `WidgetShell`'s `<Scroll>` body using fixed heights (`FINANCE_BODY_HEIGHTS`: `h-36`..`h-72`) keyed by `${item.id}:${item.rev}`, redrawing in place without height shift or enter animation; `<Plot>` charts (`charts.tsx`) pass `interactive={false}`; `Sparkline` (`cards.tsx`) draws static lines on `<Canvas>` (`token("chart-1")`); `EventTimelineCard` `finance-more` (`Button` `variant="ghost" size="sm"`) opens `WidgetPanel` (`Sheet`) on `"data"`, `LinkRow` uses `LinkText` (`hover:opacity-80`), and `DeltaText` / `PriceTrendChart` `Rule`s pair `priceClass(...)` with explicit signs/symbols | Identical static plot/canvas rendering; `finance-more`, `LinkText`, and `WidgetPanel` `Sheet` follow their `src/ui/` reduced-motion behavior |
| Drag / swipe / throw | None in these screens or panels (wide tables/bodies use standard `Scroll` containers only) | N/A |

---

## 16. Shell IA & Motion Inventory — Bot list, conversation, inspector, settings mode (#2696)

Written before the P1 shell (`App.tsx`, `src/features/shell/`, `src/store.ts`, `src/desktop.ts`). One window, one
`store.ts` route:

- **Route** (`store.ts` `route()`): `{ mode: "bots" }` (the default) or `{ mode: "settings", page }` with `page` one of
  `general` · `device` · `agents` · `agents/pi` · `skills` · `mcp` · `updates` · `recovery`; development builds add
  `{ mode: "gallery" }`, reached only from the Debug menu. The selected Bot (`selectedBotId()`), the inspector tab
  (`inspector()`: `activity` · `profile` · `memory`, or `null` when closed) and the Bot search text are separate store
  signals, so settings and back keep them.
- **Bots mode**: left `BotList` sidebar (`w-60`): New Bot (role menu, `mod+n`), Search field (`mod+f`; filters by Bot
  name, role and agent), the Bot rows (name; second line the Host's preview of the latest row — `You: …`, the reply, Context
  cleared, Turn ended — with its time, or the Agent/model label while there is none, #2698 D1; D2 interim, no badge), and a footer with the live status pill (`HostStateBadge`) and the Settings gear (`mod+,`). On Windows and
  Linux, which show no global menu bar, a `…` button at the top of the sidebar opens the same application menu items
  (`appMenuSections`). Centre: the conversation header (Bot name, Agent pill, More menu, inspector toggle) over the
  existing editor / transcript / composer. Right: the inspector (`w-70`), closed by default, toggled with `mod+alt+i`;
  `mod+alt+1..3` open its Activity / Profile / Memory tab. It closes by itself when the window becomes narrower than
  `1100` pt and can still be opened at any width.
- **Settings mode**: the sidebar becomes the settings navigation (Back to Bots, then General · Device · Agents ·
  Skills · MCP · Updates · Recovery, and the status pill); each page follows its Settings board (§17). Agents links to
  `agents/pi` (the Pi API keys screen).
- **Menus** (`desktop.ts`, Shortcuts board, D15; `mod` is Command on macOS and Ctrl elsewhere, `alt` is Option):
  app menu Settings… `mod+,`, Check for Updates…, Restart Host `mod+shift+r`, Quit; File New Bot… `mod+n`, Find Bot
  `mod+f`, Close Window; Bot Edit Bot… `mod+e`, Clear Context `mod+shift+k`, Stop Turn `escape`, Archive Bot…
  (always confirms, no shortcut); View Show/Hide Inspector `mod+alt+i`, the three tab items `mod+alt+1..3`, and the
  first nine Bots in the sidebar's filtered order `mod+1..9`; Debug (development builds only). The tray shows the
  status, Open, Settings… and Quit. Stop Turn is disabled while any overlay (`Dialog`, `Sheet`, `Menu`, `Popover`)
  is open, so Escape first closes the topmost overlay and stops the turn only when none is open.
- **Full-window states**: first-run onboarding (and its pending spinner) takes the whole window; the menus' New Bot…
  and Find Bot leave it for the Bot list, Settings… for Settings. The recovery banner
  (`RecoveryPanel`) sits above the conversation or settings page while the Host is stopped or failed, and inside
  Settings › Recovery when that page shows.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Bot row hover, press and selection | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the conversation swaps in only once its own `k8.view` read lands | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bot search filtering | Rows mount and unmount at once (`List` keyed by Bot id); a "no match" line appears in flow | Identical |
| New Bot role menu, More menu | `Menu` popup chrome (`MOTION_CLASSES.popupTransition`, `duration-150` fade/scale); Escape and a press outside close it and focus returns to its trigger | `motion-reduce:transition-none`: opens and closes at once |
| Inspector open / close (button, `mod+alt+i`, auto-collapse under `1100` pt) | Instant conditional mount of the `w-70` column; the conversation column takes the width back in the same layout pass; no slide | Identical |
| Inspector tab switch | `Tabs` sliding `bg-segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor`; the tab body swaps at once | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bots ↔ Settings mode, settings page selection | Instant swap of sidebar and page (zero hidden trees); the settings nav row uses `ListItem` `interactiveColor`; the page scroll starts at the top | Identical |
| Archive Bot… confirmation (More menu or Bot menu) | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`; focus starts on Keep and returns to the More button | `dialogAnimation()` resolves to `"none"` |
| Clear Context from the header, More menu or `mod+shift+k` | `Button loading` on the header button while `k8.clear` runs; a failure shows `role="alert"` text under the header | Spinner stops under `motion-reduce:`; error text appears at once |
| Status pill (sidebar footer) | `HostStateBadge` swap: token tone plus symbol and label | Instant; symbol and label always shown |
| Drag / swipe / throw | None in the shell (pane widths are fixed tokens) | N/A |

---

## 17. Settings Pages & Motion Inventory (#2700)

Written before the P5 settings pages (`src/features/settings/*`, `src/features/keys/KeysScreen.tsx`,
`src/features/shell/LoginItemControl.tsx`). It replaces the Settings rows of §10, §13 and §15 for layout; their
command rules (reads on entry and on an explicit press only, Save waits for a read and the other way round, every
updater call on a press) stay. Every page composes the same pieces from `SettingsLayout.tsx`: a page intro line with
the page's actions (the window header above it shows the title), sections titled in `text-xs` secondary text over one
inset grouped `Surface` of `min-h-11` rows divided by `border-border` hairlines, help text under the section, and a
`Technical details` `Disclosure` that holds every fact a person does not act on (ids, paths, revisions, hashes, version
checks, clock skew). Copy never says Host, daemon, OAR, BYOK, precheck, verdict or sha256 outside Technical details;
the app's name comes from `brand.productName` (`%{product}`).

- **Status glyphs** (StatusGlyphs board, `runtimeStatus.ts`): ✓ signed in, ▲ signed out, ? not checked, ◐ check timed
  out, ! untested version, ⊘ version blocked, ■ not installed, ✕ can't run, ▲ rejected during a turn. Only the statuses
  that wait on the user take a tint (`warning`: signed out, untested version; `danger`: version blocked, can't run,
  rejected); the others use the `quiet` `Badge` (no fill, secondary text). Grok's "Sign-in held" is not shown until the
  Host projects it (#2694 D5).
- **General**: Appearance (Language `Select`, Theme `Tabs`) · Startup (open at login `Switch`) · Dreaming (switch,
  preferred models in order, Save; Refresh in the section header) · Market colors (`Select`, always shown, #2694 D14).
- **Device**: two columns that wrap to one under the minimum width: Needs attention (first, only when an agent's status
  waits on the user or a health check fails; each item links to Settings › Agents with that agent selected) · This
  device (status, tasks running, Technical details) · Agents on this device (glyph + label, Manage link) · Health checks
  ("N of M checks passed", then each check that did not pass) · Diagnostics (export). Check again re-reads the device.
- **Agents**: master/detail. "Uses your sign-in" lists the CLIs, "Uses your API key" holds Pi, which opens Pi API keys.
  The detail pane shows the selected agent's status, a notice for a status that waits on the user, Version and Sign-in
  rows, Technical details, and the sign-in action: a known login command (Claude Code, Codex) shows as selectable text
  with "run it in Terminal, then Check again" (no Copy button: ADR-052 D2 grants no clipboard capability); other CLIs
  get Check again only. Check again in the intro and in the pane run the same `checkAuth` read.
- **Pi API keys**: breadcrumb Agents › Pi › API keys with Reload and Add key; the providers list on the left, the
  provider form on the right; the secret rules of ADR-052 D2 option A are unchanged.
- **Skills**: Library (each skill with its kind, who uses it, status, Remove; hashes and check codes in Technical details)
  above "Which agents can use them". Statuses: Found / Verified quiet `✓`; Folder missing danger `▲`; Can't be used
  danger `✕` (a broken skill blocks the Bots that use it, so it is coloured). There is no Locate action: the library has
  no call to repoint a folder, so a missing folder is removed and added again.
- **MCP**: master/detail. Toolsets list with status, then the selected toolset's exposure, preapproved tools,
  availability to Bots, users, Edit and Remove; servers, commands and revisions in Technical details. Add and Edit
  replace the detail pane with the editor. Statuses: Ready quiet `●`; Not checked yet quiet `?`; Starting quiet `◐`;
  Needs sign-in warning `▲`; Partly working warning `!`; Stopped working danger `✕`; Can't run here danger `⊘`. The
  board's per-tool list is not shown: the registry reports no observed tools (`observedTools: null`).
- **Updates**: one section, This version (version, update status and its actions, Check for updates), with the
  snapshot note under it.
- **Recovery**: Go back to before the last update (the snapshot's version; D6 interim: no date) and Start fresh, each
  enabled only while the app cannot start; no update content (#2694 D7).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Page entry and page switch | Instant mount at the top of the page scroll (§16); sections and rows have no enter animation | Identical |
| Reads and Check again / Refresh / Reload | `Button loading` on the pressed action; content swaps in at once when the read lands; failures are `role="alert"` text in flow | Spinner stops under `motion-reduce:`; content and errors appear at once |
| Master/detail selection (Agents, MCP, Pi API keys) | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the detail pane swaps at once; the selection lives in `store.ts` | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Technical details open / close | `Disclosure` (`Collapsible reveal={!reduceMotion()}`); the open set lives in `store.ts` by key, so a page switch keeps it | `reveal={false}`: opens and closes at once |
| Status changes (agents, health checks, skills, toolsets) | `Badge` swap: glyph + label, tint only for `warning` / `danger` | Instant swap; symbol and label always shown |
| Switches, segmented theme control, selects, checkboxes | Their `src/ui` motion (`switchThumb`, `Tabs` sliding thumb, `popupTransition`, checkbox wash) | Each control's own reduced-motion rule |
| Confirmations (Remove skill, Restart and update, Restore, Start fresh) | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`; focus starts on the safe button and returns to the opener | `dialogAnimation()` resolves to `"none"` |
| Drag / swipe / throw | None on these pages (the dreaming model order is set by choosing, not dragging) | N/A |
