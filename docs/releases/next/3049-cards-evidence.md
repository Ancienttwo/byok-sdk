## Decision card undoability, expiry, and thread resolution evidence (#3049)

Manifest entry `cards-evidence-v4` folds decision-card undoability/expiry and required thread resolution evidence (ADR-0082) into the unreleased `0.53.0` format bumps (`bot-turn-outcome.v4`, K8 ledger format 11, hosted store 10, switch export 6, desktop bridge 31). No format version is bumped again and no migration is provided.

- **Protocol (`@byok-sdk/protocol`).**
  - `AskUserAction` (`single_choice`) now requires `undoable: boolean` and accepts optional `expires?: { minutes: number; default: string }` (`5..10080` integer minutes; `expires.default` must match an `options[].id`, enforced by `default-not-option`). Update any caller or test fixture constructing a `single_choice` `ask_user` outcome to include `undoable`.
  - `ResolveThreadAction` now requires `evidence: readonly ResolveThreadEvidence[]` (`1..8` items of `{ kind: 'link' | 'diff' | 'test' | 'file', ref: string (<=512), note?: string (<=200) }`). Update any caller or fixture emitting `resolve_thread` to supply at least one evidence item.
  - `RESULT_OUTCOME_MAX_BYTES` increases from `131_072` (128 KiB) to `262_144` (256 KiB) so four `resolve_thread` actions with maximum evidence fit within the outcome byte budget. Upgrade daemons and Hosts together so both enforce the 256 KiB ceiling.
- **K8 (`@byok-sdk/bot-collaboration`).**
  - `Question` adds optional `expiresAt`, `answeredBy` (`'owner' | 'expiry'`), and `answeredAt` (epoch ms); `Card` adds optional `decidedAt` (epoch ms); `Thread` adds optional `evidence` (cleared on `reopenThread`).
  - `syncHead` accepts an optional `emit` callback and answers overdue expiring `single_choice` questions via `expireQuestions` before Turn freezing (including at Host restart recovery). `collaborationDue` includes `questionDue` so Host timers wake at `expiresAt`. Custom Host adapters calling `syncHead` should pass their outbox `emit` callback so `question:<id>:answered` projections flush on expiry.
  - `ThreadFacts` (`threadFacts` / `stateThreadFacts`) exposes `questionFacts` (`ThreadQuestionFact[]`), `cardFacts` (`ThreadCardFact[]`), and `evidence`.
- **Desktop Host (bridge 31, additive fields).**
  - `QuestionChoice` gains required `undoable: boolean` and optional `expiresAt?: number`, `default?: string`.
  - `ConversationItem` (`kind: 'question'`) gains optional `expiresAt?: number`, `answeredBy?: 'owner' | 'expiry'`, `answeredAt?: number`.
  - `CardItem` gains optional `decidedAt?: number`.
  - `ThreadSummary` gains optional `evidence?: readonly ResolveThreadEvidence[]`.
