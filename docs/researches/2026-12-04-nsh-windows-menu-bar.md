# NSH 2964346 on Windows: hiding the Win32 menu bar while every shortcut keeps matching

Issue: #2704 (Owner decision 4 in #2694). App: `examples/desktop-bot-app/nsh-app`. Pinned NSH: `2964346`
(`/root/.cargo/git/checkouts/nsh-9218b667fc8c8325/2964346`). Paths below are relative to that checkout.

## Question

The nsh app sets one application menu (`src/desktop.ts` `buildApplicationMenuItems`). On Windows the pinned NSH shows
it as a Win32 menu bar under the system title bar, which duplicates the sidebar's `…` button. Can the bar go while
every shortcut (Ctrl+N, Ctrl+, , Ctrl+E, Ctrl+Alt+I, Ctrl+Q, Ctrl+W, Escape …) keeps working?

## What the pinned NSH does (native Windows backend, `crates/nsh-platform-windows`)

- The application menu is stored on the surface whatever shows: `DesktopCommand::SetMenu` keeps the items and then
  calls `show_menu_bar` (`src/chrome.rs:440-442`).
- `show_menu_bar` attaches the bar only when the window's caption is the system's: `let shown = menu.filter(|_|
  !custom_caption(hwnd) && !is_full_screen(hwnd))`, then `SetMenu(hwnd, bar)` with `None` otherwise
  (`src/chrome.rs:2272-2292`; module doc `src/chrome.rs:21-26`: "the menu bar (`SetMenu`, not shown while the title
  bar is hidden)").
- `custom_caption` is a hidden title bar or no frame (`src/chrome.rs:283`, `src/shell.rs:148-150`:
  `self.frameless() || self.title_bar.style == TitleBarStyle::Hidden`).
- Changing `titleBar` re-runs it: `shell::sync` sees `b.title_bar != after.title_bar` (`src/shell.rs:586`) and calls
  `chrome::frame_changed` (`src/shell.rs:594`), which calls `show_menu_bar` for the main window (`src/chrome.rs:361-375`)
  and reports the hidden title bar's area (`src/chrome.rs:330-355`: 32 pt tall unless the app gives a height, three
  46 pt caption buttons at the right).
- Shortcut matching reads the stored menu, not the bar: `shortcut` takes `surface.chrome.menu` and
  `MenuItem::find_shortcut(items, &pressed)` (`src/chrome.rs:2526-2556`), and the key path calls it for every key
  down after `nsh/keymap` bindings (`src/input.rs:1372`, `src/input.rs:1384`). So with the title bar hidden every
  item's shortcut still fires, including the roles' (`Close` is `Ctrl+W`, `crates/nsh-core/src/desktop.rs:767`).
- `Menu.setMenuBar("autoHide")` is ignored here: `DesktopCommand::SetMenuBar(_) => {}` with the comment "The Win32
  menu bar always shows." (`src/chrome.rs:444-445`). It only works in the GPUI backend.

## Options

1. **Hidden title bar (chosen).** `titleBar: { style: "hidden" }` on Windows only. Supported and documented
   (`website/modules/nsh-desktop.md:673-781`, "A title bar of your own"; Windows area row at `:774`). NSH draws the
   caption buttons in Windows 11's style; the app draws a row that moves the window. `nsh/base` ships that row:
   `TitleBar` (`crates/nsh-base/src/title_bar.rs:51-83`: at least `titleBar().height` tall, padded clear of the
   caption buttons, `window_drag(true)`). Every shortcut keeps matching (above).
2. **No application menu on Windows, shortcuts through `keymap.bind`.** What `website/modules/nsh-desktop.md:875`
   suggests for apps without a menu bar. Rejected: `keymap.bind` refuses Ctrl+Q on Windows as reserved
   (`crates/nsh-core/src/keymap.rs:434-447`, `website/modules/nsh.md:3346`), and nothing else quits on Ctrl+Q there
   (the standalone window's own keys are F11 only, `src/app.rs:827`; Ctrl+Q reaches `ask_quit` only through the menu
   item). Ctrl+W would also have to be re-implemented, as it is the Close role's.
3. **Auto-hidden bar** (`Menu.setMenuBar("autoHide")`). Not available on the native Windows backend (above).

## What changed in the app

- `src/desktop.ts` `mainWindowChrome(os)` returns `{ titleBar: { style: "hidden" } }` on Windows and `{}` elsewhere;
  `installDesktopShell` sets it with the backdrop before the first window opens. The application menu stays set on
  every platform, so the shortcut table and menu builder stay one.
- `src/ui/TitleBar.tsx` `WindowTitleBar` wraps `nsh/base` `TitleBar`; `App.tsx` renders it while
  `drawsOwnTitleBar()` (Windows), showing the window title.
- Tests (`src/features/shell/Shell.test.tsx`): `mainWindowChrome` per OS; the title row only on Windows; the `…`
  menu lists the application menu's commands in order with their Windows shortcut labels and leaves out only the
  platform roles; Ctrl+N, Ctrl+, , Ctrl+E, Ctrl+Alt+I, Ctrl+Shift+K and Ctrl+2 reach their store commands on
  platform `windows`.

## What a Windows run must confirm

Headless tests do not run the Win32 backend (`titleBar()` reads 0 there and no `SetMenu` happens). A manual or
Windows CI check (`nsh run --target windows` or a packaged build, Windows 11 22H2+ and Windows 10):

1. No menu bar under the caption at launch, after a language change (`SetMenuLabels`, `src/chrome.rs:446-452`),
   after maximize / restore and after leaving full screen (F11).
2. Ctrl+N, Ctrl+, , Ctrl+E, Ctrl+Shift+K, Ctrl+Alt+I, Ctrl+Alt+1..3, Ctrl+1..9, Ctrl+F, Ctrl+Shift+R, Escape (Stop
   Turn while a turn runs), Ctrl+W (hides to the tray) and Ctrl+Q (quits) work with the focus in the message input
   and outside it.
3. The title row: dragging moves the window, a double click maximizes, a right click opens the window menu; the
   caption buttons sit at the right with their hover colors, snap layouts on the maximize button; nothing of the
   sidebar or the main pane sits under them; the title text follows the route; light and dark.
4. Alt alone and F10 open no menu bar (Windows may open the window menu instead); Tab reaches the sidebar `…`.
5. The first frame shows no system title bar or menu bar flash before the hidden title bar applies.

## What upstream NSH could add

Nothing is required. Two things would let the app keep the system title bar instead: honouring
`Menu.setMenuBar("autoHide")` in the native Windows backend (today `src/chrome.rs:444-445` drops it), or a
per-platform `window.titleBar` in `nsh.json` so the first frame never needs a runtime `set`.
