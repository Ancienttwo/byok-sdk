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

<!-- BEGIN ARCHCONTEXT AGENT CONTEXT id="capability.desktop.desktop-bot-app" rendererVersion="archcontext.agent-context-renderer/v2" outputDigest="sha256:7061f8a0681e44db67fa15e8b37257728874190745723b9da0ee67a535d9e420" -->
# Agent Context: Desktop Bot app

- id: `capability.desktop.desktop-bot-app`
- kind: `capability`
- summary: The private desktop reference app that SaaS teams fork: a native NSH shell that supervises a BYOK Host child process and talks to it over a versioned stdio bridge.
- source.include: `examples/desktop-bot-app/**`
- extensions.lspProfile: `typescript-lsp`
- extensions.verification: `bun run --filter @byok-sdk/example-desktop-bot-app typecheck`, `bun run --filter @byok-sdk/example-desktop-bot-app test`, `node examples/desktop-bot-app/scripts/nsh.test.mjs`
- extensions digest: sha256:90abf59bd044fd0743982b2a7979d922febba95502e4078febd4711f92510bab
<!-- END ARCHCONTEXT AGENT CONTEXT id="capability.desktop.desktop-bot-app" -->
