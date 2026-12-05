# BYOK Bots Desktop UI — Design Standards (`nsh-app`)

This document defines the design system for the NSH Mixed desktop frontend of `examples/desktop-bot-app` (`macOS`, `Windows`, `Linux`). It follows the NSH Design and Coding Guides (`nsh-design-guides`, `nsh`). Every feature screen and `src/ui/` primitive reads from these tokens and rules.

---

## 1. Target Platforms & Interaction Posture

- **Supported targets**: Desktop only — **macOS** (AppKit), **Windows**, **Linux** (GTK4). Mobile and TUI targets are out of scope for this app.
- **Window constraints**: Minimum comfortable content baseline `840 × 560` pt. The shell (§16) is a sidebar (`240` pt at first, dragged between `200` and `400`), the conversation (absorbs surplus, at least `360`), and an inspector (`360` pt at first, dragged between `320` and `640`; its Widen button sets `640` and back) that collapses when the window narrows below `1100` pt. The columns are NSH `ResizablePanelGroup` panels (`App.tsx`); a drag of a column's inner edge resizes it, and the widths are kept on the device (`src/features/shell/paneWidths.ts`, `Storage` key `pane-widths`).
- **Input & focus**: Pointer and keyboard first.
  - Every clickable control shows an intentional hover wash and pressed response without layout shift.
  - Every focusable control exposes a clear `focus-visible:` ring using `ring-ring` / `ring-offset-background`.
  - Default cursor on buttons (never `cursor-pointer` on application action buttons); `cursor-pointer` is reserved strictly for URL links.
  - Dialogs, alert dialogs, sheets, menus, and popovers dismiss on `Escape` and manage focus cleanly.
- **Desktop density scale**:
  - `sm` (compact toolbars / inline badges): `24` pt height (`h-6`), compact horizontal padding (`px-2.5`), `12` pt text (`text-xs`), `16` pt icons; an `sm` icon button is `28` pt square.
  - `md` (default desktop controls): `32` pt height (`h-8`), `px-3`, `14` pt body text (`text-sm`), `20` pt icons.
  - `lg` (prominent actions / primary composers): `36` pt height (`h-9`), `px-4`, `14`–`16` pt text, `24` pt icons. The icons are Lucide's (ISC) stroke SVGs, vendored in `assets/icons` because NSH ships only files inside the app and kept byte-equal to the pinned `lucide-static` devDependency (`bun run icons:sync`, checked by `scripts/sync-icons.test.mjs`). `Icon` draws one as a template `Image` tinted by the caller's `text-*` classes (turned into `tint-*`), so an icon always takes the color of the label beside it (owner 2026-12-05: text glyphs such as ⚙ were too small and blurry to read). Status marks inside text (`Badge`, runtime and task status) stay text glyphs: they are part of the label.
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
  | `composer` | `radius-composer` `20` pt | `windows-radius-composer` `12` pt | message input frame (`Textarea variant="composer"`, its Send / Stop inside), message bubbles (`Bubble`) |

  The `windows-*` tokens are the Windows platform-default layer, held in the semantic file only until NSH themes take per-platform values (ADR-054 interim); `src/ui/tokens.ts` is the single place that picks a set by `platform.os`. Circular switches, badges, avatars, and progress bars use `rounded-full`; the checkbox box and skeleton bars keep `rounded-sm`.
- **Windows (Fluent) set beyond radii** (§20): the accent (`windows-primary`, `accentClass(role)`), the focus visual
  (`focusRingClass()`), the toggle switch (`switchLook()`), settings rows (`settingsLook()`) and notices
  (`noticeLook()`) are picked in `src/ui/tokens.ts` too; the defaults below are the macOS / Linux set.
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
| `windows-primary` / `windows-primary-foreground` | Fluent `AccentFillColorDefault` / `TextOnAccentFillColorPrimary` | Windows accent role (`accentClass`, §20; ADR-054 interim, read only by `src/ui/tokens.ts`) | `#005fb8` / `#ffffff` | `#60cdff` / `#000000` |
| `windows-bubble-user` / `windows-bubble-user-foreground` | = `windows-primary` / `windows-primary-foreground` | User bubbles on Windows (`accentClass("bubble")`) | `var(--windows-primary)` / `var(--windows-primary-foreground)` | same |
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
| `ai-narrative` | `systemIndigo` 8% (dark 16%) over `card` | Background of model-written report text (`AiNarrative`: `narrative`, `callout`; ADR-056 D9). Its difference from `card` is carried by the rule, so it has no contrast gate | `#f2f1fc` | `#34344b` |
| `ai-narrative-foreground` | `label` | Narrative body, callout title and the "AI interpretation" label text on `ai-narrative` | `#000000` | `#ffffff` |
| `ai-narrative-rule` | `systemIndigo` | The left rule of `AiNarrative` and its label symbol (non-text) | `#5856d6` | `#7d7aff` |
| `chart-1` .. `chart-5` | `systemBlue` / `systemGreen` / `systemOrange` / `systemRed` / `secondaryLabel` | Data series tokens (iOS semantic) | `#007aff` / `#34c759` / `#ff9500` / `#ff3b30` / `rgba(60, 60, 67, 0.6)` | `#0a84ff` / `#30d158` / `#ff9f0a` / `#ff453a` / `rgba(235, 235, 245, 0.6)` |
| `sidebar*` | `secondarySystemGroupedBackground` (dark: `systemGroupedBackground`) / `label` / `systemBlue` / `systemFill` / `separator` | Persistent sidebar chrome & active item | `#ffffff` / `#000000` / `#007aff` / `rgba(120, 120, 128, 0.2)` / `rgba(60, 60, 67, 0.29)` | `#1c1c1e` / `#ffffff` / `#0a84ff` / `rgba(120, 120, 128, 0.36)` / `rgba(84, 84, 88, 0.6)` |
| `badge-primary` / `-success` / `-warning` / `-danger` | `systemBlue` / `systemGreen` / `systemOrange` / `systemRed` tint | Generic status pills paired with `foreground` (`label`) text | `color-mix(in srgb, var(--primary\|success\|warning\|destructive) 16%, transparent)` | `color-mix(in srgb, var(--primary\|success\|warning\|destructive) 24%, transparent)` |
| `host-starting` / `-foreground` | `systemBlue` tint / `label` | Host `starting` state (`◐ Starting`) | `var(--badge-primary)` / `#000000` | `var(--badge-primary)` / `#ffffff` |
| `host-running` / `-foreground` | `systemGreen` tint / `label` | Host `running` state (`● Running`) | `var(--badge-success)` / `#000000` | `var(--badge-success)` / `#ffffff` |
| `host-restarting` / `-foreground` | `systemOrange` tint / `label` | Host `restarting` state (`↻ Restarting`) | `var(--badge-warning)` / `#000000` | `var(--badge-warning)` / `#ffffff` |
| `host-stopped` / `-foreground` | `systemFill` / `label` | Host `stopped` state (`■ Stopped`) | `rgba(120, 120, 128, 0.2)` / `#000000` | `rgba(120, 120, 128, 0.36)` / `#ffffff` |
| `host-failed` / `-foreground` | `systemRed` tint / `label` | Host `failed` state (`▲ Failed`) | `var(--badge-danger)` / `#000000` | `var(--badge-danger)` / `#ffffff` |

There is no `attention` token: an item that waits on the user uses `warning` (same value and meaning); a separate token is added only when a downstream needs the two apart (#2694 D10). The #2694 D13 answer to an AI surface is the `ai-narrative*` set above (ADR-056 D9): its three names are a contract shared with downstream builds, which override only the values and meet the same gates; `src/ui/AiNarrative.tsx` is the only component that names them.

**Contrast gate**: `src/ui/theme.test.tsx` resolves the tokens in both appearances and fails when a body-text pair drops below WCAG `4.5:1` (`foreground` on `background`, `card-foreground` on `card`, `popover-foreground` on `popover`, `sidebar-foreground` on `sidebar`, the `-foreground` of the `secondary` / `accent` / `muted` fills on a card or popover, and `muted-foreground` on `background` / `card` / `popover`) or a status pill (`Badge` and `host-*` label on its tint over a card) drops below `3:1`. The AI narrative set (ADR-056 D9) is gated too: `ai-narrative-foreground` and `muted-foreground` (cited block titles) on `ai-narrative` at `4.5:1`, and `ai-narrative-rule` as a non-text mark on `ai-narrative` and on `card` at `3:1`. The accepted trade-offs below are held at a `3:1` floor so an override cannot push them further down. The Windows set has no trade-off: `windows-primary-foreground` on `windows-primary`, `windows-bubble-user-foreground` on `windows-bubble-user`, and `windows-primary` as link text on `background` / `card` are held at `4.5:1`, as is `foreground` on each `Notice` InfoBar tint (`badge-success` / `badge-warning` / `badge-danger` / `muted` over `background`).

**Accepted contrast trade-off (#2540)**: Using the iOS system values as-is leaves white labels on `systemBlue` filled buttons below WCAG 4.5:1 (`4.0:1` light `#007aff`, `3.65:1` dark `#0a84ff`) and on `systemRed` danger buttons (`3.55:1` light, `3.41:1` dark), `bubble-user-foreground` on `bubble-user` likewise (it defaults to `primary`), and `systemOrange` / `systemGreen` status text is lighter on light backgrounds. This is accepted to match iOS: status never relies on color alone (glyph + label), and status pills (`Badge` and `host-*`) use `label` text (`#000000` / `#ffffff`) on a system-color tint. If a target later requires WCAG AA, adopt Apple's iOS Increase Contrast variants rather than custom hexes.

**Secondary text meets AA (#2694)**: `muted-foreground` carries most secondary content at `text-xs` (descriptions, previews, timestamps, notes), so it is held to body-text `4.5:1`. Light mode raises `secondaryLabel`'s opacity from `0.6` to `0.74` (`4.73:1` on `background`, `5.04:1` on `card`); dark mode keeps `0.6` (`4.59:1` at worst, on `popover`). Filled `primary` / `destructive` labels and `bubble-user` stay the iOS trade-off above: their labels are short, the shape carries the meaning, and Apple's Increase Contrast blue is lighter in dark mode, which would lower white-label contrast to about `2.8:1`.

---

## 4. Platform Typography & CJK Invariant (ADR-052 D4)

- **Default UI font**: Platform native sans (`font-sans` omitted/default).
- **Caption size**: text below body size (descriptions, hints, errors, section labels, chart ticks) takes `captionTextClass()` from `src/ui/tokens.ts`: `text-xs` (12 pt) on macOS, `text-[13px]` on Windows, where 12 px reads too small beside 14 px body text at 100 % scale. Fixed-size chrome keeps `text-xs` on both: `Badge`, small `Button` and `Input`, `Tabs`, `Icon` and `Avatar` initials, and notice glyphs.
- **Monospace**: Used only for identifiers, bridge method names, shortcuts, and `tabular-nums` aligned numbers (`font-mono`).
- **Windows CJK `<Input>` / `<Textarea>` invariant**:
  - `nsh.json` defines `"tailwind": { "fontFamily": { "cjk": "Microsoft YaHei UI" } }`.
  - `Input`, `Textarea` and `MarkdownView` apply `platformTextFont()` from `src/ui/tokens.ts` (`font-cjk` whenever `platform.os === "windows"`) so Chinese characters never fall back to Windows `"Segoe UI"` tofu (`□□□□`). Feature screens never import raw `"nsh/base"` `Input` and never specify font families individually.
  - `src/ui/theme.test.tsx` holds the invariant at the ui layer: on `platform: "windows"` the CJK runs of `MarkdownView` resolve to the `"Microsoft YaHei UI"` family and CJK typed into `Input` / `Textarea` round-trips; on macOS no family is forced. Headless tests cannot render at 150 % DPI or show glyphs, so tofu itself is checked only on a real Windows machine (`nsh test --target windows` screenshots, ADR-052 D4).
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
| Recovery actions (`RecoveryPanel` on the Host state screen, §18), `Dialog` confirmations, and diagnostics export | `Dialog` (`role="alertdialog"`, `animation={dialogAnimation()}`) handles Escape dismissal and returns focus to the action that opened it; shared `recoveryBusy` (and, for the diagnostics export, quitting) disables actions without layout shift; diagnostics output (stopped Host only: a failed Host has exited, so the screen offers Try again) announces via `accessibilityLiveRegion="polite"` | `dialogAnimation()` resolves to `"none"`; status & refusal text appears immediately |
| Restart Host from the Host state screen's Try again, application menu, or its `mod+shift+r` shortcut | No animation: every entry calls the guarded store `restartHost()`; the menu item and its shortcut disable on the shared quitting / recovery-busy / starting predicate; Try again shows `Button loading` while the restart runs | Spinner stops under `motion-reduce:`; busy and disabled states stay explicit |
| Tray menu, close-to-tray hide, and `reopen` / `secondInstance` show | Window hides in place (`closeOnPress: false` -> `win.hide()`) and restores via unified store `showMainWindow()`, preserving mounted UI state & in-flight locks | Identical instant hide/show window transitions |
| Login item toggle (`settings.loginItem` / `settings.setLoginItem`) | `Switch` thumb `MOTION_CLASSES.switchThumb` (`transition-transform duration-200 ease-in-out`) reflects OS-authoritative state after bridge resolution; Linux displays explicit unsupported notice | `motion-reduce:transition-none`; switch state jumps cleanly to resolved OS boolean |

---

## 9. Motion Inventory — Conversation Workspace (Slice 4)

Written before `src/features/conversation/` implementation. Every state change in the bot rail, profile editor, transcript, and composer accounts for tool, tokens, and `reduceMotion()`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Bot rail selection & hover wash | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the selected Bot's conversation swaps in only once its own `board.view` read lands (no stale transcript under the new header) | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bot state badge changes (`Idle`, `Working`, `Waiting for you`, `Profile updating`, `Runtime unavailable`, `Archived`) | `Badge` pill swap: semantic tone plus symbol and label, so state never relies on color alone | Instant swap; symbol and label always shown |
| New Bot / Edit profile | Opens the Bot sheet over the conversation, which stays mounted under it (§14) | See §14 |
| Streaming reply (`working` row draft) | `MarkdownView streaming` (`TextView` `options={{ streaming: true }}`): only changed blocks re-render, with a static `▍` caret after the last block; no fade or typewriter effect | Same: text appears as it arrives; the caret is static, never blinking |
| New rows and row updates in the transcript | `List` keyed by the Host's stable item keys (`e<seq>` / `t<turnId>` / `q<questionId>` / `w<widgetId>`; a widget's new rev replaces its card in place under the same key), `alignment="bottom"`, `initialScrollAtEnd`, and `maintainVisibleContentPosition` so streaming text and new messages keep the reading position; rows insert without enter animation | No animation either way; scroll position rules are unchanged |
| Folded history toggle (rows above the latest clear) | `Button` label swap (`Show N earlier messages` / `Hide N earlier messages`); the open state lives in the store per Bot, so switching Bots or sections keeps it; a Bot that leaves the Host's snapshot drops it | Instant show/hide of the folded rows |
| Answer | `Button loading` while the command runs; a failed command shows `role="alert"` text in flow without layout shift of the controls | Spinner stops under `motion-reduce:`; busy and disabled states stay explicit |
| Send ⇄ Stop, Clear context | See §19 (#2697): one round composer button; Clear context lives in the header More menu (§16) | See §19 |
| `board.view` failure | The last snapshot stays on screen; a `role="alert"` banner with Retry appears above it | Instant appearance |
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
| Runtime and health check status | See §21: `runtimeStatus.ts` glyph + label, `quiet` unless the status waits on the user | Instant swap; symbol and label always shown |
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

Written before `src/features/conversation/widgets/` implementation. It covers the read-only cards (S1) and the `choice`, `form` and `confirm_action` cards (S2); the polish of #2702 (owner decisions D11 and D12 on #2694) was written here before its code. Every state change accounts for tool, tokens, and reduced motion.

- **Card anatomy**: a `Card` (card radius from `radiusClass("card")`, 1 px `border-subtle` hairline): a two-line header (title, then code and as-of), a body of one fixed height per component, a notice line that keeps its height when it is blank, and a footer under a `border-subtle` hairline (`Separator tone="subtle"`). The footer shows only the data source label (blank for a widget without a snapshot) and Expand. Every card, `upgrade_required` included, has Expand.
- **Detail panel**: title and as-of line, the Chart / Data tabs (`Chart` only for a finance widget), the content, and a **Technical details** `Disclosure` with `w<n> · revision <r>` and `<component> · spec v<n> · <state>`. The panel is the only place these show. It opens in the inspector column when the window is at least `1100` pt wide (`store.ts` `widgetDetail()`, whose `itemKey` names a widget `w<n>` or a report `r<n>` (§22); the inspector shows it in its Preview tab (§23); it opens a closed inspector, and closing the panel returns the inspector to the tab it showed before, or closes it again), and in a right `Sheet` when the window is narrower. Closing either gives the focus back to the card's Expand button (`RestoreFocus`). An inspector command that replaces the panel in the inspector column (`mod+alt+1..3`, `mod+alt+i`, Hide Inspector) unmounts the control that had the focus, so while the focus is inside the panel (the pane's `onFocusIn` / `onFocusOut`) it moves the focus through the same close as Close (`store.ts` `endWidgetDetail()`): a tab switch (`mod+alt+1..3`) gives it to the newly selected tab in the inspector's tab list, as a tab list does (ARIA tabs pattern; the tab claims it once it mounts, `claimInspectorTabFocus`), and closing the inspector (`mod+alt+i`, Hide Inspector) gives it back to the card's Expand button. Pressed with the focus elsewhere (the message field, the Bot list), the command leaves the focus where it is.
- **`upgrade_required`**: the body says "This widget needs a newer version of {app}." with a "Check for updates…" button that opens Settings › Updates (`openSettings("updates")`); the notice line stays "Update the app to see this widget."; the component id and spec version are only in Technical details.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Card state changes (`ready`, `partial`, `empty`, `degraded`, `failed`, `upgrade_required`) | Instant swap inside a body of one fixed height per component and a notice line that keeps its height when it is blank, so the card keeps its height; every notice is text, never color alone | Identical |
| A newer rev replaces the card's content | Instant: the body is drawn again for the new rev, which also clears a failed drawing. While each rev stays a supported card, the header, the footer and the Expand button stay mounted; a change to or from `upgrade_required` replaces the whole card | Identical |
| `Progress` value changes | Instant: the indicator takes its new width with the new rev, and the percentage is always shown as text | Identical |
| `Progress` without a value (indeterminate) | The indicator keeps a fixed third of the track and pulses (`animate-pulse`); text says that the work is in progress | `motion-reduce:animate-none`: the indicator stays still, and the text stays |
| Tab selection in a `tabs` card | `Tabs` sliding `segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`); the blocks swap at once inside the fixed-height body | `motion-reduce:transition-none` on the label color; selection stays explicit via `accessibilityState={{ selected }}` and the semibold label |
| Expand and link hover, press and focus | `Button` `MOTION_CLASSES.buttonPress`; `LinkText` hover opacity; both show `FOCUS_RING_CLASS` | Button transitions and press scale are off; the link's hover change is instant |
| Detail panel opening or closing, window at least `1100` pt wide | Instant conditional mount in the inspector's Preview tab (§23), under its header and tabs; an inspector that was closed mounts with it and the conversation column takes the width back in the same layout pass; no slide. The panel's Close button closes it, and an inspector tab, Hide Inspector or `mod+alt+i` replaces it; the focus goes back to Expand after Close, and after Hide Inspector or `mod+alt+i` while it was inside the panel; after a tab switch while it was inside, it goes to the newly selected tab | Identical |
| Detail panel opening or closing, window narrower than `1100` pt | `Sheet` from the right, with Escape and backdrop dismissal | The native `Sheet` settles at once |
| The window crosses `1100` pt while the detail panel is open | Instant: the panel moves between the inspector column and the `Sheet`, keeping its tab | Identical; the `Sheet` settles at once |
| Detail panel Chart / Data tab switch | `Tabs` sliding `segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor`; the content swaps at once | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Technical details open or close | `Disclosure` (`Collapsible` with `reveal`), chevron icon swap | `reveal` is off under `reduceMotion()`: the lines appear and leave at once; `accessibilityState.expanded` tells the state |
| "Check for updates…" on an `upgrade_required` card | `Button` `MOTION_CLASSES.buttonPress`; the window swaps instantly to Settings › Updates (one route, zero hidden trees) | Button press scale is off; the swap is instant |
| `choice` and `form` values change | `Checkbox` and `Switch` with their own `MOTION_CLASSES`; the `Select` popup uses `popupTransition`. A check mark, the thumb position or the chosen title shows the value, never color alone | Each control follows its own reduced-motion rule; the value changes at once |
| Submit becomes available or unavailable | Instant `disabled` style on `Button`, in a row that keeps its height in every state | Identical |
| A submission runs, fails or is accepted | Instant: the controls are disabled while it runs and after it is accepted. The values stay visible while it runs and after it fails; once it is accepted the store clears the draft, so the locked card shows its spec defaults (the item carries no submitted values). Submit shows its `loading` icon while it runs. The notice line shows "Submitting…", "✕" and the error, or "✓ Submitted", and is announced politely. The card keeps its height | Identical |
| Confirmation opens or closes | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`. Cancel, the close button, Escape and the backdrop submit nothing. A newer rev closes it | `dialogAnimation()` resolves to `"none"`: the dialog appears and leaves at once |
| Drag / swipe / throw | None in these cards | N/A |

---

## 13. Motion Inventory — App Updates (Settings › Updates, #2677)

Covers `src/features/settings/UpdateSettings.tsx` and its backing `store.ts` updater state (`updateView()`). Every updater call runs only on an explicit button press (never on mount, a Host hint, or quit). A refused step's text (`update-error`: the failure, then the repair, recovered or recovery-failed line) has one presentation, `UpdateFailure.tsx` `UpdateFailureText`, which this page and the Host state screen (§18) both mount. A failure whose recovery left the app stopped clears, with its recovery code, once the app runs again (§18), so this page then shows no Restart app either:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Status, update-available, failure, and manual download swaps (`update-none`, `update-available`, `update-error`, `update-repair`, `update-recovered`, `update-recovery-failed`, `update-manual-link` / `update-manual-text`) | Instant conditional `<If>` mounts inside `Card` (`testID="update-card"`) with zero enter/exit animation; `update-error` uses `role="alert"`; `ReleasePageLink` (`ReleasePageLink.tsx`, shared with the Host state screen, §18) mounts `LinkText` (`hover:opacity-80`, `cursor-pointer`) only when `parseAllowedExternalUrl` accepts `brand.releasePageUrl`, else plain text | Identical instant swap; status, repair, and recovery guidance remain explicit in text |
| Action button presses & busy states (`update-restart-host`, `update-download`, `update-install`, `update-discard`, `update-check`) | `Button` (`size="sm"`, `MOTION_CLASSES.buttonPress`) in a `flex-row flex-wrap items-center gap-2` row; `loading` matches active `"restart"`, `"stage"`, `"install"`, `"discard"`, or `"check"` step (inline `spinner` `Icon` + `busy={true}`) while `disabled` blocks concurrent presses (plus `isQuitting()` or `isRecoveryBusy()` on `update-restart-host` and `update-install`) without layout shift | `motion-reduce:transition-none motion-reduce:active:scale-100`; spinner motion stops while busy and disabled states stay explicit |
| Install confirmation (`update-install-dialog`) | `Dialog` (`role="alertdialog"`, `animation={dialogAnimation()}`, `closeOnEscape`, `closeOnBackdropPress`); `update-install-cancel`, close, Escape, and backdrop dismiss without installing; `update-install-confirm` (disabled on `isQuitting()` or `isRecoveryBusy()`) closes the dialog and triggers `installUpdate()` | `dialogAnimation()` resolves to `"none"`: the alert dialog opens and closes at once |
| Drag / swipe / throw | None in Settings › Updates | N/A |

---

## 14. Motion Inventory — Bot Sheet (`ProfileEditor.tsx`, `BotMemoryPanel.tsx`, `BotToolsPanel.tsx`, `BotSkillsPicker.tsx`, #2699)

Written before the Bot sheet implementation. New Bot and Edit open one modal sheet through `store.ts` `openBotSheet({ mode: "new" } | { mode: "edit", botId })`: the sidebar's `+` (`conv-new-bot`), File › New Bot… `mod+n`, the header's More › Edit Bot… (`conv-edit-profile`), the inspector's Edit Bot… (`inspector-edit-bot`), Bot › Edit Bot… `mod+e`. A request while a sheet is open changes nothing. The sheet registers as an open overlay (`trackOverlay`, §16), so Escape closes it, or a popup over it, before Stop Turn sees the key. `src/ui/Sheet.tsx` `ModalSheet` is a fixed-size (`w-140 h-170`, capped by the window) centered panel at the card radius (`radiusClass("card")`) on `bg-background`, holding grouped `Surface`s (the skills-unsupported callout is `Surface tone="warning"`): title and close button, then the `Profile / Memory / Tools` segmented tabs, a body that alone scrolls, and a fixed footer. Every state change accounts for tool, tokens, and reduced motion:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Sheet opens and closes (`conv-profile`; Cancel `conv-profile-cancel`, close `conv-profile-close`, Escape) | `nsh/base` `Dialog` with `animation={dialogAnimation()}` (`"slide"`), `bg-foreground/30` backdrop; the backdrop does not dismiss it, so a stray click keeps the edits; Escape and close are refused while a save or archive runs (`dismissible={!command.busy()}`). Focus starts on the close button (so Escape reaches the sheet; Tab moves on to the tabs and Name); the conversation stays mounted under the sheet | `dialogAnimation()` resolves to `"none"`: the sheet appears and leaves at once |
| Tab switch (`conv-profile-tab-profile` / `-memory` / `-tools`) | Full-width `Tabs` (each `Tab grow`) with the native sliding `bg-segmented-thumb` indicator and `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`); the body swaps via instant `<If>`; Tools opens for every agent (its Connectors apply to all), and a Toolsets or Skills section the agent cannot take says so | `motion-reduce:transition-none` on label color; selection stays explicit via `accessibilityState={{ selected }}` and the semibold label |
| Body scrolling vs. footer (`conv-profile-body`, `conv-profile-footer`) | Only the `Scroll` body moves; the footer (New: `conv-profile-later` note, Cancel, Create Bot; Edit: `conv-profile-archive` "Archive Bot…" (`dangerGhost`), Cancel, Done) and a save error (`conv-profile-error`, `role="alert"`) stay in place on every tab | No animation either way |
| Start from (`conv-profile-start`) and Agent (`conv-profile-model`) pickers | `Select` popup with `MOTION_CLASSES.popupTransition` + `popupStarting` / `popupEnding` (`duration-150` fade/scale); the Agent list has two muted section headers (`groupClass`): "Uses your existing sign-in" then "Uses your API keys"; each item reads `label · glyph status` from `runtimeStatus.ts`; signed-out, blocked, can't-run and unchecked-by-the-last-read items are disabled (`disabled:opacity-40`), not-installed ones are left out. A preset fills Role and Persona at once | `motion-reduce:transition-none`: the popup opens and closes immediately; status stays explicit in text and glyph |
| Agent check (`conv-profile-check-again`) and notices (`conv-profile-model-status`, `conv-profile-model-signin`, `conv-profile-no-agent`) | `Button loading` while `settings.device` reads; status `Badge` (tone + glyph + label) and guidance swap in via instant `<If>` | Spinner stops under `motion-reduce:`; text and glyph stay |
| Memory read states (`conv-memory`: loading, `conv-memory-error`, ready, `conv-memory-new` for a new Bot) | Instant `<If>` swaps: `Spinner` (`accessibilityState={{ busy: true }}`), `role="alert"` error with Retry, or the grouped sections: `MEMORY.md` `Progress` (`conv-memory-resident`, value in words) with `role="alert"` `conv-memory-over-limit`, notes, last / next dream | Spinner stops under `motion-reduce:`; the bar takes its width at once; loading, error and over-limit text appear at once |
| Per-Bot dreaming switch (`conv-memory-dreaming`) | `Switch` track color (`MOTION_CLASSES.interactiveColor`) and thumb (`MOTION_CLASSES.switchThumb`: `duration-200 ease-in-out`); saved with the sheet's Create Bot / Done | `motion-reduce:transition-none`: the thumb jumps to the end state |
| Toolsets and Skills checklists (`conv-toolset-<id>`, `conv-skill-<id>`) | `Checkbox` tick wash; a toolset's lifecycle shows as muted text, or as a tinted `Badge` with a glyph only when it needs the user; collision and broken-skill alerts and the skills-unsupported callout swap in via instant `<If>` | `motion-reduce:transition-none`; ticks, glyphs and alerts stay explicit |
| Leaving for Settings (`conv-tools-settings` "Manage MCP", `conv-skills-library`, `conv-memory-dreaming-settings`, `conv-profile-setup-pi`) | `Button variant="link"` (`hover:opacity-80`); the sheet closes without saving, then Settings mode opens on its page (`openSettings`: MCP, Skills, General for dreaming, Agents › Pi for Set up Pi) | Instant |
| Save and archive | `Button loading` on Create Bot / Done; Archive Bot… opens `Dialog role="alertdialog"` (`animation={dialogAnimation()}`) over the sheet, focus on Keep Bot and back to Archive Bot… on close | `dialogAnimation()` resolves to `"none"`; spinner stops under `motion-reduce:` |
| Drag / swipe / throw | None in the Bot sheet | N/A |

---

## 15. Motion Inventory — Onboarding, Toolsets, Skills, Price Convention & Finance Views

Covers post-Slice-5 screens and panels across `src/features/onboarding/OnboardingScreen.tsx`, `src/features/settings/McpPanel.tsx`, `src/features/conversation/BotToolsPanel.tsx`, `src/features/settings/SkillsSettings.tsx`, `src/features/settings/SkillsPanel.tsx`, `src/features/conversation/BotSkillsPicker.tsx`, `src/features/settings/PriceConventionSetting.tsx`, and `src/features/conversation/finance/{FinanceBody.tsx,charts.tsx,cards.tsx}`:

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| First-run onboarding (`OnboardingScreen.tsx`) | See §18 | See §18 |
| Settings › MCP page, editor, and list (`McpPanel.tsx`, `store.ts`) | Opening from `ProfileEditor` (`openMcpSettings`) routes to Settings › MCP, which mounts at the top of its own scroll (§16), so nothing scrolls into view; `mcp-reload`, `mcp-add`, `mcp-save`, and `mcp-pick-executable-<key>` use `Button` (`MOTION_CLASSES.buttonPress`, `loading` on `mcp-save` and `mcp-pick-executable-<key>`); `Spinner` shows during `registry.loading()`; draft editor (`Input`/`Textarea` `MOTION_CLASSES.interactiveColor`, `Select` `exposure` `MOTION_CLASSES.popupTransition` + `popupStarting`/`popupEnding`, `Switch` `mcp-bot-admitted` `MOTION_CLASSES.switchThumb`), `ToolsetRow` `Badge` pills, and `mcp-error` (`role="alert"`) swap via instant `<If>`/`<Each>` | The page swap is instant; `motion-reduce:transition-none` disables button, field, popup, and switch transitions; spinner stops while badges and disabled states stay explicit |
| Settings › Skills list, add draft, and remove dialog (`SkillsSettings.tsx`, `SkillsPanel.tsx`) | `skills-reload`, `skills-add`, `skills-add-confirm`, and `skills-remove-confirm` (`Button` `MOTION_CLASSES.buttonPress`) show `loading` during `running` (`"reload"`, `"add"`, or `"remove"`); `Spinner` shows while `library === undefined` and `failure === null`; `skills-add-draft` (`Input` `skills-add-id`), `SkillRow` (`STATUS_BADGE` `verified` ✓ / `missing` ! / `invalid` ✕ `Badge`), `skills-agents` (`Badge`), and `skills-error` (`role="alert"`) mount via instant `<If>`/`<Each>`; `Dialog` (`testID="skills-remove-dialog"`, `role="alertdialog"`, `animation={dialogAnimation()}`) guards dismissal on `props.running !== "remove"` | `dialogAnimation()` resolves to `"none"`; button and input transitions and spinner stop under `motion-reduce:` while status symbols and alerts stay explicit |
| Bot Tools & Skills checklists in the Bot sheet (`BotToolsPanel.tsx`, `BotSkillsPicker.tsx`) | See §14 | See §14 |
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
  (`inspector()`: `threads` · `profile` · `preview`, or `null` when closed; §23) and the Bot search text are separate store
  signals, so settings and back keep them.
- **Bots mode**: left `BotList` sidebar (`w-60`): New Bot (`+`, `mod+n`: the Bot sheet, §14), Search field (`mod+f`; filters by Bot
  name, role and agent), the Bot rows (name on one line; then at most two lines, ending in an ellipsis, of the Host's preview of the latest row — `You: …`, the reply, Context
  cleared, Turn ended — with its time, or the Agent/model label while there is none, #2698 D1; its status glyph and pending-approvals badge, §17), and a footer with the live status pill (`HostStateBadge`) and the Settings gear (`mod+,`). On Windows and
  Linux, which show no global menu bar, a `…` button at the top of the sidebar opens the same application menu items
  (`appMenuSections`). Centre: the conversation header (Bot name, Agent pill, More menu, inspector toggle) over the
  transcript, which fills the column, and the composer pinned at the column's bottom, with the Bot sheet (§14) over them. Right: the inspector, closed by default, toggled with `mod+alt+i`;
  `mod+alt+1..3` open its Threads / Profile / Preview tab (§23). It closes by itself when the window becomes narrower than
  `1100` pt and can still be opened at any width. At `1100` pt and wider a widget's Expand shows its detail panel in
  the inspector's Preview tab (§12, #2702 D11, §23), and a report's Open report its full view the same way (§22);
  `inspector()` then reads `preview`. The All entry, threads, the activity pill and thread cards are §23.
- **Settings mode**: the sidebar becomes the settings navigation (Back to Bots, then General · Device · Agents ·
  Skills · MCP · Updates · Recovery, and the status pill); each page follows its Settings board (§21). Agents links to
  `agents/pi` (the Pi API keys screen).
- **Menus** (`desktop.ts`, Shortcuts board, D15; `mod` is Command on macOS and Ctrl elsewhere, `alt` is Option):
  app menu Settings… `mod+,`, Check for Updates…, Restart Host `mod+shift+r`, Quit; File New Bot… `mod+n`, New
  Thread… `mod+t` (§25), Find Bot `mod+f`, Close Window; Bot Edit Bot… `mod+e`, Clear Context `mod+shift+k`, Stop Turn
  `escape`, Archive Bot… (always confirms, no shortcut); View Show/Hide Inspector `mod+alt+i`, the three tab items
  `mod+alt+1..3`, Show All `mod+0`, Back to Main `mod+[`, Previous / Next Thread `mod+shift+[` / `mod+shift+]` (§25), and
  the first nine Bots in the sidebar's filtered order `mod+1..9`; Debug (development builds only). The tray shows the
  status, the pending approvals line while there are any (§17), Open, Settings… and Quit. Stop Turn is disabled while any overlay (`Dialog`, `Sheet`, `Menu`, `Popover`)
  is open, so Escape first closes the topmost overlay and stops the turn only when none is open.
- **Full-window states**: the Host state screen (§18) takes the whole window while the Host is not running, and
  first-run onboarding (and its pending spinner) takes it once the Host runs; the menus' New Bot… and Find Bot leave
  onboarding for the Bot list, Settings… for Settings. No recovery banner sits above a page: restore and start fresh
  live on the Host state screen (`RecoveryPanel`).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Bot row hover, press and selection | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the conversation swaps in only once its own `board.view` read lands | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bot search filtering | Rows mount and unmount at once (`List` keyed by Bot id); a "no match" line appears in flow | Identical |
| More menu | `Menu` popup chrome (`MOTION_CLASSES.popupTransition`, `duration-150` fade/scale); Escape and a press outside close it and focus returns to its trigger | `motion-reduce:transition-none`: opens and closes at once |
| Inspector open / close (button, `mod+alt+i`, auto-collapse under `1100` pt) | Instant conditional mount of the inspector column; the conversation column takes the width back in the same layout pass; no slide | Identical |
| Inspector tab switch | `Tabs` sliding `bg-segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor`; the tab body swaps at once | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Bots ↔ Settings mode, settings page selection | Instant swap of sidebar and page (zero hidden trees); the settings nav row uses `ListItem` `interactiveColor`; the page scroll starts at the top | Identical |
| Archive Bot… confirmation (More menu or Bot menu) | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`; focus starts on Keep and returns to the More button | `dialogAnimation()` resolves to `"none"` |
| Clear Context from the header, More menu or `mod+shift+k` | `Button loading` on the header button while `thread.clear` runs; a failure shows `role="alert"` text under the header | Spinner stops under `motion-reduce:`; error text appears at once |
| Status pill (sidebar footer) | `HostStateBadge` swap: token tone plus symbol and label | Instant; symbol and label always shown |
| Drag / swipe / throw | None in the shell (pane widths are fixed tokens) | N/A |

---

## 17. Motion Inventory — Pending approvals and the inspector's Activity tab (#2698)

Written before the P3 Bot list, tray and inspector Activity changes (`ShellSidebar.tsx`, `desktop.ts`,
`ActivityScreen.tsx`, `ActivityCardView.tsx`). One number, three places:

- **The number**: `board.view`'s `BotView.pendingApprovals` (#2698 D2), the sum of `summary.pendingApprovals` over the
  `activity.cards` whose `botId` is that Bot. Each Bot row shows its own; the store's `totalPendingApprovals()` sums them
  for the tray and the app-icon badge. Nothing else counts approvals.
- **Bot row**: the second line starts with a status glyph (StatusGlyphs board): `!` in `warning` while the Bot has
  pending approvals or waits for an answer, `▲` in `destructive` when its runtime is unavailable, `◐` / `↻` / `■`
  muted for working, profile updating and archived, none when idle. Only the states that need the reader are coloured.
  Under the time, a `warning` `Badge` with `!` and the count shows while the count is above 0. The row's accessible
  label adds the count in words (`2 approvals pending`), so neither the glyph nor the badge relies on color or shape.
- **Tray**: below the status line, `1 approval needed` / `N approvals needed` while the total is above 0; choosing it
  shows the window and selects the first Bot (in `board.view` order) that has one.
- **Dock / taskbar badge** (ADR-055 D2): the same total on the app icon through `Notifications.setBadge`, set by
  `syncDesktopChrome` in `desktop.ts` next to the tray from the same `totalPendingApprovals()`, and cleared at 0. The
  Dock on macOS (no permission asked), the taskbar button on Windows (up to `99+`; hidden with small taskbar buttons),
  Unity-launcher docks on Linux, nothing elsewhere. A refusal or an unsupported platform is ignored without a message:
  the Bot list and the tray always carry the same number. The app shows no system notifications (ADR-055).
- **Inspector › Activity** (selected Bot only; none selected shows the inspector's "Select a Bot" line): from the store's
  one `activity.cards` load, the cards whose `botId` is the selected Bot. **Needs you** lists the cards with pending
  approvals, each with its pending requests and their Approve / Reject; **Tasks** lists every card of the Bot as
  `Turn n` (the Bot's listed Turns numbered oldest first; a re-run keeps its Turn's number), its tool count, its
  running time while it works, or how long it took once the server gave it a result (the card's `startedAt` and
  `endedAt`, #2704), and its status (`◐ Working`, `▲ n failed`,
  `▲ Failed`, `■ Stopped`, `■ Ended`, `✓ Done`), with its steps in a fold and decided approvals below. A **Device**
  card at the bottom names the computer (`BoardView.deviceName`, #2704), gives the app's status and active task count
  and opens Settings › Device.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| A Bot's pending count changes (a request arrives, either entry decides it) | The row's glyph and `Badge` swap in place on the next `board.view` read (each Host state hint, the 1.5 s busy reread); the badge mounts and unmounts at once, without enter animation; the row keeps its height (the badge sits in the trailing column under the time) | Identical; glyph, count and the label's words always shown |
| Tray approvals line appears, changes or leaves | The native tray menu is rebuilt from the same store state as the application menu (`syncDesktopChrome`); the OS draws it | The OS menu follows the system's reduced-motion setting |
| App-icon badge appears, changes or clears | `Notifications.setBadge(total)` only when the total changes, in the same `syncDesktopChrome` pass as the tray; the OS draws the badge (Dock bounce and toasts are never used) | The OS's own drawing; no app animation either way |
| Activity tab cards arriving, updating or leaving | Two `List`s (`viewport="parent"`) keyed by `taskId`, Needs you and Tasks; each recycled cell mounts its card by the current `taskId`; rows insert and update without enter animation; a decided approval moves from Needs you to its task in the same reload | No animation either way; content is the same |
| A task's steps expand / collapse | `Disclosure` (`Collapsible reveal={!reduceMotion()}`); the expanded set stays in the store by `taskId` | `reveal={false}`: expands and collapses at once |
| Task status and running time | Glyph plus label swap (`◐ Working` → `✓ Done` / `▲ …` / `■ …`); the running time is text that follows each `board.view` read, without a ticking animation | Identical; status never relies on color alone |
| Approve / Reject from Needs you | As §10: native `confirmAlert`, `Button loading`, `role="alert"` refusal text, cards reload | As §10 |
| Device card Details | `Button` `ghost` press (`MOTION_CLASSES.buttonPress`, `duration-150`, scale `0.97`); Settings › Device swaps in at once (§16 mode switch) | `motion-reduce:` press scale `1.0`; identical swap |
| Drag / swipe / throw | None | N/A |

---

## 18. Host State Screen & First Run — Motion Inventory (#2701)

Written before the P6 code (`App.tsx`, `src/features/shell/HostStateScreen.tsx`, `src/features/shell/RecoveryPanel.tsx`,
`src/features/onboarding/OnboardingScreen.tsx`, `src/ui/Radio.tsx`, `src/ui/Badge.tsx` `HostStateMark`). Boards:
HostState, Win-HostState, FirstRun.

- **Host state gate** (`store.ts` `hostGate()`): while the Host is `starting` (or no Host state arrived yet and the
  start did not fail), `restarting`, `stopped` or `failed`, the whole window shows the Host state screen instead of
  the sidebar and page; the route, the selected Bot and the inspector tab stay in the store and come back with the
  app. A failed `ByokShell.start` (no supervisor at all) is not gated: the app shows `Offline` and Settings › Agents ›
  Pi keys offers the retry.
- **Starting / restarting**: the state's mark (`HostStateMark`: glyph on the `host-*` tint), a label, a title and an
  explanation, then an indeterminate `Progress` with "Your Bots and conversations appear as soon as it's ready."; the
  restart countdown is the bar's value text. No action: the app comes back by itself.
- **Stopped / failed**: mark, label, title, what happened ("Nothing was changed or deleted"), the "Your data is safe"
  note, then exactly one primary button and the rest as link buttons, in Tab order: primary → Start fresh… → Export
  diagnostics → Technical details. The primary is Restore the snapshot of `<date>` (version `<v>`) when the Host refused its
  store (its precheck, or the embedded server refusing the device enrollment) and a snapshot of this version exists (the date is when the update kept it, `complete.json` `at`), else Start fresh… on a
  refused store, else Try again (`restartHost()`); a daemon halt offers Try again first and the snapshot as a link.
  A failed Host (restarts exhausted, the Host has exited) offers only Try again. "Technical details" (`Disclosure`,
  closed) holds the app version, Host state, store precheck result, Host reason and the snapshot read: the only place
  the words Host, precheck or a store path appear.
- **After a failed update**: the gate unmounts Settings › Updates, so when the update's own recovery left the app not
  running (`updateView().failure` carries a recovery code, or the install damaged the app folder), the screen shows
  that failure under its title in every gated state, as the same `role="alert"` text Settings › Updates shows (§13,
  `UpdateFailureText`, centered): what failed, then "The current version did not start again." or the repair. Its
  copy says "the app" or names it, never Host. Other update refusals (a failed check, an install whose app came back)
  stay off this screen. The screen adds no Updates action: its one primary action already starts the app again. Once
  the app runs again (`hostReady()`: the start succeeded and the Host serves), that failure and its recovery code
  clear in the store (`store.ts` `mirrorHost`), so neither this screen nor Settings › Updates shows them any more; a
  start that fails again keeps them on this screen. A damaged app folder keeps its repair line in Settings › Updates.
- **Download link**: while the app cannot start (the screens labelled "Couldn't start": a store this version cannot
  read, and a Host that failed for good), the screen ends with "Download the latest version", a link to the brand's
  release page (`brand.releasePageUrl`; `ReleasePageLink`, the same one as Settings › Updates, §13), opened through
  `links.ts` only when its origin is in `brand.externalOrigins`; with no allowed page there is no link. It is the last
  Tab stop, after Technical details. Starting, restarting and a daemon halt (Try again is its answer) show no link.
- **Gallery preview** (#2704): the screen takes the Host state it shows (`host`) and what its recovery presses call
  (`RecoveryCalls`) as props. The app passes the live state and `LIVE_RECOVERY`; the dev Gallery's "Host State Screen"
  card shows it for the Gallery's preview state (Starting, Restarting, Stopped, Store refused, Failed) with stand-in
  calls, so its buttons show a notice and never restart, restore or move anything.
- **First run**: "Choose where your Bots run", one `RadioGroup` of the installed agents (not-installed and unreported
  ones are left out and named in the footer), each row with its status glyph + label; signed-out, blocked,
  timed-out and can't-run rows are disabled with their reason as the row's second line; Pi with your own key is the
  last row. Check again sits under the list; the primary button names the choice ("Continue with Claude Code",
  "Continue with Pi").

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| App ↔ Host state screen (gate opens or closes) | Instant swap of the whole window, zero hidden trees; the screen's text column is a polite live region, so the new state is announced | Identical |
| Starting ↔ restarting ↔ stopped / failed on the screen | Mark glyph, tint, label, title and body swap in place; the progress block and the recovery block mount by instant `<If>` | Identical; glyph and label always shown |
| An update failure behind the gate appears or clears | Instant `<If>` mount of `UpdateFailureText` (`role="alert"`, so it is announced) under the text column; it clears with the next update step, or once the app runs again (the gate then unmounts the screen, and Settings › Updates no longer shows it either) | Identical |
| Indeterminate progress (starting, restarting) | `Progress` (no `value`): `w-1/3` indicator `animate-pulse`; restart countdown in its value text | `motion-reduce:animate-none`: the bar stays still, value text keeps the state |
| Snapshot read while stopped | `Spinner` (label "Checking for a snapshot…") until `shell.state` answers, then the actions mount at once, so the primary never changes under the pointer | Spinner stops; label kept |
| Primary button, Start fresh…, Export diagnostics, Try again | `Button` `primary` / `link` (`MOTION_CLASSES.buttonPress`, `interactiveColor`); `loading` while restart or export runs; all disable on `recoveryBusy` / quitting | `motion-reduce:transition-none motion-reduce:active:scale-100`; busy and disabled states stay explicit |
| Restore / Start fresh confirmation | `Dialog role="alertdialog"` `animation={dialogAnimation()}`; focus starts on Cancel and returns to the action that opened it | `dialogAnimation()` resolves to `"none"` |
| Export result or refusal | Path line (`accessibilityLiveRegion="polite"`) or `role="alert"` text mounts under the links | Identical |
| Technical details | `Disclosure` (`Collapsible reveal={!reduceMotion()}`), closed by default | `reveal={false}`: opens at once |
| Download link (refused store, failed Host) | `ReleasePageLink` (`host-state-download`): `LinkText` (`hover:opacity-80`, `cursor-pointer`, `FOCUS_RING_CLASS`), centered under the recovery block; instant `<If>` mount with the state, none without an allowed `brand.releasePageUrl` | The hover change is instant |
| First-run radio selection (click, Space, arrow keys) | `RadioRow` on `nsh/base` `Radio` in a `RadioGroup` card: `MOTION_CLASSES.interactiveColor` hover wash; the dot swaps at once; the primary button's label follows the choice | `motion-reduce:transition-none`; checked state explicit via the radio role |
| First-run Check again, device read, Continue | `Button` `loading` (Check again while the sign-in probe runs, Continue while `bot.save` runs); `Spinner` while the first `settings.device` read runs; errors mount as `role="alert"` text | Spinner stops; busy, disabled and alert states stay explicit |
| Drag / swipe / throw | None | N/A |

---

## 19. Motion Inventory — Conversation pane: bubbles, work card, inline approval, Send / Stop (#2697)

Written before the P2 conversation pane (`src/features/conversation/{Transcript,Composer,WorkCard,ApprovalCard}.tsx`,
`src/features/activity/decision.ts`). Only a state that waits on the user takes a color (`warning` for an approval, the
filled `primary` Send); every other state is grey text (`text-muted-foreground`) with its glyph.

- **Rows**: the user's message is a `Bubble` (`bubble-user`, composer radius) at the trailing edge; a reply is a plain
  `MarkdownView` on the canvas, with no surface; a clear is a separator line with "Context cleared · <date, time>"
  (`Intl.DateTimeFormat`, the app's language); an ended Turn is one quiet grey line, its glyph first (`✕` failed,
  `○` otherwise).
- **Work card** (the `working` item): "Working on it · <elapsed>" from the item's `startedAt` (a store clock that ticks
  once a second while a card shows; `Intl.NumberFormat` units), then the latest steps of `activity.card(taskId)`'s
  timeline as short phrases ("Ran a command", "Edited a file"; consecutive equal steps fold into one line with `×N`),
  a "Waiting for you to approve" line in `warning` while approvals wait, and "Show commands" (an inline `Disclosure`)
  holding the commands' text. `taskId` is read from the latest view each time; it changes when K8 runs the Turn again.
- **Approval card** (each `working.approvals[]` entry): a question title, what will happen and on which computer, that
  approving covers this one request and cannot be undone from here, a "Technical details" disclosure (the request's
  own summary, device id, task id), and "Don’t …" (reject) before the approve action. A `warning` 1 px outline marks it (`Surface tone="warningOutline"`).
  The decision runs through the same store state and `activity.approve` / `activity.reject` call as the inspector's
  Activity card (`decision.ts`), without the inspector's extra OS alert: the card is the question.
- **Composer**: `Textarea variant="composer"` (56 pt, composer radius) with one round button inside its frame at the
  trailing bottom corner (the Textarea's `action`, #2704): the frame is a view around the borderless text and the
  button, and rings (`focus-within:`) while either has the keyboard focus. The button is Send (filled
  `primary`, `↑`) while no Turn runs and Stop (`secondary`, `■`) while one does; Return sends (also while a Turn runs:
  the message queues), Shift-Return adds a line; a hint line under the field names the keys. Stop and Escape both cancel
  the oldest open Turn through the store's `stopSelectedTurn`; Escape first closes the topmost overlay (§16).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| New rows, a working row turning into an ended row or a reply | `List` keyed by the Host's item keys (§9); rows insert without enter animation; a row whose kind changes under the same key mounts its new renderer at once | Identical |
| Elapsed time on the work card | Text replaced once a second by a store clock that runs only while a work card is mounted; `tabular-nums` keeps the width steady; not a live region, so screen readers are not interrupted | Identical (no animation; the text changes once a second) |
| Step lines appearing or changing state (`◐` running → `✓` done / `✕` failed) | Instant text and glyph swap as `activity.card` reloads (with each `board.view` read, Host hint and decision); glyph plus phrase, never color alone | Identical |
| "Show commands" / "Technical details" open and close | `Disclosure variant="inline"` (`Collapsible reveal={!reduceMotion()}`, `base` `duration-200`); the open state lives in the store per Turn / approval, so a recycled `List` cell keeps it | `reveal={false}`: opens and closes at once |
| Approval card appears | Instant mount with its `warning` outline; the reject button takes the keyboard focus once per approval (not while the message field has it, so typing is never redirected), and a held Return can only reject | Identical |
| Approve / reject running, refused, or decided | Both buttons disabled and the pressed one shows `Button loading`; a refusal shows `role="alert"` text in the card; the view and the cards reload, and a decided approval leaves the transcript at once | Spinner stops under `motion-reduce:`; states stay explicit in text |
| Send ⇄ Stop | Instant swap of the round `IconButton`'s glyph, fill and label in place (one button, so keyboard focus stays on it); `MOTION_CLASSES.iconButtonPress` on press; `loading` while a send or stop runs | Press scale and spinner off under `motion-reduce:`; label and glyph change at once |
| Composer hint line | Text swap (adds "Esc stops the turn" while a Turn runs) | Identical |
| Drag / swipe / throw | None in the conversation pane | N/A |

## 20. Windows Platform Pass — Fluent set, chrome, shortcuts & motion inventory (#2703)

Written before the P8 changes to `src/ui/` and `src/desktop.ts`. Boards Win-Main, Win-BotDialog, Win-Settings and
Win-HostState; the Bot names, dates and counts on them are sample data. Platform differences live only in `nsh.json`
(`windows-*` tokens) and `src/ui/tokens.ts` (ADR-054 D3): components ask for a role (`radiusClass`, `accentClass`,
`focusRingClass`, `switchLook`, `noticeLook`, `settingsLook`) and never read `platform`. The dev Gallery's
platform-look preview swaps every one of those tables in place; only the CJK text font and the window backdrop follow
the real OS.

- **Fluent platform set (Windows)**:
  - Radii `8` / `4` / `4`, message input and bubbles `12` (§2).
  - Accent `windows-primary` (Fluent `AccentFillColorDefault`: `#005fb8` light, `#60cdff` dark) on filled buttons,
    checkboxes, links, the progress bar, menu checks, the info toast icon, the spinner and the selected-button ring;
    `windows-primary-foreground` (`#ffffff` / `#000000`) on it. User bubbles take `windows-bubble-user`, which
    defaults to the Windows accent (a brand recolors Windows bubbles there, as it does `bubble-user` elsewhere).
  - Focus visual: a `2` pt outline in `foreground` (Fluent's black / white focus stroke) instead of the accent ring.
  - Toggle switch: Fluent `40 × 20` pt track with a `1` pt `muted-foreground` stroke and a `14` pt `muted-foreground`
    thumb when off; accent-filled with a `windows-primary-foreground` thumb when on. The state word (On / Off,
    `ui.switch.on` / `ui.switch.off`) sits before the track and is hidden from screen readers, which hear the switch's
    checked state.
  - Settings (`SettingsGroup` / `SettingsRow`): each row is its own card (`bg-card`, `border-subtle` hairline, inner
    radius, `68` pt minimum height, leading `20` pt icon, title over description, the control at the end), rows `4`
    pt apart (Win-Settings). macOS / Linux keep one inset grouped card with `border-border` dividers between `44` pt
    rows and no icons (Settings-General).
  - Notices (`Notice`): a Fluent InfoBar on Windows — the tone's tint (`badge-success` / `badge-warning` /
    `badge-danger`, `muted` for info), hairline, inner radius, the tone glyph (`✓` `!` `✕` `i`) in a filled tone
    circle; on macOS / Linux a plain card with a muted glyph (HostState board). The failed Host state composes one
    `Notice` and one primary `Button` (Win-HostState); the screen itself belongs to `App.tsx`.
  - Surfaces (`background`, `card`, `popover`, `sidebar`) keep the semantic values on Windows: Fluent's `#f3f3f3` /
    `#202020` / `#2b2b2b` are within a few units of them, and page surfaces are named by `App.tsx` and feature pages,
    which never pick by platform.
- **Window chrome: unified title bar (macOS and Windows; #2704 Owner decision 4, owner 2026-12-05)**: the title bar is
  hidden (`src/desktop.ts` `mainWindowChrome`: `titleBar: { style: "hidden", height: 52 }` on macOS, `{ style:
  "hidden" }` on Windows; `installDesktopShell` sets it with the backdrop before the first window opens). Over the
  shell there is no separate title row: the top row of each column (sidebar, page header, inspector header) is NSH's
  `TitleBar` (`src/features/shell/ColumnHeader.tsx`), so the column tops together are the window's title bar, as in a
  unified toolbar. On macOS the traffic lights sit inline in the sidebar's 52 pt top row (centred in it); on Windows
  NSH's caption buttons sit at the top right of the rightmost column, with no Win32 menu bar. The bar pads itself clear
  of the window controls it overlaps; `ColumnHeader` puts the row's own padding on a view inside it, so that padding
  never overrides the bar's. Dragging any column top moves the window, a double click does what the system's title bar
  does, a right click opens the window menu (Windows). A whole-window screen (Host state, onboarding) keeps one title
  row of its own (`src/ui/TitleBar.tsx` `WindowTitleBar`, the window title in `text-xs text-muted-foreground`, hidden
  from screen readers, which hear the system's window title). `installDesktopShell` keeps `backdrop: windowBackdrop()`
  (`"window"`, Mica, `DWMSBT_MAINWINDOW`, on Windows 11 22H2+); the app root is opaque `bg-background`, so Mica no
  longer shows (a follow-up). No new `nsh.json` capability: the main window's attributes are not gated (`nsh-core`
  `access.rs` `deny_window_attributes` gates only `level` and `pointerEvents`). Linux keeps the system title bar.
- **Menus and shortcuts (Windows)**: one table in `desktop.ts` (`KEYCAPS`, read by `shortcutLabel`) and one menu
  builder (`buildApplicationMenuItems`) map the Shortcuts board: `mod` is Ctrl, `alt` is Alt, labels read
  `Ctrl+Shift+K`, `Ctrl+Alt+I`, `Ctrl+,`, `Ctrl+Q`, `Enter` (macOS `⇧⌘K`, `⌥⌘I`, `⌘,`, `Return`). Close Window is
  the platform role (`Ctrl+W`); Quit is the app's own item with `Ctrl+Q` (the role would be `Alt+F4`); About, Hide and
  Zoom are macOS only. The app still sets the application menu on Windows, but NSH `2964346` attaches no Win32 menu
  bar to a window whose caption is the app's, so nothing duplicates the sidebar's `…` button (§16); NSH keeps
  matching every item's shortcut against that menu, Ctrl+Q and Ctrl+W included (evidence:
  `docs/researches/2026-12-04-nsh-windows-menu-bar.md`). The `…` menu lists every item of the application menu, in
  order, with the same shortcut labels, and leaves out only the platform's role items, each reachable without it: the
  edit roles (Undo, Redo, Cut, Copy, Paste, Select All) are the focused field's own keys and context menu, Minimize
  and Close Window are the caption buttons (and `Ctrl+W`). `Shell.test.tsx` compares the two lists. Alt alone and
  F10 no longer open a menu bar: the `…` button, reached with Tab, is the keyboard path to the menus. A title-bar `…`
  button or search (Win-Main) stays with D16.
- **Search (D16 interim)**: the Bot search stays at the top of the sidebar on every platform; no title-bar search.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Hover & press on accent controls (`Button` primary and link, `Checkbox`, `RadioRow`, `LinkText`, `MenuItem` check) | Same `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) and press scale as macOS; only the fill token differs (`accentClass`) | `motion-reduce:transition-none motion-reduce:active:scale-100` |
| Keyboard focus moving | `focusRingClass()` outline appears at once (`focus-visible:`), no transition, on both platforms | Identical |
| Switch on / off (Fluent toggle) | Thumb `MOTION_CLASSES.switchThumb` (`duration-200 ease-in-out`), track fill and stroke `interactiveColor`; the On / Off word swaps at once | `motion-reduce:transition-none`: the thumb jumps to the end state; the checked state stays in `accessibilityState` |
| Settings rows appearing (page swap) | Rows mount with the page, no stagger (`none`) | Identical |
| Notice appearing (Host state turns failed) | Mounts in flow with its screen, no slide (`none`); the screen announces it | Identical |
| Platform-look preview switch (Gallery) | Every `tokens.ts` table swaps in place with no transition (`none`) | Identical |
| Window backdrop | Mica stays set but the opaque app root and title row cover it; nothing animates in the app | N/A |
| Title bar (column tops; title row on whole-window screens) | Static (`none`): the title text swaps at once with the route; the window controls' hover and press are NSH's own; the traffic lights' move in and out of full screen is NSH's animation | Identical |
| Column resize | The drag moves the columns in NSH's core frame by frame; the handle's 2 pt indicator shows `bg-ring` while hovered or dragged | Identical |
| Drag / swipe / throw | None | N/A |

---

## 21. Settings Pages & Motion Inventory (#2700)

Written before the P5 settings pages (`src/features/settings/*`, `src/features/keys/KeysScreen.tsx`,
`src/features/shell/LoginItemControl.tsx`). It replaces the Settings rows of §10, §13 and §15 for layout; their
command rules (reads on entry and on an explicit press only, Save waits for a read and the other way round, every
updater call on a press) stay. Every page composes the same pieces from `SettingsLayout.tsx`: a page intro line with
the page's actions (the window header above it shows the title), sections in the platform's settings look (§20:
`SettingsGroup` and `settingsLook().row`, one inset grouped card of divided rows on macOS and Linux, a card per row on
Windows; a `ListItem` list or a form sits on one card), help text under the section, `Notice` for every callout and
"needs attention" item, and a `Technical details` `Disclosure` that holds every fact a person does not act on (ids,
paths, revisions, hashes, version checks, clock skew). Copy never says Host, daemon, OAR, BYOK, precheck, verdict or sha256 outside Technical details;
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
  with "run it in Terminal, then Check again", and a `CopyButton` (`src/ui/CopyButton.tsx`, ADR-055 D3) beside it
  that writes the command to the clipboard on press; other CLIs get Check again only. Check again in the intro and in
  the pane run the same `checkAuth` read.
- **Copy** (`CopyButton`, the app's only clipboard write; it never reads the clipboard): an `outline` `sm` `Button`
  labelled "Copy", whose accessible label names what it copies ("Copy sign-in command"). The command stays selectable
  next to it. NSH reports a write as `written`, `failed` or `requested` (the platform does not say: Linux) and never
  reads back, so the button says "✓ Copied" for 2 s only after `written`; `failed` or a refusal shows "Couldn't copy.
  Select the text and copy it yourself." under the button as `role="alert"` text until the next press; `requested` leaves
  the button as it was. No Toast: the confirmation stays next to the control that caused it.
- **Pi API keys**: breadcrumb Agents › Pi › API keys with Reload and Add key; the providers list on the left, the
  provider form on the right; the secret rules of ADR-052 D2 option A are unchanged.
- **Skills**: Library (each skill with its kind, who uses it, status, Remove; hashes and check codes in Technical details)
  above "Which agents can use them". Statuses: Found / Verified quiet `✓`; Folder missing danger `▲`; Can't be used
  danger `✕` (a broken skill blocks the Bots that use it, so it is coloured). There is no Locate action: the library has
  no call to repoint a folder, so a missing folder is removed and added again.
- **MCP**: master/detail. Toolsets list with status, then the selected toolset's exposure, preapproved tools,
  availability to Bots, users, Edit and Remove; servers, commands and revisions in Technical details. Add and Edit
  replace the detail pane with the editor. Statuses: Ready quiet `●`; Not checked yet quiet `?`; Starting quiet `◐`;
  Needs sign-in warning `▲`; Partly working warning `!`; Stopped working danger `✕`; Can't run here danger `⊘`.
  "Tools found" lists what the servers answered to `tools/list` the last time a task used the toolset (one server: its
  tools; more: each server's tools under its name), with how many and when (`observedTools`, #2704). It says what the
  servers listed, not whether the toolset is ready, so it never changes the status. Before a task uses the toolset, and
  after its definition changes, it says the list appears once a task uses it.
- **Connectors** (ADR-059 D14, owner 2026-12-05): a service is connected once for the device here, never per Bot. One section per connector; Cloudflare holds the usage disclaimer under its title, then the connect card (or
  the connected Worker with the Editor token, Refresh, Rotate inbox key and Disconnect), Data keys, Cloudflare usage and
  Events and watches: every Bot's watches, each naming its Bot, with Pause/Resume and a two-step Remove. The page reads
  `watch.view` on entry and on each Host state hint only. The per-Bot switch lives in the Bot sheet, not the right
  panel (owner 2026-12-05: Profile stays light): Edit Bot › Tools › Connectors (`BotConnectorsPanel.tsx`, first section
  of the tab) reads `bot.connectors` when Tools opens and shows each connector as one `Switch` with a line on what On and
  Off mean. A switch is a draft like the toolset ticks: Save sends `bot.save`, then `bot.setConnector` for each changed
  switch (so a new Bot exists first), from the Bot's next Turn. A connector that is not connected shows "Not connected"
  and "Connect in Settings" (leaves the sheet) instead of a switch, and a switch that is off over existing watches says
  they keep reporting until paused or removed here.
- **Updates**: one section, This version (version, update status and its actions, Check for updates), with the
  snapshot note under it.
- **Recovery**: informational. Settings is only reachable while the app runs, and Restore and Start fresh act only while
  it cannot start, on the Host state screen (§18). So the page shows the snapshot it would restore (the date it was
  kept and its version), what Start fresh does, and the folders earlier restores and start freshes moved aside, each set
  under when it was moved with its paths selectable (`ShellView.aside`, #2704), with no actions and no update content
  (#2694 D7).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Page entry and page switch | Instant mount at the top of the page scroll (§16); sections and rows have no enter animation | Identical |
| Reads and Check again / Refresh / Reload | `Button loading` on the pressed action; content swaps in at once when the read lands; failures are `role="alert"` text in flow | Spinner stops under `motion-reduce:`; content and errors appear at once |
| Master/detail selection (Agents, MCP, Pi API keys) | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the detail pane swaps at once; the selection lives in `store.ts` | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| Technical details open / close | `Disclosure` (`Collapsible reveal={!reduceMotion()}`); the open set lives in `store.ts` by key, so a page switch keeps it | `reveal={false}`: opens and closes at once |
| Status changes (agents, health checks, skills, toolsets) | `Badge` swap: glyph + label, tint only for `warning` / `danger` | Instant swap; symbol and label always shown |
| Copy pressed (Settings › Agents login command) | `Button` `outline` `sm` press (`MOTION_CLASSES.buttonPress`, `duration-150`, scale `0.97`); on `written` the label swaps in place to `✓ Copied` (same width class, no layout shift) inside a polite live region and swaps back after 2 s; a failure adds `role="alert"` text below without animation | `motion-reduce:` press scale `1.0`; label swap and alert text identical (no animation either way) |
| Switches, segmented theme control, selects, checkboxes | Their `src/ui` motion (`switchThumb`, `Tabs` sliding thumb, `popupTransition`, checkbox wash) | Each control's own reduced-motion rule |
| Confirmations (Remove skill, Restart and update) | `Dialog role="alertdialog"` with `animation={dialogAnimation()}`; focus starts on the safe button and returns to the opener | `dialogAnimation()` resolves to `"none"` |
| Drag / swipe / throw | None on these pages (the dreaming model order is set by choosing, not dragging) | N/A |

---

## 22. Motion Inventory — Dynamic report summary card and full view (#2704, ADR-056 D8)

Written before `src/features/conversation/reports/` and `src/ui/AiNarrative.tsx`. A report is one transcript row
(`kind: 'report'`, key `r<n>`) that carries only its envelope; the full view reads the payload with `thread.report`. The
widget cards that the report cites stay in the transcript above it (ADR-056 O5). Every state change accounts for tool,
tokens, and reduced motion.

- **Summary card anatomy** (`ReportCard`): a `Card` (card radius, 1 px `border-subtle` hairline, `max-w-xl`) of one total
  height in every state (ADR-053 D2), drawn from the envelope alone: a title line (`h-5`, truncated) and a subtitle line
  (`h-4`, truncated: the kind, Report or Dashboard, and the subject codes; the envelope carries no subtitle); a body of
  fixed height (`h-11`) with the counts line (`▤ N blocks`, `✓ N ready`, and `○ N not loaded` while a block is not
  ready: symbol and text, never color alone) and the report-level `Data as of` line (the earliest date of the ready
  blocks, blank when there is none); a hint line (`h-4`, polite live region) that is blank when every block is ready and
  keeps its height when blank; and a footer under `Separator tone="subtle"` with the **Open report** button. No
  narrative and no chart on the card. Its id and rev are only in the full view's Technical details.
- **`upgrade_required` on the card** (ADR-056 D10): an envelope whose `schemaVersion` this renderer does not draw keeps
  the same frame; the body says "This report needs a newer version of {app}." with **Check for updates…**
  (`openSettings("updates")`), the hint says "Update the app to see this report.", and the title falls back to
  "Report" when the envelope's own cannot be read. The card reads only the envelope, which names no nodes, so an
  unknown node type shows `upgrade_required` in the full view (below), never a guessed drawing.
- **No envelope on the card** (ADR-056 D5): a report that the Host placed with `envelope: null` keeps the same frame and
  height; the title falls back to "Report", the body is one line "This report can’t be shown." in `muted-foreground`,
  the hint is blank, and **Open report** is disabled, so its payload is never read.
- **Full view**: the widget detail route (§12, #2702 D11) with `store.ts` `WidgetDetail.itemKey` = `r<n>`: the inspector
  column at a window at least `1100` pt wide, a right `Sheet` when narrower, and the focus back on **Open report**
  (`RestoreFocus`) after Close, Escape, a backdrop press, or closing the inspector (`mod+alt+i`, Hide Inspector) while
  the focus was inside; an inspector tab switch (`mod+alt+1..3`) while the focus was inside gives it to the newly
  selected tab (§12). Content: the header (title, subtitle, report-level `Data as of`), the **Report** / **Data** tabs, and
  **Technical details** (`Disclosure`, closed by default) with `r<n> · revision <r>`, the schema version and one line per
  block (`<blockId> · <kind> · w<n> · <attempts>`, and its failure code when it is not ready). The payload is read with
  `thread.report` and kept in `store.ts` by `(botId, itemKey, rev)`; a new rev reads it again. An unknown payload
  `schemaVersion` or node type shows the view's `upgrade_required` body in place of both tabs' content; the header and
  Technical details stay.
- **Node mapping** (only `src/ui`): `report_root` is the header and a vertical stack (`gap-4`); `section` is its heading
  (`role="header"`), its description in `muted-foreground`, and `Separator tone="subtle"` between sections; `grid` lays
  its children in `columns` columns while its measured width holds two of `240` pt, else one (the inspector at its first `360` pt
  and the `Sheet`'s `w-80` are always one); `tabs` / `tab_panel` are `ui/Tabs` with the widget `tabs` look and keys, the
  selected panel kept in the store with the detail (it survives the move between inspector and `Sheet`); `narrative`
  and `callout` are `AiNarrative`; `data_block` is the block's title, its body drawn by the widget body dispatch
  (`FinanceBody`, `WidgetBody`) with no Expand footer (`emphasis: "primary"` at the component's full body height,
  `"compact"` with `layout: "compact"` at the compact body height `h-32`) and, under it, the block's source and its
  own `Data as of`.
- **`AiNarrative`** (`src/ui`): `bg-ai-narrative` with a `border-l-2 border-ai-narrative-rule` rule and no radius (a
  quote, not a card). It always starts with the label "AI interpretation" (`AI 解读` / `AI 解讀`) in
  `text-ai-narrative-foreground` after a `✦` in `text-ai-narrative-rule`; that row is for the eye, and a screen reader
  hears the same label as the name of the view's `role="group"`. A callout adds its
  tone symbol (`info` ⓘ, `caution` ▲ in `text-warning`, `neutral` none) and title. The body is `MarkdownView` with
  `html: false, images: false, links: false` (ADR-053 D8 `text`), and the cited blocks' titles are listed under it in
  `muted-foreground`. It is never `Notice`: a notice's tint means the app's own state.
- **Block states** (ADR-056 D8 invariant 4): `failed`, `unavailable` and a block body that throws while drawing are a
  `Surface tone="muted"` with symbol and text in `muted-foreground` (`✕` failed or not drawn, `○` unavailable), never
  `destructive`. **Retry** shows only when L1's `canRetryReportBlock` allows it; the default block registry never
  writes a block that is not ready, so the public build shows none (ADR-056 D4). An unknown block kind is that block's
  own `upgrade_required` surface; the rest of the report is drawn.
- **Missing values** (ADR-056 O7): a missing number shows as nothing, in reports and in widget cards, and its
  `accessibilityLabel` reads "No value"; stale data shows as usual, with its date. A value that has a label of its own
  shows label first, in one format whether it is blank or not: a `metric_compare` tile's earlier value is
  "FY 2024-12-31: 37.93%", or "Previous:" with nothing after it, read "Previous: No value" (`finance/labels.ts`
  `labelled`, a full-width colon in Chinese).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Summary card state changes (all ready, some not loaded, `upgrade_required`, no envelope) | Instant swap inside the fixed-height body and hint line; the frame, the header lines and **Open report** stay mounted, so the card keeps its height and the next row its Y | Identical |
| A newer rev replaces the card (a block retry) | Instant: the envelope's lines draw again in place; the List replaces the row under the same `r<n>` key | Identical |
| **Open report**, **Check for updates…** and **Retry**: hover, press and focus | `Button` `MOTION_CLASSES.buttonPress` (`duration-150`, scale `0.97`), `FOCUS_RING_CLASS` | Press scale and transitions are off |
| Full view opening or closing, window at least `1100` pt wide | As §12: instant conditional mount in the inspector's Preview tab (§23); no slide | Identical |
| Full view opening or closing, window narrower than `1100` pt | `Sheet` from the right, with Escape and backdrop dismissal | The native `Sheet` settles at once |
| The window crosses `1100` pt while the full view is open | Instant: the view moves between the inspector column and the `Sheet`, keeping its Report / Data tab and its selected report tabs | Identical; the `Sheet` settles at once |
| Payload loading, failing, or a new rev arriving | Instant: a "Loading report…" line with `Spinner` in place of the tab content, then the content; a failure is `role="alert"` text with **Retry** (`refetch`); the header and Technical details stay | `Spinner` is static under `reduceMotion()`; the text stays |
| Report / Data tab switch, and a `tabs` node's tab switch | `Tabs` sliding `segmented-thumb` indicator and `Tab` `MOTION_CLASSES.interactiveColor`; the content swaps at once | `motion-reduce:transition-none`; selection stays explicit via `accessibilityState={{ selected }}` |
| A `grid` reflows between its columns and one column | Instant, on its measured width (`onLayout`); no layout animation | Identical |
| Technical details open or close | `Disclosure` (`Collapsible reveal`), chevron icon swap | `reveal={false}`: the lines appear and leave at once |
| A block retry (a block registry that can run a block again) | `Button` `loading` while `thread.retryReportBlock` runs; the block swaps at once when the new rev's payload lands; a refusal is muted text under the block | The spinner is static; the swap is instant |
| `AiNarrative` and data block bodies | Static; finance bodies keep their own chart behavior (§12, §15) | Identical |
| Drag / swipe / throw | None in the card or the view | N/A |

## 23. Workspace IA & Motion Inventory — All, threads, right panel tabs, thread cards (#2711, ADR-057 phase 1)

Written before the phase 1 page code (`ShellSidebar.tsx`, `BoardScreen.tsx`, `ConversationScreen.tsx`,
`ThreadCard.tsx`, `ThreadList.tsx`, `Inspector.tsx`, `store.ts`). It replaces the inspector tabs and the centre header
of §16 and moves §17's Activity tab under Profile. The design reference is the "改版 v2" board (V2-Main). Board >
Bot > Thread: a Bot is a channel, a thread is one piece of its work. In phase 1 a Bot's threads are its `main` thread
(the conversation it always had) and one thread per cross-Bot delegation it received (ADR-057 D5); a self-delegation
is a continuation of the thread it runs in, never a thread. Rooms (group channels) arrive in phase 3 (#2707) and are
not listed yet. §24 (#2712) makes a Bot's threads K8's `Thread` records: owner threads, threads a Bot opened, routine
threads, and the owner writing into any open thread.

- **Status is the Host's.** `board.view` returns every thread with its status and a structured reason, already
  grouped in the order Needs you → Working → Ready for review → Waiting → Idle → Resolved
  (`src/host/threads/project.ts`, K8's `threadStatus` over one ledger snapshot, §24). All omits Idle threads and archived Bots; a
  Bot's Threads tab lists every group. The UI never derives a status; it maps a
  status to a glyph and words. Glyphs (StatusGlyphs board): Needs you `!` `warning`; Working `◐` muted; Ready for
  review `✓` `success`; Waiting `○` muted; Idle `○` muted; Resolved `✓` muted. The glyph is never read alone: every
  row's accessible label says the status and its reason in words. A group is not drawn while empty.
- **Selection** (`store.ts`): `selectedBotId()` and `selectedThreadId()` (null is the Bot's `main`), or the board
  (`boardShown()`). Choosing a Bot opens its `main`; a thread row or card opens that thread under its Bot.
- **Left pane** (`w-60`, §16's frame): the `…` and `+` row, the search field, then **All** (`ListItem` with the
  `board` icon; trailing `warning` `Badge` `! n` while threads need the owner, its label "n need you"), then the
  **Bots** header and the plain Bot list (§16, §17; no pinned avatar grid). The footer is unchanged.
- **Centre, All**: header "All" (`role="header"`), then the board's groups. Each group has a level-2 header with its
  count; each row is a `ListItem`: the status glyph, the thread title, and a second line "Bot · reason". Resolved is a
  `Disclosure`, closed by default. Pressing a row opens that thread.
- **Centre, a Bot**: the header row adds the **activity pill** after the Agent pill: the Host's `activity` for the Bot
  (the thread that is working, else the first that needs the owner, else the first that waits), drawn as a `Badge`
  with the glyph and "Working · title" / "Needs you · title" / "Waiting · title"; none while every thread is idle. It
  is a polite live region and a button that opens that thread. Below the header, a thread other than `main` shows a
  second row: a "Main" back button (`chevronLeft`), the thread's title, its status line and Close / Reopen (§24). A
  delegation thread shows one muted line naming the Bot that delegated it above its composer.
- **Thread cards** (`ThreadCard.tsx`): a cross-Bot delegation that a thread sent shows as one row in that thread's
  transcript, after the Turn that sent it, while K8 holds the delegation, then after the Bot reply that reported it.
  It is a pressable `Card` (card radius, `border-subtle` hairline, `max-w-xl`) of fixed height: the status glyph, the
  target Bot's name and the thread title on the first line (truncated), the status and reason on the second. Pressing
  it opens the target Bot's thread. A status change swaps the glyph and text in place.
- **Right panel** (§2's widths, closed by default, `mod+alt+i`; §16's width rule): a browser-style strip in the
  title-bar row, as the Claude app's side panel (owner 2026-12-05): `BrowserTabs` **Threads** · **Profile** · **Preview**
  (icon + label; Threads carries the count of threads that need the user or wait for review), `mod+alt+1..3`, then
  Widen / Narrow and Close at the right. The panel opens from the conversation or board header's panel button, which
  hides while the panel shows; Close returns the focus to it. The Bot's name heads the Profile tab.
  - **Threads**: the shown thread's artifact carousel (§29), then the selected Bot's groups, as on All but without the
    Bot name; the current thread's row is selected.
  - **Profile**: the Bot's name and role, Role / Agent / Persona and Edit Bot… (§16), then **Activity** (§17's task
    cards and Needs you, unchanged) and **Workspace**: the Bot's toolsets and skills by name (none: "None"), its
    **Folders and files** (#2713), and its memory (§14's `BotMemorySummary`). **Library** (the Bot's artifacts by
    thread) sits between Activity and Workspace (§29).
    - **Folders and files**: one `Surface` row per resource, oldest first: the name (truncated), a quiet Folder / File
      `Badge`, a warning Missing `Badge` when the folder or the Bot's copy is gone, and the path (muted, truncated). A
      folder row has a Bot can edit `Switch` (off: read only); a file row says Read only. Unlink / Remove asks through
      `confirmAlert` first. Under the list, Link Folder… and Add File… open the native pickers (`shell.pickFolder`,
      `shell.pickFile`); a folder links read only. One muted line says the Bot asks before commands and other tools
      while it has any. A Bot whose model cannot enforce a file scope (not Pi) shows its list and one muted line in
      place of the buttons. A refusal shows under the section in words chosen by its code.
  - **Preview**: a widget's detail panel (§12) or a report's full view (§22) shows here at `1100` pt and wider. Expand
    selects Preview; closing the panel goes back to the tab shown before; another tab replaces the panel (§12's focus
    rules). With nothing open, one muted line says what Preview shows. The browser is never embedded (ADR-052 D2).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| All / Bot row hover, press and selection | `ListItem` `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) on the selected `bg-sidebar-accent` row; the centre swaps at once once its `board.view` read lands | `motion-reduce:transition-none`; selection explicit via `accessibilityState={{ selected }}` |
| All's need-you `Badge` appears, changes or leaves | Mounts and unmounts at once on the next `board.view` read; the row keeps its height | Identical; count and words always shown |
| Board and Threads groups: a thread moves between groups | Rows re-render keyed by thread id; a row leaves one group and appears in another at once, with no enter or exit animation; a group with no rows is not drawn | Identical |
| Resolved group open / close | `Disclosure` (`Collapsible reveal={!reduceMotion()}`), closed by default; the open state stays in `store.ts` | `reveal={false}`: opens and closes at once |
| Thread row or card pressed | `ListItem` / `Card` press (`MOTION_CLASSES.interactiveColor`, `active:opacity-80`); the conversation of that thread swaps in at once when its read lands; the right panel's Threads row of that thread becomes selected | `motion-reduce:transition-none`; identical swap |
| Thread card status change | Glyph and text swap in place; fixed height, no layout shift | Identical; status never relies on color alone |
| Activity pill appears, changes or leaves | `Badge` mount and swap at once; polite live region announces the new text | Identical |
| Main back button | `Button` `ghost` `sm` (`MOTION_CLASSES.buttonPress`); `main` swaps in at once | `motion-reduce:` press scale `1.0`; identical swap |
| Right panel tab switch (`mod+alt+1..3`, the tabs) | `BrowserTabs` sliding raised `bg-card` indicator and `BrowserTab` `MOTION_CLASSES.interactiveColor`; the body swaps at once | `motion-reduce:transition-none` |
| Right panel widen / narrow | The column jumps between its width and `640` pt in one layout pass; the width is kept like a drag | Identical |
| Expand selects Preview; closing returns to the previous tab | Instant swap of the Preview body; focus rules of §12 | Identical |
| Drag / swipe / throw | None | N/A |

## 24. Bot threads — owner threads, close and reopen, forward, queue and review (#2712, ADR-057 phase 2)

Written with the phase 2 page code (`NewThread.tsx`, `ConversationScreen.tsx`, `Transcript.tsx`, `copy.ts`,
`store.ts`). A Bot's threads are K8's `Thread` records (ADR-057 D1): its `main`, threads the owner opens, threads the Bot
opens with `open_thread`, routine threads and delegation threads. The Host keeps every transcript row, widget and
report under its thread; the renderer never parses a thread id.

- **Status and reason are K8's** (`threadStatus`, D6, D11). Reasons in words: a question ("Asks: …"), a confirmation
  card, blocked ("Can't run: …"), queued ("After “title”, n ahead"; "After dreaming, n ahead"; "Queued, n ahead"), a
  batch still collecting, delegations ("Waiting on Bot", "and n more"), a routine's next run, a watch's last check.
  Without a reason the model's status note shows. Pending tool approvals of the thread's running work follow as a fact
  ("2 approvals pending"); they are never a status.
- **Ready for review** ends when the owner sees the thread: the centre marks the thread shown viewed
  (`thread.markViewed`) once for each Turn end that made it ready; a failed mark is tried again on the next view.
- **New thread**: the right panel's Threads tab starts with an `outline` `sm` "New thread" button; it turns into a title
  `Input` (1 to 80 characters, K8's limit) with Create and Cancel. Create opens the thread (`thread.open`, keyed by a
  request id kept until the Host answers, so a retry opens no second thread), shows it, and starts no Turn. A refusal
  (the Bot's open-thread limit, an empty title) shows in words below as `role="alert"`, keeping the title.
- **Composer**: every open thread takes the owner's input, `main` included. A closed thread shows, in place of the
  composer, one muted line ("This thread is closed, and the work open in it was stopped. Reopen it to write here.") and
  an `outline` `sm` Reopen. An input K8 refused at a later recovery shows "Not delivered: reason" under its bubble.
- **Thread row**: `ghost` `sm` Close on an open thread, Reopen on a closed one; Close disposes of the thread's open
  work (D4a): its queued Turns and unanswered questions end, and a question card then says "The thread closed before an
  answer." A thread a Bot opened names its parent under the row ("Opened from" and a `link` button that opens it).
  `main` has no row and no Close; a routine's thread refuses Close while its routine runs, in words.
- **Clear context** (More menu) clears the thread shown.
- **Forward** (D4b): an input K8 took and every reply carry a `sm` icon button (`external`) opening a `Menu` of the
  thread's forward targets: the Bot's other open threads, then other Bots' `main` (Bot name first). Choosing one
  forwards the message and opens the target thread. A failure shows once above the transcript as `role="alert"`.
- **Prompts**: a Turn's request that no owner input of the thread wrote shows as a quoted block (`border-l-2`, muted
  label, Markdown body): the Bot's opening request of a thread it opened, a forwarded message ("Forwarded from
  “title”, written by you" and its note), another Bot's request, or a routine run.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| New thread form opens / closes | Instant swap of the button and the form; the title field takes the focus | Identical |
| Close / Reopen | `Button` `ghost` `sm` with its spinner while the command runs; the composer and the closed line swap at once on the next view | `motion-reduce:` press scale `1.0`; identical swap |
| Forward menu | `Menu` popover of §12's overlay rules; the target thread swaps in at once | Identical |
| Ready for review clears on view | The status words and glyph swap in place on the next view | Identical |


## 25. Composer `@thread` and thread shortcuts (#2716, ADR-057 phase 6)

Written with the phase 6 code (`Composer.tsx`, `mention.ts`, `NewThread.tsx`, `store.ts`, `desktop.ts`). The V2-Main
board's composer reads "Message …, or @ a thread": `@` writes to one of the Bot's threads directly, without going
through the thread shown (often `main`, the coordinator).

- **What `@` offers**: the Bot's other open threads, `main` included when another thread shows, most recent first. They
  are the same-Bot entries of the thread's forward targets (`board.view`'s `forwardTargets`, §24), so the composer and
  Forward offer one list; the Host caps it at the 8 most recent. Other Bots' threads are not offered: writing to another
  Bot is Forward's (§24) or a room's (§23). A Bot with no other open thread offers nothing, and its placeholder stays
  "Message".
- **When the list shows**: while the field has the focus and its text ends with an `@` at the start of a word (the
  text's start, or after a space or an opening bracket) followed by at most 80 characters on one line (K8's title
  limit; titles hold spaces). It lists the threads whose name starts with the query, then those that contain it, case
  ignored; an empty query lists every one. `bo@example.com` is no mention. With no match the list does not show, so an
  `@` that names no thread is plain text.
- **The list**: rows above the field (`ListItem`, the highlighted one `selected`), labelled "Write to …", in a polite
  live region; the field's hint names the keys. While it shows it takes Up and Down (move the highlight, wrapping),
  Return and Tab (choose), and Escape (close it until the text changes) from the field (`keymap.bind` with
  `overFocused`), and counts as an overlay, so Escape closes it before Stop Turn can act (§16).
- **Choosing** removes the `@query` from the text and makes the thread the message's target: a `primary` `Badge`
  "To …" above the field with a × `IconButton` ("Don’t send to …"); Backspace in an empty field drops it too. The
  placeholder and the field's label read "Message “…”". Return sends to the target (`thread.send` with its thread id;
  a retry of the same text to the same thread keeps its action id). The centre stays on the thread shown; a muted line
  "Sent to “…”." with an Open link (polite live region) confirms it until the next text is typed.
- **Shortcuts** (Shortcuts board, D15; `mod` is Command on macOS and Ctrl elsewhere, labels through `shortcutLabel`):
  File › **New Thread…** `mod+t` (the selected Bot can take commands): opens the right panel's Threads tab with the New
  thread form open and its title focused (an open form keeps its title and takes the focus). View, after the panel
  tabs: **Show All** `mod+0` (checked while All shows), **Back to Main** `mod+[` (while another thread shows), **Previous
  Thread** `mod+shift+[` and **Next Thread** `mod+shift+]` (the tab-switching keys of macOS apps), which walk the
  Threads tab's rows in its order (Resolved only while its group is open), stop at either end, and step from a thread
  the tab does not list to its first or last row. All are `when: "auto"`, so they work while the composer has the focus; the `…` menu on Windows and Linux lists
  them with the same labels (`⇧⌘]`, `Ctrl+Shift+]`). Option-Command-Up and Down were tried first and dropped: text
  fields keep them (they move the caret), so they did nothing while the composer had the focus.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Completion list appears, filters, leaves | Rows mount and unmount at once above the field (no popup chrome, no slide); the field keeps the focus | Identical |
| Highlight moves (Up / Down) | `ListItem` `selected` fill swaps with `MOTION_CLASSES.interactiveColor` (`duration-100 ease-out`) | `motion-reduce:transition-none`; the selection stays in `accessibilityState` |
| Target chosen or dropped | The "To …" `Badge` mounts or unmounts at once; the placeholder swaps | Identical |
| "Sent to …" line | Mounts at once in a polite live region; leaves when the next text is typed | Identical |
| New Thread… (`mod+t`) | The right panel opens on Threads (§23's instant mount) and the form swaps in with its field focused | Identical |
| Back to Main, Previous / Next Thread, Show All | The centre swaps at once when the next `board.view` read lands (§23) | Identical |
| Drag / swipe / throw | None | N/A |

## 26. External operations — confirmation cards, Preview and Settings › External operations (#2714, ADR-058)

Written before the page code (`ConfirmCard.tsx`, `EffectPreview.tsx`, `EffectShot.tsx`, `ExternalOperationsPage.tsx`,
`copy.ts`, `store.ts`). A Bot never holds a browser, desktop or Cloudflare tool: it proposes a confirmation card (K8's
`confirmable_action`), the owner confirms it, and a separate process runs it (ADR-058 D1). The card is the one place the
owner says yes, so it shows everything that will run, in words, and nothing the model wrote is shown as the Host's.

- **Where a card shows.** Every K8 card of a thread shows in its transcript after the reply of the Turn that proposed it
  (`k<cardId>`, ADR-057 D4a), and folds with that Turn. The Host gives the card's phase (Waiting for you, Declined,
  Expired, Starting, Waiting for the browser or desktop, Running, Done, Stopped on a step, Failed, Cancelled, Outcome
  unknown) and its subject already parsed: a `browser_run` or `desktop_run` draft, a watch change, a data key write, or
  another action. The renderer never parses a draft.
- **Card anatomy** (`ConfirmCard`): a `Surface` (card radius, `max-w-xl`); a pending card takes the `warningOutline`
  tone like a tool approval (§19). A header line with the glyph and the title ("Use the browser", "Operate Notes", "Create
  a watch", "Write a data key to your Worker"), then the subject in words, then the Bot's own note, quoted and labelled
  as the Bot's ("Bot's note"), then the state line, then the buttons.
  - **Browser**: the sites the run may reach, as a list in `font-semibold` (ADR-058 D2: shown prominently), one line
    "Pages outside these sites stop the run", where it starts ("Continues on the page it last saw" or "Starts from a
    blank browser"), and the numbered steps: Open url, Click element `e12`, Type “text” into `e5`, Press Enter, Choose
    “value” in `e3`, Scroll down, Wait 2 s, Go back, Look at the page. Element refs and typed text are selectable
    `font-mono`. One muted line says the Bot's threads share this browser's sign-ins (D6).
  - **Desktop**: the app, a warning line "It acts as you in App, on your own screen" (D6), where it starts, and the
    steps: Bring App to the front, Click element, Type “text”, Press Return, Scroll, Wait, Look at the window.
  - **Watch** (ADR-059 D9): the watch title, its source and parameters, the condition, how often, the window, sustain
    and cooldown, and for a new or changed watch the dry run: the current value and its time, whether the condition
    holds now, the next check, the usage estimate and the D10 disclaimer (the same words as Settings, §21).
  - **Data key**: "Write the data key NAME from this device into your Cloudflare Worker. The value never passes through
    the Bot."
  - **Another action**: its name and the draft as selectable `font-mono` JSON.
- **Buttons.** Pending: Decline (`secondary`) then Confirm (`primary`), right-aligned; Decline takes the focus once per
  card while the message field does not have it, so a held Return can only decline (§19). The expiry shows as "Expires
  at 3:04 PM". Starting, Waiting for the browser and Running: Stop (`outline`, `thread.cancelCard`); Stop says what it
  means: a run that has started may already have changed something. A refusal (expired, already decided, no longer
  running) is `role="alert"` text in the card, in words chosen by its code.
- **Result.** A settled browser or desktop card shows its steps with a glyph each (`✓` done, `✕` stopped here, `○` not
  run) and the stop reason in words (the page left the allowed sites, an element it had not seen, the page changed since
  the Bot looked, the run took too long, stopped by you). An unknown outcome says that some steps may have run. "Show in
  Preview" opens the right panel's Preview on this thread's operations.
- **Thread status** (§24's reasons): a card waiting on the owner reads "Confirm an operation"; a running one reads
  "Running: browser on example.com", "Running: Notes", "Running: watch change" (ADR-058 D3), and "Waiting for the browser"
  while another card of the same session runs first (D6).
- **Preview** (§23's tab): with no widget or report open, Preview shows the shown thread's external operations, newest
  first. Each run is a `Surface`: its title and phase, then each step as one row with its glyph and words, and under a
  step its screenshot (`EffectShot`). Above the runs, the session: "Browser for this Bot: open" or "Desktop: open" with
  Close (`effects.closeSession`); closing ends the session, and the next card starts fresh. With no run, one muted line
  says what Preview shows. Nothing is embedded or streamed (ADR-052 D2).
- **EffectShot**: the one `Image` that shows bytes the Host passes (`effects.shot`, ADR-058 D8): a canonical PNG the
  runner encoded, never a model, page or Markdown image. It loads on mount, keeps the image's aspect ratio in the
  panel's width (`w-full`, height from the PNG's size), and has the accessible label "Screenshot after step n". Loading
  shows a `Spinner`; a missing shot (dropped by the runner, or `previewUnavailable`) shows "No screenshot".
- **Settings › External operations** (§21's page frame, a `SETTINGS_PAGES` entry after MCP): the intro line; a
  **Browser** section (agent-browser and Chrome for Testing, each a read-only path field with Choose…, `shell.pickFile`)
  and a **Desktop** section (agent-desktop), each with Save and Remove; the help lines say the app ships none of these
  programs (D9), that on Windows the path is the native `.exe`, that each Bot has its own blank browser profile whose
  sign-ins its threads share (D6), and that desktop operations act as you on your screen. A refusal names its field in
  words (`effects_path_*`). Below, **Open sessions**: each Bot's browser session and the desktop session, with its state,
  what it runs and how many wait, and Close. Settings › MCP's refusal of these servers points here (D6).

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| A card appears or changes phase | Instant mount and swap in place on the next `board.view` read; the state line is a polite live region; phase is glyph plus words | Identical |
| Confirm / Decline / Stop running | Both buttons disabled, the pressed one `Button loading`; a refusal shows `role="alert"` text; the card swaps when the view reloads | Spinner static under `motion-reduce:`; states explicit in text |
| Show in Preview | The right panel opens on Preview at once (§23) | Identical |
| A screenshot loads | `Spinner` until `effects.shot` answers, then the `Image` with `fadeDuration={0}` | Identical |
| Settings path chosen, saved or refused | Instant field update; Save `loading`; a refusal is `role="alert"` text under the section | Identical |
| A session opens, runs or closes | Rows swap at once on the next read | Identical |
| Drag / swipe / throw | None | N/A |

## 27. Live thread status: working dots and todo progress (#2751)

Written with the code (`ui/Feedback.tsx` `WorkingDots`, `threads/StatusGlyph.tsx`, `ThreadCard.tsx`, `ThreadList.tsx`,
`ConversationScreen.tsx`). The reference is the Claude app's thread rows under a message: dots that move while the work
runs, a check when it is done, and the plan's `done/total`.

- **Working moves.** Wherever §23's Working glyph `◐` shows (board and Threads rows, thread cards, the thread row under
  the header, the activity pill) it becomes three 4 pt dots in `muted-foreground`, lit one at a time: each is at full
  opacity for 400 ms, the others at 30 %. Every set on screen shares one timer, so they move together, and the timer
  runs only while a set is mounted. Every other status keeps its static glyph; Ready for review and Resolved keep `✓`.
  The dots are decorative: the row's label already says "Working".
- **Progress.** The Host's `progress` (`done/total` of the Bot's own todo list of the thread's newest work, from its
  harness's todo tool; never a status) shows as muted `tabular-nums` text: at the trailing end of board and Threads
  rows, after the title on a thread card, after the status in the thread row, and after the title in the activity pill
  ("Working · title · 3/6"). It is not drawn without one. Screen readers hear "3 of 6 steps done" as part of the
  row's, card's, pill's or status's label; the drawn digits are hidden from them.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Working dots | One shared 400 ms step timer; each dot `transition-opacity duration-300 ease-out` between `opacity-100` and `opacity-30`; held only while mounted | No timer: the static `◐` glyph |
| A thread starts or stops working | The glyph slot (16 pt) swaps between dots and the static glyph at once; no layout shift | Identical |
| Progress appears or changes | Text mounts or its digits swap at once on the next `board.view` read; `tabular-nums` keeps the width | Identical |
| Drag / swipe / throw | None | N/A |

## 28. Message reactions (#2751)

Written with the code (`conversation/Reactions.tsx`, `Transcript.tsx`, `store.ts`). The owner reacts to an input of
theirs or a Bot reply with an emoji. Reactions are K8 facts (`set_reaction`): the Bot reads them in its next Turn of the
thread, and no reaction starts a Turn. Only the owner reacts; the Host maps the row's key to K8's message, the renderer
never builds one. A message K8 no longer holds (`reactable` false, the same rule as Forward) has no reaction controls,
and no pills: K8 drops a message's reactions with its Turn.

- **React button**: a `sm` `IconButton` (`☺`, "React") before Forward: before the bubble on an input, under the text on
  a reply. It opens a `Popover` (top, start) holding a toolbar of the five reactions, 👍 ❤️ ⚠️ 🎉 👀, as 36 pt cells
  (one the owner has is filled `badge-primary` and `selected`). Choosing one closes the popover. One popover at a time;
  its state lives in the store, as recycled `List` cells lose theirs.
- **No full picker yet.** NSH's `EmojiPicker` ships in the release runners, which link the parts the app imports, but
  `nsh test`'s headless runner is built without the `emoji-picker` part, so any import of it fails every NSH test of the
  app. "Add Reaction…" with the picker comes once NSH's test runner links it.
- **Context menu**: a secondary click on the bubble or the reply, a held finger, Shift+F10 or the Menu key, or a screen
  reader's "show menu" opens NSH's `ContextMenu`: the five reactions as checkable rows ("👍 Thumbs up", checked while
  the owner has it). Selectable reply text keeps its own text menu where the pointer is on the text; the React button is
  always there.
- **Pills**: under the message (trailing for an input, leading for a reply) one `h-6` `badge-primary` pill per
  reaction, in K8's order, the emoji alone; its label reads "Remove reaction Thumbs up" and a press takes it away.
- **Toggle**: choosing a reaction the owner has takes it away; K8's command is an idempotent toggle, so a retry adds or
  removes nothing twice. A refusal (a closed thread, too many reactions, a message K8 no longer holds) shows once above
  the transcript as `role="alert"`, in the words of its K8 code, as Forward's does.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| React popover opens / closes | `Popover` `MOTION_CLASSES.popupTransition` from `popupStarting` (`opacity-0 scale-95`), as §12's overlays; counts as an overlay for Escape (§16) | `motion-reduce:transition-none`: appears at once |
| Context menu opens / closes | `ContextMenu` with `Menu`'s popup classes (§24's Forward menu); counts as an overlay for Escape | `motion-reduce:transition-none` |
| Reaction cell hover / press | `MOTION_CLASSES.interactiveColor`, `active:scale-[0.95]` | `motion-reduce:active:scale-100` |
| A pill appears or leaves | Mounts or unmounts at once on the next `board.view` read; the row grows or shrinks by one pill row | Identical |
| Drag / swipe / throw | None | N/A |

## 29. Artifact carousel and Library (#2733)

Written with the code (`threads/Artifacts.tsx`, `shell/Inspector.tsx`, `store.ts`; Host `threads/artifacts.ts`). An
artifact is a widget (`w<n>`) or a report (`r<n>`) of a thread; each belongs to the thread of the Turn that made it
(#2732). One order, owned by the Host, serves the transcript, the carousel and the Library: a Turn's artifacts sit after
its anchor entry, its widgets by id, then its report; newest first is the reverse.

- **Carousel** (right panel › Threads, above New Thread): header "Artifacts · n" (level 3), then one row of tiles that
  scrolls sideways, newest first, folded ones included. `board.view`'s `thread.artifacts` lists their keys; the items
  are the thread's own (`thread.items`), so the renderer never filters the transcript. Not drawn while the thread has
  none.
- **Tile**: a pressable `Surface` of fixed size (`w-32`, `h-20`): the kind glyph (`◫` widget, `≣` report), the title
  on up to two lines (the card's title: `frameOf` for a widget, the envelope's for a report) and the kind (the
  component's name, or Report). Its accessible label reads "Open <kind>: <title>". A report the Host placed without an
  envelope (ADR-056 D5) is disabled, as its card's Open report is.
- **Opening**: a tile opens the detail panel (§12, §22) in the Preview tab, on the tab its card's Expand or Open report
  would (the right panel shows only at `1100` pt and wider, §16). A folded artifact shows the earlier rows first, so the transcript keeps
  the panel's item. Closing the panel gives the focus back to the tile that opened it (the tab that holds it mounts it
  again and the tile claims the focus once, as §12's inspector tabs do).
- **Library** (right panel › Profile, between Activity and Workspace): `bot.library` answers the Bot's artifacts by
  thread, the thread with the newest artifact first, each thread's newest first; it is read only while Profile shows,
  and again on each Host state hint. Each thread is a level-4 header (its title; `main` reads "Main") over its tiles in a
  wrapping row. A tile of the shown thread opens at once; one of another thread opens that thread, then its panel once
  that thread's `board.view` read lands. Empty: one muted line. A failed read shows its words and Retry.

| State Change | Tool & Tokens | Reduced Motion Behavior |
| --- | --- | --- |
| Tile hover / press | `Surface` `hover:bg-accent`, `MOTION_CLASSES.interactiveColor`, `active:opacity-80` | `motion-reduce:transition-none` |
| An artifact appears, changes rev or leaves | Tiles re-render keyed by item key on the next `board.view` / `bot.library` read; a new one enters at the start at once | Identical |
| Carousel scroll | `Scroll horizontal`; platform scrolling | Identical |
| Tile opens the detail panel | §12's instant mount in Preview | As §12 |
| Library tile of another thread | The centre swaps to that thread when its read lands (§23), then the panel mounts | Identical |
| Drag / swipe / throw | None | N/A |
