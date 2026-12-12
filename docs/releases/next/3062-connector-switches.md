## Desktop connector switches act by themselves (#3062)

Manifest entry `desktop-connector-switches` covers the Host store schema 17, bridge 31, and reserved Outlook MCP toolset changes for autonomous Bot connector switches (ADR-0087).

- **Host store schema 17.** Folded into unreleased schema 17 (no version bump): `notion_saves` and `cli_artifact_saves` each add `rev INTEGER NOT NULL CHECK (rev >= 1)`, and `notion_account` keeps the app language from the last Notion sign-in. Pre-release schema 17 stores created before this change need **Start fresh** under ADR-057 D9.
- **Bridge version 31.** Folded into unreleased `BRIDGE_VERSION = 31` (`EXPECTED_BRIDGE_VERSION = 31`): adds `onedrive.pending`, adds `rev` to `NotionSaved` and `CliSavedArtifact` (`notion.saved`, `feishu.saved`, `dingtalk.saved`, `feishu.save`, `dingtalk.save`), requires `rev` on `feishu.save` / `dingtalk.save`, and moves Notion's `locale` from `notion.save` to a required `notion.connect` parameter. Package the desktop Host and shell together.
- **Outlook Bot toolset (`byok-desktop-outlook`).** Registers the Host-reserved MCP toolset with `outlook_agenda` (`read`/`allow`) and `outlook_create_draft` (`write`/`allow`, drafts only). No user or product toolset may claim `byok-desktop-outlook`.
