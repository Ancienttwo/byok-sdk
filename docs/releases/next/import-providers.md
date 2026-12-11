## Desktop provider import (ADR-0071)

- **`keys.sources` (main method).** The shell runs a custody child with `{ "op": "sources" }`; it answers `{ ccSwitch: CcSwitchProvider[] | null }` without any key. A fork that ships its own byok-shell must route `keys.sources` like `keys.list`.
- **`keys.submit` `import` change.** `{ op: 'import', configuration, source: { app: 'claude' | 'codex', id } }`: custody reads the key from cc-switch by id and stores it only when `configuration.base_url` has the same host as the cc-switch provider (`import_host_mismatch` otherwise).
- **`keys.magpie` (Host method).** Answers Magpie's local gateway (`running` with its chat models, `not_running`, `not_installed`). Remote bridges deny it with the other key methods.
