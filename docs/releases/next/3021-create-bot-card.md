## Desktop bridge version 31 (#3019, #3021)

Manifest entry `desktop-bridge-v31` covers the desktop bridge changes for Bot creation cards and explicit create-time autonomy.

- **Bridge version 31.** Package the desktop Host and shell together at `BRIDGE_VERSION = 31` (`EXPECTED_BRIDGE_VERSION = 31`); mismatched versions fail closed at `hello`.
- **`bot.save` autonomy on create (#3019).** Creating a new Bot via `bot.save` now requires `autonomy: 'auto' | 'observe'` and applies it via K8 `setBotAutonomy` in the same command; omitting `autonomy` on create fails closed with `invalid_params`, while omitting it on an edit keeps the Bot's stored autonomy unchanged.
- **`CardSubject` `'bot'` variant (#3021).** `conversation.view` cards can now carry `subject.kind === 'bot'` (`{ kind: 'bot', name, role, persona, model: { id, label }, tools: { id, label }[], skills: { id, label }[], autonomy }`) for `create_bot` confirmation cards.
- **`shell.openVoiceSettings` (voice input, ADR-0073).** A new renderer → shell method in the same bridge version, with no params and a null result: the shell opens the system settings page where the person allows voice input (macOS Privacy & Security, Windows Settings › Privacy › Speech). The Host never sees it. A fork that copies the desktop shell gets it with `byok-nsh-adapter`.
