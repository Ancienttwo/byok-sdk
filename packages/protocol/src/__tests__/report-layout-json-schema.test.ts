import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { reportLayoutSpec } from '../report-layout';

// ADR-056 D2: the provider-facing JSON Schema of `dynamic_report.v1` is a
// golden, so any schema change shows up in the same commit as the
// api-surface golden. Regenerate deliberately when L1 changes:
//   bun -e 'import { z } from "zod"; import { reportLayoutSpec } from "./src/report-layout.ts"; await Bun.write("src/__tests__/golden/report-layout.schema.json", JSON.stringify(z.toJSONSchema(reportLayoutSpec, { io: "input" }), null, 2) + "\n");'
const golden = readFileSync(new URL('./golden/report-layout.schema.json', import.meta.url), 'utf8');

describe('dynamic_report.v1 JSON Schema', () => {
  it('matches the golden', () => {
    expect(`${JSON.stringify(z.toJSONSchema(reportLayoutSpec, { io: 'input' }), null, 2)}\n`).toBe(golden);
  });
});
