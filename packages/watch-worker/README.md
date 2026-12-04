# @byok-sdk/watch-worker

Cloudflare Worker template for numeric watches, deployed into the end user's
own Cloudflare account. The root entry builds the Worker (`createWatchWorker`)
and its `WatchHub` Durable Object, which schedules checks with Durable Object
alarms and keeps hits in the fixed `watch-inbox.v1` inbox; `./inbox` is the
Host's outbound inbox reader and `./custody` holds the Cloudflare API
operations the custody role process runs. The design is
[ADR-059](../../docs/adr/ADR-059-watch-triggers.md).

MIT licensed. Node.js 24.22.3 or newer.

Runtime dependencies and size budgets: [entry dependency contract](../../README.md#entry-dependencies).
