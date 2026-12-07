# Host upgrade to the next MINOR

This checklist starts after 0.49.0. Hosts on an earlier release first follow the
[0.49.0 checklist](host-upgrade-0.49.0.md) and its predecessors.

## Linux x64 AppImage (#2844)

- Replace the previous AppImage with the new x64 download. It bundles the Type 2 runtime's libraries and uses the host packages listed in `SYSTEM-REQUIREMENTS.txt`.
- For a mounted launch, install Ubuntu's `fuse3` package for `fusermount3` and make `/dev/fuse` available. For environments without FUSE, launch the AppImage with `--appimage-extract-and-run`.

## OAR 0.146.0 (#2853)

- Update agy to 1.5.25 or later (`agy update`) and Grok to 1.0.104 or later on every device. Older CLIs are refused at detection with `version_unsupported`, and `Daemon.status()` names the upgrade command.
- Codex model listings may now report a different `defaultEffort` for a model when the device's Codex configuration sets `model_reasoning_effort`. A Host that shows the default effort shows the device's configured value.
