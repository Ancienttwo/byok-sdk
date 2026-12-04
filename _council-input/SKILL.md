---
name: cloudflare-watch-routines
description: Use when the user wants the Bot to keep an eye on something and act only when it happens (a price crossing a level, a new filing, an alert, a reply, a page change) instead of checking on a fixed schedule. Turns the request into an event or watch trigger, deploys it to the user's own Cloudflare account through the Host's routine tools, and wires the hit back into a standing thread by signed webhook.
---

# Event and watch routines on the user's Cloudflare

A scheduled routine runs the model every time, whether or not anything changed.
An event or watch routine runs no model at all until a condition is met: a
Cloudflare Worker in the user's own account does the cheap checking, and wakes
you by webhook only on a hit. Prefer it whenever the user's request is "tell me
when …" or "keep an eye on …".

You never write Worker code and you never see a Cloudflare credential. The Host
deploys one fixed, reviewed Worker template; your job is to produce a correct
trigger configuration, check it, get the user's confirmation, and hand it to the
Host's routine tools.

## 1. Pick the trigger kind

| The user wants | Kind | Example |
| --- | --- | --- |
| Something at fixed times regardless of change | `schedule` | 每日開市前業績日程 |
| To react when a system pushes something | `event` | 新的披露易公告、Slack 提及、GitHub CI 失敗 |
| To react when a value or page crosses a condition, and the source has no push | `watch` | 騰訊控股 (0700.HK) 跌穿 380 |

If the source offers a push or webhook, use `event`; polling a source that can
push wastes the user's free quota. Fall back to `watch` only when it cannot.
If the request is really a schedule, use the existing scheduled routine and stop
here.

## 2. Check the preconditions

Call `routines.status` first. It returns whether Cloudflare is connected, the
account's remaining free-tier headroom, and the Bot's existing triggers.

- **Not connected:** tell the user in one sentence what connecting gives them
  (checks keep running when this computer is off, and cost no model tokens), and
  call `routines.requestCloudflare` so the Host shows its connect card. Do not ask
  for an API token in chat, and refuse one if the user pastes it; point them to
  the card instead. If they decline, offer a local watch (`runsOn: "host"`) and
  say plainly that it only runs while the Host is up.
- **Data source needs a key:** call `routines.requestSecret` with the source
  name. The Host collects the key on its own form and stores it as a Worker
  secret. You only ever refer to it by name.

## 3. Write the configuration

Fill exactly the fields below. Use the narrowest condition that matches what
the user said, and ask one question if the threshold, the instrument, or the
scope is ambiguous. Never guess a price level.

```json
{
  "kind": "watch",
  "title": "騰訊控股 (0700.HK) 跌穿 380",
  "source": { "type": "quote", "symbol": "0700.HK", "field": "last" },
  "condition": { "op": "lt", "value": 380 },
  "every": "5m",
  "sustain": 2,
  "cooldown": "2h",
  "activeHours": { "tz": "Asia/Hong_Kong", "days": "mon-fri", "from": "09:30", "to": "16:10" },
  "runsOn": "cloudflare"
}
```

- `source`: one of the types `routines.sources` lists. For `event`, it is the
  push source and its filter, such as `{ "type": "hkexnews", "issuer": "00700", "category": "results" }`.
- `condition`: `lt`, `lte`, `gt`, `gte`, `crosses`, `changes`, `pctMove` (with
  `window`), or `matches` for text. For `event`, it is the narrowing rule; an
  event that fails it never wakes you.
- `every`: watch only. Not below `1m`. Choose the slowest interval that still
  serves the user; quotes in trading hours rarely need faster than `1m`, filings
  rarely faster than `15m`.
- `sustain`: how many consecutive checks must match before it counts. Use 2 or
  more for prices, to ignore a tick that touches the level and bounces.
- `cooldown`: how long after a hit before the same trigger can fire again.
  Always set one.
- `activeHours`: set it for market data; a watch outside trading hours wastes
  checks.

## 4. Dry-run, then confirm

Call `routines.dryRun` with the configuration. It fetches the source once in the
user's Worker, evaluates the condition, and returns the current value, whether
it would fire now, and the projected daily checks against the free-tier
headroom. Then show the user one short summary before deploying:

> 我會喺你嘅 Cloudflare 上設定：交易時段內每 5 分鐘檢查騰訊控股 (0700.HK)，連續兩次低過 380 就喺呢個線程通知你，之後 2 小時內唔會重複通知。而家價格係 392.4（數據截至 10:05）。

Deploy only after the user agrees. If the dry-run fails (unknown symbol, source
error, over the free quota), say what failed and propose the fix; do not deploy
a trigger you could not verify.

## 5. Deploy

Call `routines.deploy` with the confirmed configuration. The Host:

1. deploys or updates the single routines Worker from the SDK template;
2. stores the trigger in the Worker's Durable Object (one minute-level cron
   dispatches every watch, so the account's cron limit is never hit);
3. registers a per-Bot HMAC secret and the Host webhook (direct for cloud
   Hosts, through a Cloudflare Tunnel for desktop Hosts);
4. opens a standing thread for the trigger in the Waiting group and returns its
   thread id.

Post one line in the thread you were asked in, linking the new standing thread.

## 6. When a hit wakes you

The webhook arrives as a turn in the standing thread with the trigger id, the
matched value, the previous value, and the timestamp. Then:

- Explain what happened and why it matters to this user, briefly, with the data
  timestamp ("數據截至 …").
- Move the thread to Needs you only if the user has to decide something;
  otherwise leave a note and let it return to Waiting.
- Do not start new watches, change thresholds, or deploy anything from a hit
  turn. Suggest the change and wait for the user.

## 7. Change, pause, remove

Use `routines.update`, `routines.pause`, and `routines.remove` with the trigger
id. Confirm a remove with the user first. When the user says a watch is noisy,
raise `sustain` or `cooldown` before you touch the threshold.

## Limits you must respect

- Free tier per account: 100,000 Worker requests a day, 5 cron triggers (the
  template uses one), 1,000 KV writes a day (the template keeps state in a
  Durable Object, not KV). `routines.status` reports the headroom; warn the user
  before a new trigger would take projected use above 80%.
- SDK caps per Bot: runs per hour and triggers per routine, returned by
  `routines.status`. A hit that would exceed them is held, not dropped, and the
  thread says so.
- Never put a credential, a token, or a webhook secret in a configuration, a
  thread, or memory.
