`store-v1.sqlite` was created by `HostStore` at `b22d1223c` using `saveBot`, `recordInput`, `bindInput`, `recordTurn`, and `markRetained` to seed two Bots and an already retained transcript.

`store-v2.sqlite` was created by `HostStore` at `fa287bc6d` with Node 24.22.1 and the script below. It seeds two Bots, one with toolsets and one archived. The transcript has a retained Turn, a clear, a failed Turn and an unbound input. `close()` left no `-wal` or `-shm` file. SHA-256: `bd1945aa9da1a4b4b6eb1b12009e280ed8b5259adeb4040811e2281c3e0e400f`.

Run it from `examples/desktop-bot-app` at that commit, with the built workspace packages: `node seed.mjs store-v2.sqlite`.

```js
import { HostStore } from './src/host/store/store.ts';

let at = 1000;
const store = HostStore.open(process.argv[2], () => at++);
const bot = (id, name, extra) => ({ id, name, role: `${name} role`, persona: `${name} persona`, model: 'pi', ...extra });
const turn = (id, botId, conclusion) => ({
  id, root: id, botId, owner: botId, source: 'user', request: `request ${id}`, hop: 0, status: conclusion ?? 'processing',
  ...(conclusion ? { conclusion } : {}),
});
store.saveBot(bot('writer', 'Writer', { toolsets: ['notes', 'calendar'] }), () => {});
store.saveBot(bot('critic', 'Critic'), () => {});
store.recordInput('input-1', 'writer', 'first question');
store.bindInput('input-1', 'turn-1');
store.recordTurn(turn('turn-1', 'writer', 'succeeded'), { taskId: 'task-1', text: 'first answer' });
store.markRetained('turn-1');
store.recordClear('clear-1', 'writer');
store.recordInput('input-2', 'writer', 'second question');
store.bindInput('input-2', 'turn-2');
store.recordTurn(turn('turn-2', 'writer', 'failed'));
store.recordInput('input-3', 'critic', 'unbound question');
store.archiveBot('critic');
store.close();
```

The v3-to-v7 tests in `../../k8/conversation.test.ts` build schema 3 from fixed SQL and seed an existing widget. The v3 step adds the widget action binding table, the v4 step adds the dreaming column of a Bot, the v5 step adds the reports table and its counter, and the v6 step adds the `effect_shots` table of external-operation screenshots (ADR-058 D8). `../../reports/reports.test.ts` checks the v5 step on its own: it removes exactly what that step adds from a current store and reopens it; `../../effects/effects.test.ts` checks the v6 step from v6. The v1 and v2 SQLite fixtures retain their original bytes.
