# @byok-sdk/ui-runtime

React-free deterministic projection from BYOK typed activity tails to a
host-facing Live Activity Timeline view model. It owns no network,
authentication, persistence, redaction, or presentation behavior.

```ts
import { replayTimeline } from '@byok-sdk/ui-runtime';

const snapshot = replayTimeline(activityTail);
```

Apache-2.0 licensed. Node.js 24.22.3 or newer.

Runtime dependencies and size budgets: [entry dependency contract](../../README.md#entry-dependencies).
