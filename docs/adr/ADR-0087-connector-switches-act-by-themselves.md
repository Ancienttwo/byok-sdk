---
schemaVersion: archcontext.adr/v1
title: Connector switches act by themselves
decidedAt: 2026-12-12
appliesTo:
  - capability.desktop.desktop-bot-app
---

# ADR-0087 Connector switches act by themselves

[Issue #3062](https://github.com/aimpact-inc/byok-sdk/issues/3062) · Extends [ADR-0075](./ADR-0075-google-connectors.md), [ADR-0076](./ADR-0076-remote-mcp-oauth.md), [ADR-0077](./ADR-0077-desktop-feishu-dingtalk-cli-connectors.md), and [ADR-0078](./ADR-0078-microsoft-365-connectors.md)

## Owner rule

A Bot's connector switch in **Bot settings › Tools** has one meaning across every connector: **on** lets the Bot use that connector by itself; **off** keeps that connector manual for the owner. Google Drive already followed this rule through `drive.pending` and renderer PDF auto-save. This decision extends the same rule to OneDrive, Notion, Feishu, DingTalk, and Outlook.

## D1 · OneDrive report auto-save

The renderer builds report print PDFs, so the Host only lists what is pending:

- Bridge method `onedrive.pending` (params none → `{ botId, key }[]`, folded into unreleased bridge version 31) mirrors `drive.pending`.
- `HostStore.oneDrivePending()` selects reports of unarchived Bots whose `onedrive` switch is on and whose newest `rev` is not recorded in `artifact_saves` under `service = 'onedrive'` and `kind = 'report_pdf'`, oldest first.
- `OneDriveArtifacts.pending()` returns `[]` whenever Microsoft is not connected or lacks the OneDrive grant.

## D2 · Host-side report auto-save for Notion, Feishu, and DingTalk

Notion already builds page content from stored reports, and `reportMarkdown` (`src/widgets/report-markdown.ts`) builds Markdown directly from stored reports for Feishu and DingTalk without the renderer.

- **Revision tracking (store schema 17).** Folded into unreleased Host store schema 17 (no version bump; start-fresh applies to older schemas under [ADR-0057 D9](./ADR-0057-bot-threads.md)):
  - `notion_saves` adds `rev INTEGER NOT NULL CHECK (rev >= 1)`.
  - `notion_account` keeps the app language sent with the last `notion.connect` (`{ locale: 'en' | 'zh' }`), which names the root page ("<Product> 作品" or "<Product> Artifacts"); `notion.save` takes no locale, so a save the Host starts by itself names it the same way.
  - `cli_artifact_saves` adds `rev INTEGER NOT NULL CHECK (rev >= 1)`.
  - Every manual and automatic save writes `rev`.
  - `notion.saved` (`NotionSaved.rev`) and `feishu.saved` / `dingtalk.saved` (`CliSavedArtifact.rev`, also returned from `feishu.save` / `dingtalk.save`) return the saved `rev` so the app's checkmark survives restarts. `CliSaveParams` requires `rev`: the caller states which revision it saves.
- **Shared copy identity.** Automatic CLI saves use `artifactId = "${botId}/${key}"`, `format = 'markdown'`, and the report root's `title` from `reportMarkdown`, matching the renderer's manual saves so manual and automatic saves update the same remote document.
- **Pending rules.** A report is pending for a service when its Bot is unarchived, that Bot's switch for the service is on, and the newest report `rev` is not saved there (for CLI connectors, scoped to the currently connected account while connected). Web page artifacts (`g<n>`, [ADR-0070](./ADR-0070-web-page-artifacts-mcp-apps.md)) stay manual; only reports auto-save.
- **Serial Host queues.** Each of Notion, Feishu, and DingTalk has one serial Host auto-save queue. Queues trigger when a report is accepted, patched, or block-retried, when a connection becomes connected, when a Bot switch turns on (`bot.setConnector`), and once after Host composition to catch up pending reports after a restart. A report whose save fails is logged without local paths, tokens, or raw provider errors and is skipped until its `rev` changes or the Host restarts (no retry loop or backoff). Host shutdown aborts all queues and drains them before closing connectors and the store.

## D3 · Outlook Bot tools (drafts only)

Outlook exposes a Host-reserved stdio MCP toolset `byok-desktop-outlook` (argv command `byok-desktop-outlook-mcp`, task-assertion audience `byok-desktop-outlook`), following the same Host-reserved loopback pattern as widgets and pages (`src/host/pages/{protocol,mcp-server,service}.ts`). Its ID is reserved against user and product toolsets and required on Bot templates.

- **`outlook_create_draft` (`write` / `allow`).** Input `{ to?: string[] (emails, ≤20), subject (≤200 chars), body (Markdown, ≤32 KiB UTF-8) }`. Converts Markdown into simple escaped HTML (escaping raw HTML and permitting only `https:`, `http:`, and `mailto:` links), calls `Outlook.createDraft` (`POST /me/messages`), and returns `{ webLink }` when Microsoft Graph gives one (or `{}` otherwise). It never sends mail; the owner reviews and sends from Outlook.
- **`outlook_agenda` (`read` / `allow`).** Input `{ from, to }` (ISO-8601 dates or datetimes with offset, `from < to`, span ≤31 days). Calls `Outlook.agenda` (`GET /me/calendarView`) and returns `{ events }`.
- **Per-call gating.** Every call verifies the single-use Host MCP task assertion and active task attempt, resolves the calling Bot through `callerOf(taskId, agentRef)`, and checks both gates before touching Microsoft Graph:
  1. The calling Bot must be unarchived with its `outlook` switch on; otherwise the tool refuses with `connector_off`.
  2. Microsoft must be connected with the Outlook grant (`Mail.ReadWrite`, `Calendars.Read`); otherwise (including an expired grant) the tool refuses with `outlook_not_connected`.
