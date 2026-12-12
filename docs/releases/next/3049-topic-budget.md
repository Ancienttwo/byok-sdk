## Per-topic token budgets (#3049)

Manifest entry `topic-budget` (ADR-0085). Root budgets in `@byok-sdk/bot-collaboration` count tokens only.

- `RootBudgetPolicy` and the ledger `Budget` record `spentTokens`; `rootBudgetSpent`, `rootBudgetExhausted`, `reserveRootBudget`, `releaseRootBudget` and `settleRootBudget` work in tokens. A Host that set a duration or cost cap sets a token cap instead.
- `BotCollaboration.setRootLimit(root, policy | null)` sets or clears a per-root override; `rootBudgetOverride` and `effectiveRootBudget` read it. `input` and `forward` accept `target.rootBudget`.
- `ExecutionUsageFact` carries the run's token usage; `flushThreadReports`, `mailboxDue`, `MailboxTurnState` and `reportCardDecisions` carry it into thread reports.
- `ThreadErrorCode` adds `budget_exhausted`: new work under a root at 100% of its budget is refused. Show it to the person.
- Formats stay at the unreleased 0.53.0 numbers (K8 11, hosted 10, switch 6, desktop Host store 17, bridge 31); start fresh stores, nothing is migrated.
