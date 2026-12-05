# NSH 0.8.1 (`98b97b1`) on Windows: Checkable App Menu Items and Bot Entries in UI Automation

Issue: #2762 (follow-up from Windows verification in #2716).
App: `examples/desktop-bot-app/nsh-app` (note: menu builder lives at `examples/desktop-bot-app/nsh-app/src/desktop.ts`, NSH pin at `examples/desktop-bot-app/scripts/nsh-pin.json`).
Pinned NSH: `0.8.1` (`98b97b1cca7ee1a316e22747458d11c112b44c47`, `https://github.com/longbridge/nsh`).

## Verdict

1. **Checkable items missing `InvokePattern` and no-op `LegacyIAccessible.DoDefaultAction` — upstream NSH bug (`nsh-platform-windows`).**
   `Element_Impl::GetPatternProvider` (`crates/nsh-platform-windows/src/access/uia.rs:768-774`) explicitly gates `UIA_InvokePatternId` on `toggled(a).is_none()`, so every checkable `MenuItem` exposes only `TogglePattern` even though `IInvokeProvider::Invoke` and `IToggleProvider::Toggle` both call the same `super::activate()` helper. `Element` also does not implement `ILegacyIAccessibleProvider` (`uia.rs:653-664, 789`), so Windows' synthesized `LegacyIAccessible` proxy cannot fall back to `InvokePattern` and returns `S_OK` as a no-op for `DoDefaultAction`.
2. **Bot entries (`Writer`) are NOT built differently from `Show All` or `Threads/Profile/Preview Tab` — no app-side bug.**
   All checkable items take the exact same code path in `desktop.ts` → `ShellSidebar.tsx` → `ui/Menu.tsx` → `nsh/base` `MenuItem` and produce identical mounted `ViewProps` and `EventMask` (verified live with `nsh 0.8.1` `nsh test --trace`). In `uia.rs:768-774`, a checkable `MenuItem` cannot mathematically have zero UIA patterns because `UIA_TogglePatternId` returns `true` unconditionally whenever `toggled(a).is_some()`.
   The `win2` observation that `"Writer"` exposed zero control patterns is explained by a **UIA `Name` collision ahead of the menu overlay**: when `Writer` is selected, `ConversationHeader` renders `<Text role="header" accessibilityLevel={1}>Writer</Text>` (`ConversationScreen.tsx:226-228`), which exposes `Name = "Writer"`, `ControlType = Text` (`LocalizedControlType = "heading"`), and **zero control patterns**. Because `Core::sync_overlays` appends the `<Menu>` overlay at the end of the window root (`crates/nsh-core/src/core/overlay.rs:642-646`), any unscoped window-wide UIA search by `Name == "Writer"` (without `ControlType == MenuItem` or scoping under the `Menu` container) hits the heading before the `MenuItem`.
3. **Decision: no app-side code change.**
   Dropping `checked` would regress screen-reader check state, `role="menuitemradio"` hits the same `Control::MenuItem` UIA branch in NSH 0.8.1, and changing Bot names in the menu or conversation header would distort product copy. The fix belongs upstream in `longbridge/nsh` (draft issue included below; **not filed**).

---

## 1. Which Menu Runs on Windows

`mainWindowChrome("windows")` (`examples/desktop-bot-app/nsh-app/src/desktop.ts:344-346`) returns `{ titleBar: { style: "hidden" } }`. On Windows, `nsh-platform-windows` attaches no Win32 `HMENU` bar when the title bar is hidden (`crates/nsh-platform-windows/src/chrome.rs:2272-2292`; see `docs/researches/2026-12-04-nsh-windows-menu-bar.md`).

Instead, `showsInWindowAppMenu()` (`desktop.ts:335`) is `true` on Windows, and `ShellSidebar.tsx:103-105, 231-260` renders `<AppMenuButton>` using `nsh/base`'s `<Menu>` and `<MenuItem>` (`examples/desktop-bot-app/nsh-app/src/ui/Menu.tsx:21-93`). Windows release binaries use `nsh-platform-windows` (`crates/nsh-windows-app/Cargo.toml`), whose UI Automation provider lives in `crates/nsh-platform-windows/src/access.rs` and `crates/nsh-platform-windows/src/access/uia.rs`.

---

## 2. Root Cause A: Upstream NSH Windows UIA Provider (`InvokePattern` & `LegacyIAccessible`)

### `nsh-base` `MenuItem`

In `crates/nsh-base/src/menu.rs:3097-3110, 3156-3165`:
- When `checked` is `Some(bool)`, `MenuItem` sets `role` to `AccessibilityRole::MenuItemCheckbox` (otherwise `AccessibilityRole::Menuitem`) and sets `accessibility_state.checked = Some(Checked::True | Checked::False)`.
- Every `MenuItem` attaches `.on_press(...)` (`menu.rs:3156`), which calls `select()` (`menu.rs:3025-3042`) → emits `MenuItemEvent::Select` (`onSelect`) and closes the menu (`(m.close)(OpenChangeReason::Select)`). When `disabled` is `true`, `.disabled(disabled)` (`menu.rs:3118`) suppresses press delivery and clears `EventKind::Press`.

### `nsh-platform-windows` UIA mapping

1. **Role & toggle mapping (`crates/nsh-platform-windows/src/access.rs`)**:
   - `access.rs:316`: `Role::Menuitem | Role::MenuItemCheckbox | Role::MenuItemRadio => Control::MenuItem`.
   - `uia.rs:1279`: `Control::MenuItem => UIA_MenuItemControlTypeId`.
   - `access.rs:346-348`: `toggled(a)` returns `a.state.checked.or(a.state.pressed)`.
2. **`InvokePattern` explicitly disabled on checkable items (`crates/nsh-platform-windows/src/access/uia.rs:768-774`)**:
   ```rust
   UIA_InvokePatternId => {
       toggled(a).is_none()
           && (s.events.contains(nsh_core::EventKind::Press)
               || a.actions.iter().any(|x| &*x.name == "activate"))
   }
   UIA_TogglePatternId => toggled(a).is_some(),
   ```
   Because `toggled(a)` is `Some(Checked::True | Checked::False)` for every checkable `MenuItem`, `GetPatternProvider(UIA_InvokePatternId)` returns `none()` (`Err(Error::empty())`), while `GetPatternProvider(UIA_TogglePatternId)` returns `IToggleProvider`.
3. **Both patterns already execute the exact same activation path**:
   - `IInvokeProvider::Invoke()` (`uia.rs:1010-1019`) calls `super::activate(&t.surface, &t.view)` and raises `UIA_Invoke_InvokedEventId`.
   - `IToggleProvider::Toggle()` (`uia.rs:1104-1111`) calls the same `super::activate(&t.surface, &t.view)`.
   - `super::activate` (`access.rs:869-904`) dispatches `EventKind::Press`, which runs `MenuItem`'s `select()` handler and closes the menu.
   - This directly explains why `TogglePattern.Toggle()` worked on `win-ci` and `win2` for `Show All`, `Threads Tab`, `Profile Tab`, and `Preview Tab`, while `InvokePattern` was unavailable.
4. **Why `LegacyIAccessible.DoDefaultAction` is a no-op**:
   - `Element` (`uia.rs:653-664`) implements 10 UIA interfaces (`IRawElementProviderSimple`, `IRawElementProviderSimple2`, `IRawElementProviderFragment`, `IInvokeProvider`, `IValueProvider`, `IRangeValueProvider`, `IToggleProvider`, `IExpandCollapseProvider`, `ISelectionItemProvider`, `IScrollProvider`) and does **not** implement `ILegacyIAccessibleProvider` (`UIA_LegacyIAccessiblePatternId` hits `_ => false` at `uia.rs:789`).
   - Because `ProviderOptions` is `ProviderOptions_ServerSideProvider | ProviderOptions_UseComThreading` (`uia.rs:757`), `UIAutomationCore.dll` synthesizes a client-side `LegacyIAccessible` bridge over the server-side UIA patterns. For `UIA_MenuItemControlTypeId` without `IInvokeProvider` (and without a native `ILegacyIAccessibleProvider`), `LegacyIAccessible.DoDefaultAction()` succeeds (`S_OK`) without invoking `Toggle()` or `activate()`.
5. **Spec alignment**:
   - Microsoft's *UI Automation Support for the MenuItem Control Type* specification notes that `MenuItem` is a deliberate exception to the general `Invoke` vs. `Toggle` mutual-exclusion rule: a checkable `MenuItem` supporting `TogglePattern` should also support `InvokePattern` so UIA clients and AT bridges can invoke any enabled menu item uniformly.
   - Note that Narrator and keyboard users can already activate checkable `MenuItem`s via `TogglePattern` and `Enter`/`Space`; the breakage hits UIA clients and legacy-bridge callers (`agent-desktop`, MSAA/UIA `DoDefaultAction`, or `InvokePattern`-only automation) that assume every enabled `MenuItem` supports `InvokePattern`.

---

## 3. Root Cause B: Why Bot Entries (`Writer`) Appeared to Have Zero Patterns

### App-side construction is identical across all checkable items

1. **`examples/desktop-bot-app/nsh-app/src/desktop.ts`**:
   - Inspector tabs (`lines 202-208`): `{ label: t(INSPECTOR_TAB_LABELS[tab]), shortcut: "mod+alt+...", when: "auto", checked: options.inspector === tab, onSelect: ... }`
   - `Show All` (`line 211`): `{ label: t("menu.showAll"), shortcut: "mod+0", when: "auto", checked: options.boardShown, onSelect: options.onShowAll }`
   - Bot entries (`lines 234-240`): `{ label: bot.name, shortcut: "mod+...", when: "auto", checked: options.selectedBotId === bot.id, onSelect: () => options.onSelectBot(bot.id) }`
   - None of these set `disabled` or `role`; all set `checked` to a `boolean` and `onSelect` to a function.
2. **`appMenuSections` (`desktop.ts:279-299`)**:
   - Copies `{ label, shortcut, checked, disabled: entry.disabled === true, onSelect }` uniformly for every non-separator, non-role command in the `View` submenu into the same section array.
3. **`AppMenuButton` (`examples/desktop-bot-app/nsh-app/src/features/shell/ShellSidebar.tsx:231-260`)**:
   - Renders every entry in the section through the same `<Each of={section()} key={(entry) => entry.label}>` into `<MenuItem>` (`examples/desktop-bot-app/nsh-app/src/ui/Menu.tsx:55-93`).
   - `checked={entry().checked ?? null}` passes `true` or `false` (`false ?? null === false`), never `null`, for all checkable entries.
   - When `checked === true`, `ui/Menu.tsx:70-74` renders `<Icon name="check" ... />` in the indicator slot; `Icon` (`examples/desktop-bot-app/nsh-app/src/ui/Icon.tsx:92-95`) sets `accessible={false}` and `accessibilityElementsHidden={true}`, so the `✓` glyph does not alter the `MenuItem`'s exposed role or patterns.

### Live NSH 0.8.1 headless trace confirms identical mounted nodes

Running the existing Windows-platform test with `nsh 0.8.1 (98b97b1)`:

```bash
cd examples/desktop-bot-app/nsh-app
nsh test src/features/shell/Shell.test.tsx --filter "the … menu lists every command" --trace
```

produces the following mounted `ViewProps` and `EventMask` (bit 0 = `EventKind::Press`, `crates/nsh-core/src/ops.rs:188`):

| Node | Element | `role` | `label` / `text` | `disabled` | `checked` | `EventMask[0]` (`Press` bit 0) | UIA patterns (`uia.rs:768-790`) |
|---|---|---|---|---|---|---|---|
| `id: 212` | Sidebar Bot row (`conv-bot-bot-a`) | `Button` | `label: "Writer, Writes, Idle"` | `false` | `None` | `1` (set) | `Invoke` (folds inner `Text "Writer"` `id: 218` via `access.rs:189, 366, 385`) |
| `id: 294` | `ConversationHeader` heading | `Header` (`level: 1`) | `text: "Writer"` | `false` | `None` | none (`0`) | **None (0 patterns)** |
| `id: 436` | Menu item `New Thread…` | `Menuitem` | `label: "New Thread…"` | `false` | `None` | `78812993479022593` (set) | `Invoke` |
| `id: 538` | Menu item `Threads Tab` | `MenuItemCheckbox` | `label: "Threads Tab"` | `false` | `Some(False)` | `78812993479022593` (set) | `Toggle` only |
| `id: 552` | Menu item `Profile Tab` | `MenuItemCheckbox` | `label: "Profile Tab"` | `false` | `Some(False)` | `78812993479022593` (set) | `Toggle` only |
| `id: 566` | Menu item `Preview Tab` | `MenuItemCheckbox` | `label: "Preview Tab"` | `false` | `Some(False)` | `78812993479022593` (set) | `Toggle` only |
| `id: 580` | Menu item `Show All` | `MenuItemCheckbox` | `label: "Show All"` | `false` | `Some(False)` | `78812993479022593` (set) | `Toggle` only |
| `id: 594` | Menu item `Back to Main` | `Menuitem` | `label: "Back to Main"` | `true` | `None` | `78812993479022592` (clear) | None (disabled) |
| `id: 636` | Menu item `Writer` | `MenuItemCheckbox` | `label: "Writer"` | `false` | `Some(True)` | `78812993479022593` (set) | `Toggle` only |
| `id: 656` | Menu item `Reviewer` | `MenuItemCheckbox` | `label: "Reviewer"` | `false` | `Some(False)` | `78812993479022593` (set) | `Toggle` only |

Every checkable menu item (`Threads Tab`, `Profile Tab`, `Preview Tab`, `Show All`, `Writer`, `Reviewer`) is mounted with the exact same `Role`, `EventMask`, and ancestor chain (`View` → `Scroll` `id: 19` → `Menu` overlay `id: 17` → window root `id: 2`).

In `uia.rs:768-774`, for any node with `EventKind::Press` set:
- `UIA_InvokePatternId` is `!T && true`, and
- `UIA_TogglePatternId` is `T` (where `T = toggled(a).is_some()`).

Because `!T || T` is always `true`, an enabled `nsh_base::MenuItem` can **never** expose zero UIA control patterns in `nsh-platform-windows`. Even without `EventKind::Press`, `checked: Some(...)` still yields `UIA_TogglePatternId => true`.

### Why `win2` observed zero patterns for `"Writer"`

1. **Duplicate UIA `Name` on a zero-pattern heading**: When `Writer` is selected, `ConversationHeader` (`examples/desktop-bot-app/nsh-app/src/features/conversation/ConversationScreen.tsx:226-228`) mounts `<Text role="header" accessibilityLevel={1}>{selectedBot()?.name ?? ""}</Text>` (`id: 294`).
   - `access.rs:309` maps `Role::Header` → `Control::Heading` → `UIA_TextControlTypeId` (`uia.rs:1264`, `LocalizedControlType = "heading"` at `access.rs:235`, `uia.rs:816`).
   - `access.rs:459-467` (`name_of`) returns `"Writer"` from `s.text` (`UIA_NamePropertyId`, `uia.rs:807`).
   - `uia.rs:768-790` returns `none()` for every pattern (**zero control patterns**).
2. **Heading precedes the `<Menu>` overlay in UIA tree order**:
   - `ConversationHeader` (`id: 294`) sits inside the main window layout (first child of window root `id: 2`).
   - When the `…` menu opens, `Core::sync_overlays` (`crates/nsh-core/src/core/overlay.rs:642-646`) emits `MountItem::Insert { parent: host, child: id, before: None }`, which `NshView::insert_before` (`crates/nsh-platform-windows/src/view.rs:711-718`) appends to the **end** of window root `id: 2`'s child list.
   - `Root_Impl::Navigate` (`uia.rs:578-590`) and `Element_Impl::Navigate` (`uia.rs:892-930`) walk `element_children` in child order (`access.rs:379-402`).
   - Consequently, in pre-order UIA traversal, `id: 294` (`Name = "Writer"`, `ControlType = Text`/`heading`, 0 patterns) always comes **before** `id: 636` (`Name = "Writer"`, `ControlType = MenuItem`, `TogglePattern`).
3. **Why other checkable items did not collide**:
   - `Show All` (`menu.showAll`) differs from the sidebar row and `BoardScreen` heading (`"All"`, `shell.all`, `ShellSidebar.tsx:134`, `BoardScreen.tsx:24`).
   - `Threads Tab`, `Profile Tab`, `Preview Tab` (`menu.*Tab`) differ from the Inspector tab buttons (`"Threads (Ctrl+Alt+1)"`, etc., `Inspector.tsx:128`).
   - Only a selected Bot entry (`desktop.ts:235`, `label: bot.name`) has the exact same UIA `Name` as an earlier zero-pattern heading.
   - (In `Shell.test.tsx:1236`, `app.accessibility("label:Writer")` did not collide only because NSH's headless `label:` selector matches `accessibility.label`, which `id: 294` leaves `None`, whereas Windows UIA `UIA_NamePropertyId` falls back to visible `Text` content at `access.rs:464-466`.)

---

## 4. Why No App-Side Workaround Is Implemented

- **Removing `checked` from menu items** would remove the check state (`MenuItemCheckbox` / `ToggleState`) for screen readers and macOS native menus, regressing accessibility to work around a Windows UIA provider bug.
- **Passing `role="menuitemradio"`** does not change Windows UIA patterns in NSH 0.8.1: `access.rs:316` still maps `Role::MenuItemRadio` to `Control::MenuItem`, `uia.rs:769-774` still suppresses `InvokePattern` and exposes only `TogglePattern`, and `uia.rs:776-785` does not include `Control::MenuItem` in `UIA_SelectionItemPatternId`.
- **Renaming Bot menu labels or `ConversationHeader`** would alter user-facing UI copy to dodge an unscoped `FindFirst(Name == ...)` query; UIA clients inspecting an open menu should filter by `ControlType == MenuItem` (or scope under the `Menu` container).

---

## 5. What a Quick Windows Run Should Confirm

On Windows (`win-ci` or `win2`) with `Writer` selected and the `…` menu open:

1. Query `FindAll(TreeScope_Descendants, Name == "Writer")` on the main window and print `ControlType`, `LocalizedControlType`, `RuntimeId`, and supported patterns for every match:
   - Match 0 should be `ControlType = Text` (`LocalizedControlType = "heading"`, `HeadingLevel = 1`) with 0 patterns (`ConversationHeader`).
   - Match 1 should be `ControlType = MenuItem` (descendant of `ControlType = Menu`) with `TogglePattern` (`ToggleState = On`), matching `Show All` (`ToggleState = Off`).
2. Confirm `TogglePattern.Toggle()` on the `ControlType = MenuItem` `"Writer"` element (or an unselected Bot such as `"Reviewer"`) activates the Bot item and closes the menu.
3. Once upstream NSH ships the `UIA_InvokePatternId` fix, re-verify that `InvokePattern.Invoke()` and `LegacyIAccessible.DoDefaultAction()` both activate checkable `MenuItem`s and close the menu.

---

## 6. Draft Upstream Issue for `longbridge/nsh` (Not Filed)

> **Status:** Draft only — do not treat as filed.

**Title:** `nsh-platform-windows`: checkable `MenuItem` exposes only `TogglePattern` (no `InvokePattern`, `LegacyIAccessible.DoDefaultAction` is a no-op)

**Body:**

### Environment
- NSH version: `0.8.1` (`98b97b1cca7ee1a316e22747458d11c112b44c47`)
- Backend: `nsh-platform-windows` (Windows 10 / 11)
- Component: `nsh/base` `Menu` + `MenuItem` with `checked={true | false}`

### Problem
On Windows, any enabled `nsh/base` `<MenuItem>` with `checked={false}` or `checked={true}`:
1. Exposes `UIA_MenuItemControlTypeId` and `TogglePattern`, but **does not expose `InvokePattern`** (`GetPatternProvider(UIA_InvokePatternId)` returns `E_FAIL`/empty).
2. Because `Element` does not implement `ILegacyIAccessibleProvider` and omits `IInvokeProvider`, Windows' synthesized `LegacyIAccessible` proxy treats `DoDefaultAction()` on checkable menu items as a no-op (returns `S_OK` without running `onSelect` or closing the menu).

Plain `<MenuItem>` items (where `checked` is omitted/`null`) expose `InvokePattern`, and both `InvokePattern.Invoke()` and `LegacyIAccessible.DoDefaultAction()` activate them normally.

This breaks UI Automation clients and MSAA/UIA bridges that expect every enabled `MenuItem` to support `InvokePattern` (or `LegacyIAccessible.DoDefaultAction`).

### Minimal Reproduction
```tsx
import { Menu, MenuItem } from "nsh/base";

<Menu trigger={<Button>Open</Button>}>
  <MenuItem accessibilityLabel="Plain Action" onSelect={() => console.log("plain")}>
    <Text>Plain Action</Text>
  </MenuItem>
  <MenuItem accessibilityLabel="Show All" checked={false} onSelect={() => console.log("show all")}>
    <Text>Show All</Text>
  </MenuItem>
</Menu>
```

Open the menu on Windows and inspect both `ControlType == MenuItem` elements via UIA (`Inspect.exe`, `Accessibility Insights`, or `IUIAutomation`):
- `Plain Action`: supports `InvokePattern`; `Invoke()` and `LegacyIAccessible.DoDefaultAction()` run `onSelect` and close the menu.
- `Show All`: supports `TogglePattern` only (`InvokePattern` is unavailable); `TogglePattern.Toggle()` runs `onSelect` and closes the menu, but `LegacyIAccessible.DoDefaultAction()` returns success without firing `onSelect` or closing the menu.

### Root Cause in `nsh-platform-windows`
1. `crates/nsh-base/src/menu.rs:3097-3110` sets `role = MenuItemCheckbox` and `accessibility_state.checked = Some(Checked::True | False)` when `checked` is `Some(bool)`, and unconditionally attaches `.on_press(...)` (`menu.rs:3156`).
2. `crates/nsh-platform-windows/src/access.rs:316` maps `Menuitem | MenuItemCheckbox | MenuItemRadio => Control::MenuItem`, and `access.rs:346-348` returns `Some(Checked::...)` from `toggled(a)`.
3. `crates/nsh-platform-windows/src/access/uia.rs:768-774` gates `UIA_InvokePatternId` on `toggled(a).is_none()`:
   ```rust
   UIA_InvokePatternId => {
       toggled(a).is_none()
           && (s.events.contains(nsh_core::EventKind::Press)
               || a.actions.iter().any(|x| &*x.name == "activate"))
   }
   UIA_TogglePatternId => toggled(a).is_some(),
   ```
   Yet `IInvokeProvider::Invoke()` (`uia.rs:1010-1019`) and `IToggleProvider::Toggle()` (`uia.rs:1104-1111`) both call the exact same `super::activate(&t.surface, &t.view)` (`access.rs:869-904`).
4. `Element` (`uia.rs:653-664`) does not implement `ILegacyIAccessibleProvider`, so Windows' UIA-to-MSAA bridge relies on `IInvokeProvider` for `DoDefaultAction()` on `UIA_MenuItemControlTypeId` controls.

### Expected Behavior & Suggested Fix
Per Microsoft's *UI Automation Support for the MenuItem Control Type* specification, `MenuItem` is an explicit exception to the `Invoke` vs. `Toggle` exclusivity rule: checkable menu items that support `TogglePattern` should also support `InvokePattern` so clients can invoke any enabled menu item consistently.

In `crates/nsh-platform-windows/src/access/uia.rs:769-773`:
```rust
UIA_InvokePatternId => {
    (toggled(a).is_none() || control == Control::MenuItem)
        && (s.events.contains(nsh_core::EventKind::Press)
            || a.actions.iter().any(|x| &*x.name == "activate"))
}
```
This keeps `CheckBox`, `Switch`, and toggle `Button` strictly on `TogglePattern`, exposes both `InvokePattern` and `TogglePattern` on checkable `MenuItem`s (`MenuItemCheckbox` and `MenuItemRadio`), and lets Windows' `LegacyIAccessible.DoDefaultAction` bridge invoke checkable menu items through `IInvokeProvider`. (Optionally, implementing `ILegacyIAccessibleProvider` directly on `Element` would also cover `DoDefaultAction` for non-menu toggle controls.)
