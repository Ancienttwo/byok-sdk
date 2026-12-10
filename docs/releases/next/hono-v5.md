## Hono 5 for @byok-sdk/server and @byok-sdk/cloud

Manifest entry `hono-v5` covers the Hono 5 dependency of `@byok-sdk/server` and `@byok-sdk/cloud`.

- **What changed.** Both packages depend on `hono ^5.0.0` (Node >= 22.12, ESM only). `server.hono` from `createByokServer` is a Hono 5 app.
- **Who must act.** A Host that mounts `server.hono` into its own Hono app (`app.route(...)`, `app.mount(...)`), or passes Hono types between its code and these packages, bumps its own `hono` to `^5.0.0` and follows the [Hono 5 migration guide](https://hono.dev/docs/guides/migrating-to-v5). The change most Hosts hit is that `c.req.json()` now returns `unknown`: give it a type parameter, as in `c.req.json<{ approvalId?: string }>()`. A Host that only calls `server.hono.fetch` (for example through `@hono/node-server`, whose `^2.1.6` already accepts Hono 5) needs no change.
- **Unchanged.** No store, bridge, wire or config format changes.
