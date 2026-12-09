<!-- BEGIN ARCHITECTURE CONTRACT -->
## Architecture Contract

- Functional block: `packages`
- Capability ID: `root`
- Matched prefix: `packages`
- Architecture domain: `sdk`
- Architecture capability: `sdk-root`
- Architecture module: `docs/architecture/sdk-architecture.md`
- Module responsibility: Keep this block aligned with the local boundary described by surrounding human-owned context.
- Entrypoints: `packages`
- Allowed dependencies: Follow root `AGENTS.md` / `CLAUDE.md` and this local contract.
- Forbidden dependencies: Do not cross sibling app/service/package boundaries without an architecture snapshot or explicit plan.
- Runtime path: `packages`
- LSP/tooling profile: `typescript-lsp`
- Verification: Use root required checks plus local commands recorded in this capability contract.
- Semantic diagram source: `docs/architecture/sdk-architecture.md`

## Active Workstreams

- `tasks/workstreams/root/20260904-sdk-root.md`
  - status: completed
  - current_slice: complete
  - source_plan: (none)
- `tasks/workstreams/root/20260905-sdk-root.md`
  - status: acceptance
  - current_slice: T7 exact AgentRef reliability identities, then replacement acceptance
  - source_plan: plans/plan-20260905-0124-issues-135-144-reliability.md

## Current Session Projection

- Durable progress lives under `tasks/workstreams/root`.
- `tasks/current.md` is the ignored local derived status read model; it is not a live lock or task source.
- `tasks/todos.md` is the deferred-goal ledger; current execution slices stay in the active plan's `## Task Breakdown`.
<!-- END ARCHITECTURE CONTRACT -->

<!-- BEGIN ARCHCONTEXT AGENT CONTEXT id="capability.sdk.sdk-root" rendererVersion="archcontext.agent-context-renderer/v2" outputDigest="sha256:caafe642fa8e7b94a53c605e9dd18f597952976596c6593d6443a2219c2eb12b" -->
# Agent Context: SDK Root

- id: `capability.sdk.sdk-root`
- kind: `capability`
- summary: Owns the BYOK SDK workspace packages: the wire and store contracts, the coordination kernel, the Host compositions, the device daemon, key custody, the Durable Object host and the private conformance suites.
- source.include: `packages/**`
- extensions.lspProfile: `typescript-lsp`
- extensions.verification: `bun run build`, `bun run typecheck`, `bun run test`, `bun run check:api-surface`, `bun run check:version-authority`
- extensions digest: sha256:0c0b3fec6f00061193cb42490ba9b5b22e44d691077ebe69ef7b1e557d926885
<!-- END ARCHCONTEXT AGENT CONTEXT id="capability.sdk.sdk-root" -->
