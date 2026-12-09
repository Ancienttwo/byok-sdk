# Functional Block Agent Context

Keep this file focused on the local contract for this primary functional block.

<!-- BEGIN CAPABILITY CONTEXT -->
## Capability Context

- Capability ID: `desktop-desktop-bot-app`
- Domain: `desktop`
- Name: `desktop-bot-app`
- Primary prefix: `examples/desktop-bot-app`
- Architecture module: `docs/architecture/modules/desktop/desktop-bot-app.md`

## Positioning

The private desktop reference app that SaaS teams fork: a native NSH shell that supervises a BYOK Host child process and talks to it over a versioned stdio bridge.

## Source Map

- Primary prefix: `examples/desktop-bot-app` (entrypoint)
- Architecture module: `docs/architecture/modules/desktop/desktop-bot-app.md` (design-source)

## Refresh Hints

- `bun run --filter @byok-sdk/example-desktop-bot-app typecheck`
- `bun run --filter @byok-sdk/example-desktop-bot-app test`
- `node examples/desktop-bot-app/scripts/nsh.test.mjs`
<!-- END CAPABILITY CONTEXT -->
