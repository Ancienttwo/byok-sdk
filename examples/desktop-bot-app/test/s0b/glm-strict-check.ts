/**
 * ADR-068 S0b Phase 2 — GLM strict-mode acceptance runner (4 requests, zero retries).
 * Reuses the shared request/archive engine from `strict-check.ts`.
 */
import { formatVerdictTable, runStrictProviderChecks } from './strict-check.ts';

try {
  const verdicts = await runStrictProviderChecks({ providers: ['glm'] });
  console.log(formatVerdictTable(verdicts));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(2);
}
