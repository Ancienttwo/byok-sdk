## Standing rules and forward attribution (#3049)

Manifest entries `standing-rules` (ADR-0084) and `forward-attribution`.

- **Protocol (`@byok-sdk/protocol`).** `bot-turn-outcome.v4` adds `propose_rule: { action, reason }` (`reason` <= 200). A Host that builds its own outcome offer may offer it; a Host that switches over outcome actions handles it.
- **K8 (`@byok-sdk/bot-collaboration`).** `TurnAction` adds `propose_rule`. `Card` adds `confirmedBy` (`CardConfirmer`: `'owner' | 'rule'`) and `confirmedRuleId`. `BotOptions.matchStandingRule` (`MatchStandingRule`) lets the Host answer whether a confirmable action matches one of the owner's rules; `applyStandingRule` then confirms the card without asking. `PROPOSE_RULE_ACTION`, `PROPOSE_RULE_RUN_DEADLINE_MS` and `ProposeRuleDraft` describe the proposal card.
- **Forward attribution.** `ContextTurn` adds optional `forwardedFrom` (`MessageRef`) on a forwarded request.
- **Client (`@byok-sdk/client`).** `mcpToolApprovalSummary` builds the approval summary of a Host MCP tool call, so a Host can match it to a rule.
- Formats stay at the unreleased 0.53.0 numbers; start fresh stores, nothing is migrated.
