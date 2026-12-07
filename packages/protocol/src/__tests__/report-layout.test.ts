import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  REPORT_LIMITS,
  REPORT_PATCH_RULES,
  REPORT_SPEC_RULES,
  applyReportSpecPatch,
  buildReportEnvelope,
  defaultReportFilterSelection,
  visibleReportElements,
  canRetryReportBlock,
  composeReportPayload,
  findUnsupportedReportNumber,
  parseReportPatch,
  patchReportPayload,
  reportBlockStatus,
  reportEnvelope,
  reportEnvelopeFits,
  reportLayoutSpec,
  reportPayload,
  retryReportBlock,
  utf8Bytes,
  validateReportLayout,
  type ReportEvidenceNumber,
  type ReportLayoutSpec,
  type ReportPatchOp,
  type ReportResult,
  type ReportValidationHooks,
} from "../report-layout";
import {
  EVIDENCE,
  INVALID_CASES,
  INVALID_PATCH_CASES,
  NO_READY_ATTEMPTS,
  NUMBER_CASES,
  PATCH_SCENARIO,
  RETRY_SCENARIO,
  SUBJECT_CODES,
  VALID_SPEC,
  patchPayloadLimitFixture,
  FILTERED_SPEC,
} from "../report-layout-testing";

function hooks(evidence: Readonly<Record<string, readonly ReportEvidenceNumber[]>> = EVIDENCE, forbidden: readonly string[] = []): ReportValidationHooks {
  return {
    evidence: (blockId) => evidence[blockId] ?? null,
    subjectCodes: SUBJECT_CODES,
    forbiddenTerm: (text) => forbidden.find((term) => text.includes(term)) ?? null,
  };
}

describe("validateReportLayout", () => {
  it("accepts the golden spec", () => {
    expect(validateReportLayout(VALID_SPEC, hooks())).toEqual({ ok: true, value: VALID_SPEC });
  });

  it("accepts the golden spec with a filter bar, and shows what each filter value selects", () => {
    expect(validateReportLayout(FILTERED_SPEC, hooks())).toEqual({ ok: true, value: FILTERED_SPEC });
    expect(defaultReportFilterSelection(FILTERED_SPEC)).toEqual({ period: "fy" });
    expect([...visibleReportElements(FILTERED_SPEC, { period: "fy" })].sort()).toEqual(["blocks", "filters", "margin", "profit", "reading", "revenue", "root"]);
    expect(visibleReportElements(FILTERED_SPEC, { period: "h1" }).has("margin")).toBe(false);
    // A missing filter value hides what depends on it, and nothing else.
    expect(visibleReportElements(FILTERED_SPEC, {}).has("margin")).toBe(false);
    expect(defaultReportFilterSelection(VALID_SPEC)).toEqual({});
  });

  for (const testCase of INVALID_CASES)
    it(`rejects ${testCase.name}`, () => {
      const result = validateReportLayout(testCase.build(VALID_SPEC), hooks(testCase.evidence, testCase.forbidden));
      expect(result).toEqual({ ok: false, error: testCase.expected });
    });

  it("has a golden case for every spec rule", () => {
    const covered = new Set(INVALID_CASES.flatMap((c) => (c.expected.code === "REPORT_SPEC_INVALID" ? [c.expected.rule] : [])));
    expect(REPORT_SPEC_RULES.filter((rule) => !covered.has(rule))).toEqual([]);
  });

  it("exports a JSON Schema for providers", () => {
    const schema = z.toJSONSchema(reportLayoutSpec, { io: "input" });
    expect(JSON.stringify(schema).length).toBeLessThan(8 * 1024);
  });
});

describe("report patches", () => {
  const input = (ops: readonly unknown[]) => ({ reportId: RETRY_SCENARIO.reportId, baseRev: 1, ops });
  const accepted = <T>(result: ReportResult<T, unknown>): T => {
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.value;
  };
  const apply = (spec: ReportLayoutSpec, ops: readonly ReportPatchOp[]) =>
    accepted(applyReportSpecPatch(spec, accepted(parseReportPatch(input(ops))).ops));
  const base = () => accepted(composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts));

  it.each(INVALID_PATCH_CASES)("refuses $name without editing its input", ({ input, expected }) => {
    const original = structuredClone(VALID_SPEC);
    const parsed = parseReportPatch(input);
    expect(parsed.ok ? applyReportSpecPatch(VALID_SPEC, parsed.value.ops) : parsed).toEqual({ ok: false, error: expected });
    expect(VALID_SPEC).toEqual(original);
  });

  it("adds a filter bar and a condition on an existing element atomically", () => {
    const candidate = apply(VALID_SPEC, [
      { op: "add", path: "/elements/-", value: FILTERED_SPEC.elements[6] },
      { op: "add", path: "/elements/0/children/0", value: "filters" },
      { op: "add", path: "/elements/4/visibleWhen", value: { filter: "period", in: ["fy"] } },
    ]);
    expect(validateReportLayout(candidate, hooks())).toEqual({ ok: true, value: FILTERED_SPEC });
  });

  const replaceFilters = {
    op: "replace", path: "/elements/6/props/filters",
    value: [{ id: "period", label: "期间", options: [{ value: "h1", label: "上半年" }, { value: "h2", label: "下半年" }], defaultValue: "h1" }],
  } as const;

  it("revalidates the filter rules on a patched filter bar", () => {
    const patched = apply(FILTERED_SPEC, [replaceFilters]);
    expect(validateReportLayout(patched, hooks())).toEqual({
      ok: false, error: { code: "REPORT_SPEC_INVALID", rule: "visible_when_unknown_value", field: "elements[4].visibleWhen.in[0]" },
    });
  });

  it("replaces an existing condition in the same patch as its filter options", () => {
    const condition = { filter: "period", in: ["h2"] };
    const candidate = apply(FILTERED_SPEC, [replaceFilters, { op: "replace", path: "/elements/4/visibleWhen", value: condition }]);
    expect(accepted(validateReportLayout(candidate, hooks())).elements[4]).toMatchObject({ id: "margin", visibleWhen: condition });
  });

  it("clears a condition before removing a lower-index filter bar and refuses the shifted target in reverse order", () => {
    const elements = [...FILTERED_SPEC.elements];
    elements.splice(4, 0, elements.pop()!);
    const spec = { ...FILTERED_SPEC, elements };
    const clearCondition = { op: "remove", path: "/elements/5/visibleWhen" } as const;
    const removeBar = [{ op: "remove", path: "/elements/0/children/0" }, { op: "remove", path: "/elements/4" }] as const;

    expect(validateReportLayout(apply(spec, [clearCondition, ...removeBar]), hooks())).toEqual({ ok: true, value: VALID_SPEC });
    const reversed = accepted(parseReportPatch(input([...removeBar, clearCondition])));
    expect(applyReportSpecPatch(spec, reversed.ops)).toEqual({
      ok: false, error: { code: "REPORT_PATCH_INVALID", rule: "path_not_found", opIndex: 2 },
    });
  });

  it.each([
    { op: "replace", path: "/elements/3/visibleWhen", value: { filter: "period", in: ["fy"] } },
    { op: "remove", path: "/elements/3/visibleWhen" },
  ])("refuses $op when the element has no condition", op => {
    const parsed = accepted(parseReportPatch(input([op])));
    expect(applyReportSpecPatch(FILTERED_SPEC, parsed.ops)).toEqual({
      ok: false, error: { code: "REPORT_PATCH_INVALID", rule: "path_not_found", opIndex: 0 },
    });
  });

  it.each([
    { condition: { filter: "market", in: ["fy"] }, rule: "visible_when_unknown_filter", field: "elements[4].visibleWhen.filter" },
    { condition: { filter: "period", in: ["q1"] }, rule: "visible_when_unknown_value", field: "elements[4].visibleWhen.in[0]" },
  ])("refuses a patched condition with $rule", ({ condition, rule, field }) => {
    const candidate = apply(FILTERED_SPEC, [{ op: "replace", path: "/elements/4/visibleWhen", value: condition }]);
    expect(validateReportLayout(candidate, hooks())).toEqual({ ok: false, error: { code: "REPORT_SPEC_INVALID", rule, field } });
  });

  it("lets the shared schema refuse a condition on the root", () => {
    const candidate = apply(FILTERED_SPEC, [{ op: "add", path: "/elements/0/visibleWhen", value: { filter: "period", in: ["fy"] } }]);
    expect(validateReportLayout(candidate, hooks())).toEqual({
      ok: false, error: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: [{ pointer: "/elements/0/visibleWhen", problem: "unknown" }] },
    });
  });

  it("validates each patch when clearing conditions across a subtree", () => {
    const condition = { filter: "period", in: ["fy"] };
    const spec = accepted(validateReportLayout(apply(FILTERED_SPEC, [
      { op: "add", path: "/elements/2/visibleWhen", value: condition },
      { op: "add", path: "/elements/3/visibleWhen", value: condition },
    ]), hooks()));
    const clearGrid = { op: "remove", path: "/elements/2/visibleWhen" } as const;

    expect(validateReportLayout(apply(spec, [clearGrid]), hooks())).toEqual({
      ok: false, error: { code: "REPORT_SPEC_INVALID", rule: "filter_empty_container", field: "elements[2]" },
    });
    const afterChild = accepted(validateReportLayout(apply(spec, [{ op: "remove", path: "/elements/3/visibleWhen" }]), hooks()));
    expect(validateReportLayout(apply(afterChild, [clearGrid]), hooks())).toEqual({ ok: true, value: FILTERED_SPEC });
  });

  it("has a golden fixture for every patch rule", () => {
    expect(new Set(INVALID_PATCH_CASES.map(({ expected }) => expected.rule))).toEqual(new Set(REPORT_PATCH_RULES));
  });

  it.each(["copy", "test"])("refuses %s as an unsupported op", op => {
    expect(parseReportPatch(input([{ op, path: "/elements/0/props/title" }]))).toMatchObject({
      ok: false, error: { rule: "schema", issues: [{ pointer: "/ops/0/op" }] },
    });
  });

  it.each([
    "", "elements/0/props/title", "/schemaVersion", "/root", "/elements", "/blocks",
    "/elements/0", "/elements/0/id", "/elements/0/type", "/elements/0/props/constructor",
    "/elements/0/props/__proto__", "/elements/0/props/prototype", "/elements/0/props/~2",
    "/elements/0/props/title~1", "/elements/01/props/title", "/elements/-1/props/title",
    "/elements/0/children/-", "/elements/5/props/citations/-", "/elements/4/visibleWhen/in/0", "/blocks/0", "/blocks/0/binding/widgetId",
    "/payload/blocks/0/attempts/0/snapshot", "/rev",
  ])("refuses a replacement at %j in preflight", path => {
    expect(parseReportPatch(input([{ op: "replace", path, value: {} }]))).toMatchObject({
      ok: false, error: { rule: "path_forbidden", opIndex: 0 },
    });
  });

  it("accepts the maximum op count and refuses one more", () => {
    const ops = Array(REPORT_LIMITS.maxOpsPerPatch).fill(PATCH_SCENARIO.title[0]);
    expect(parseReportPatch(input(ops)).ok).toBe(true);
    expect(parseReportPatch(input([...ops, ops[0]]))).toMatchObject({
      ok: false, error: { rule: "schema", issues: [{ pointer: "/ops", problem: "too_big" }] },
    });
  });

  it("edits text and layout while preserving the full attempt history after a retry", () => {
    const retried = accepted(retryReportBlock(base(), RETRY_SCENARIO.retry.blockId, RETRY_SCENARIO.retry.attempt));
    const candidate = apply(retried.spec, [...PATCH_SCENARIO.title, ...PATCH_SCENARIO.reorder, ...PATCH_SCENARIO.optionalFields]);
    const spec = accepted(validateReportLayout(candidate, hooks()));
    const next = accepted(patchReportPayload(retried, 2, 2, spec, {}));
    expect(next.spec.elements[0]).toMatchObject({ props: { title: "Earnings overview" } });
    expect(next.spec.elements[0]!.props).not.toHaveProperty("subtitle");
    expect(next.spec.elements[1]!.props).not.toHaveProperty("description");
    expect(next.spec.elements[2]).toMatchObject({ children: ["margin", "revenue"] });
    expect(next.blocks).toEqual(retried.blocks);
  });

  it("adds and mounts a block atomically with its first attempt", () => {
    const original = base();
    const spec = accepted(validateReportLayout(apply(VALID_SPEC, PATCH_SCENARIO.addBlock), hooks()));
    const next = accepted(patchReportPayload(original, 1, 1, spec, { b_price: PATCH_SCENARIO.newAttempt }));
    expect(next.blocks).toEqual([...original.blocks, { blockId: "b_price", attempts: [PATCH_SCENARIO.newAttempt] }]);
    expect(next.spec.elements[1]).toMatchObject({ children: ["blocks", "reading", "price"] });
    expect(next.spec.elements[5]).toMatchObject({ props: { citations: ["b_revenue", "b_price", "b_margin"] } });
  });

  it("revalidates untouched text when a cited block is removed, and accepts a complete edit", () => {
    expect(validateReportLayout(apply(VALID_SPEC, PATCH_SCENARIO.removeMargin), hooks())).toMatchObject({
      ok: false, error: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", token: "45.7%" },
    });
    const spec = accepted(validateReportLayout(apply(VALID_SPEC, [...PATCH_SCENARIO.reviseReading, ...PATCH_SCENARIO.removeMargin]), hooks()));
    expect(accepted(patchReportPayload(base(), 1, 1, spec, {})).blocks.map(block => block.blockId)).toEqual(["b_revenue"]);
  });

  it("lets the shared layout schema diagnose invalid values after the whole edit", () => {
    const candidate = apply(VALID_SPEC, [
      ...PATCH_SCENARIO.title,
      { op: "add", path: "/elements/3/props/subtitle", value: "Invalid here" },
      { op: "replace", path: "/elements/2/children", value: false },
    ]);
    expect(validateReportLayout(candidate, hooks())).toMatchObject({ ok: false, error: {
      code: "REPORT_SPEC_INVALID", rule: "schema", issues: [
        { pointer: "/elements/2/children", problem: "type" }, { pointer: "/elements/3/props/subtitle", problem: "unknown" },
      ],
    } });
  });

  it("refuses a stale revision even when the edited layout qualifies", () => {
    expect(patchReportPayload(base(), 2, 1, VALID_SPEC, {})).toEqual({ ok: false, error: PATCH_SCENARIO.conflict });
  });

  it("refuses a patch that removes the only ready block", () => {
    const original = base();
    const spec = accepted(validateReportLayout(apply(original.spec, PATCH_SCENARIO.removeRevenue), hooks()));
    expect(patchReportPayload(original, 1, 1, spec, {})).toEqual({ ok: false, error: { code: "REPORT_NO_READY_BLOCK" } });
  });

  it("refuses a materialized payload over its byte limit", () => {
    const fixture = patchPayloadLimitFixture();
    const payload = reportPayload.parse(fixture.payload);
    expect(utf8Bytes(JSON.stringify(payload))).toBeLessThan(REPORT_LIMITS.maxPayloadBytes);
    const spec = accepted(validateReportLayout(apply(payload.spec, fixture.ops), hooks()));
    expect(patchReportPayload(payload, 12, 12, spec, {})).toEqual({ ok: false, error: { code: "REPORT_PAYLOAD_LIMIT" } });
  });
});

describe("number allow-list", () => {
  for (const testCase of NUMBER_CASES)
    it(`${testCase.text.replace(/\n/g, " / ")} (${testCase.cited ? "cited" : "uncited"})`, () => {
      const token = findUnsupportedReportNumber(testCase.text, { evidence: testCase.evidence, cited: testCase.cited, subjectCodes: SUBJECT_CODES, subjectCount: 1 });
      expect(token?.text ?? null).toBe(testCase.unsupported);
    });
});

describe("single-block retry (§3.5)", () => {
  it("forms the report with one ready and one failed block, then retries only the failed one", async () => {
    const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts);
    if (!formed.ok) throw new Error(JSON.stringify(formed.error));
    const before = formed.value;
    expect(before.blocks.map(reportBlockStatus)).toEqual(["ready", "failed"]);
    const envelopeBefore = await buildReportEnvelope(before, ["0700.HK"]);
    expect(envelopeBefore).toMatchObject({ status: "completed", summary: { readyBlockCount: 1, degradedBlockCount: 1, asOf: "2026-11-28" } });

    const retried = retryReportBlock(before, RETRY_SCENARIO.retry.blockId, RETRY_SCENARIO.retry.attempt);
    if (!retried.ok) throw new Error(JSON.stringify(retried.error));
    const after = retried.value;
    // Layout and the ready block are unchanged; the failed block gained one attempt.
    expect(after.spec).toEqual(before.spec);
    expect(after.blocks[0]).toEqual(before.blocks[0]);
    expect(after.blocks[1]!.attempts).toEqual([...before.blocks[1]!.attempts, RETRY_SCENARIO.retry.attempt]);
    expect(after.blocks.map(reportBlockStatus)).toEqual(["ready", "ready"]);
    const envelopeAfter = await buildReportEnvelope(after, ["0700.HK"]);
    expect(envelopeAfter).toMatchObject({ status: "completed", summary: { readyBlockCount: 2, degradedBlockCount: 0, asOf: RETRY_SCENARIO.expectedAfter.asOf, staleDatasets: ["financial_statements"] } });
    expect(envelopeAfter.digest).not.toBe(envelopeBefore.digest);
    // The input was not mutated.
    expect(before.blocks[1]!.attempts).toHaveLength(1);
  });

  for (const rejected of RETRY_SCENARIO.rejected)
    it(`rejects retry: ${rejected.rule}`, () => {
      const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts);
      if (!formed.ok) throw new Error("not formed");
      const attempt = rejected.attemptId === null ? null : { ...RETRY_SCENARIO.retry.attempt, attemptId: rejected.attemptId };
      expect(retryReportBlock(formed.value, rejected.blockId, attempt)).toEqual({ ok: false, error: { code: "REPORT_RETRY_REJECTED", rule: rejected.rule } });
    });

  it("canRetryReportBlock answers the stored-report rules before any re-run", () => {
    const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts);
    if (!formed.ok) throw new Error("not formed");
    // The stored-report rules among the rejected cases; attempt_limit is covered by the attempt-limit test below.
    for (const rejected of RETRY_SCENARIO.rejected)
      if (rejected.rule === "unknown_block" || rejected.rule === "block_ready")
        expect(canRetryReportBlock(formed.value, rejected.blockId)).toBe(rejected.rule);
    expect(canRetryReportBlock(formed.value, RETRY_SCENARIO.retry.blockId)).toBeNull();
  });

  it("rejects retry past the attempt limit", () => {
    const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts);
    if (!formed.ok) throw new Error("not formed");
    let payload = formed.value;
    for (let n = 2; n <= REPORT_LIMITS.maxAttemptsPerBlock; n += 1) {
      const next = retryReportBlock(payload, "b_margin", { attemptId: `a${n}`, status: "failed", code: "WIDGET_SOURCE_NOT_FOUND" });
      if (!next.ok) throw new Error(JSON.stringify(next.error));
      payload = next.value;
    }
    expect(canRetryReportBlock(payload, "b_margin")).toBe("attempt_limit");
    expect(retryReportBlock(payload, "b_margin", { attemptId: "a9", status: "failed", code: "WIDGET_SOURCE_NOT_FOUND" })).toEqual({
      ok: false,
      error: { code: "REPORT_RETRY_REJECTED", rule: "attempt_limit" },
    });
  });

  it("forms no report when no block is ready", () => {
    expect(composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, NO_READY_ATTEMPTS)).toEqual({ ok: false, error: { code: "REPORT_NO_READY_BLOCK" } });
  });
});

describe("limits", () => {
  it("the largest envelope fits maxEnvelopeBytes", () => {
    const envelope = reportEnvelope.parse({
      schemaVersion: "dynamic_report.v1",
      reportId: "r".repeat(160),
      status: "failed",
      title: "研".repeat(80),
      layout: "dashboard",
      digest: "f".repeat(64),
      summary: {
        subjects: Array.from({ length: 8 }, () => "标".repeat(24)),
        blockCount: 8,
        readyBlockCount: 0,
        degradedBlockCount: 8,
        asOf: "2026-12-04",
        staleDatasets: Array.from({ length: 8 }, () => "d".repeat(48)),
      },
      error: { code: "REPORT_NO_READY_BLOCK" },
    });
    expect(utf8Bytes(JSON.stringify(envelope))).toBeLessThanOrEqual(REPORT_LIMITS.maxEnvelopeBytes);
  });

  it("an envelope whose multibyte metadata passes every field length but not maxEnvelopeBytes is refused", () => {
    const envelope = {
      schemaVersion: "dynamic_report.v1",
      reportId: "r".repeat(160),
      status: "failed",
      title: "研".repeat(80),
      layout: "dashboard",
      digest: "f".repeat(64),
      summary: {
        subjects: Array.from({ length: 8 }, () => "标".repeat(24)),
        blockCount: 8,
        readyBlockCount: 0,
        degradedBlockCount: 8,
        asOf: "2026-12-04",
        staleDatasets: Array.from({ length: 8 }, (_, i) => `${i}${"财".repeat(47)}`),
      },
      error: { code: "REPORT_NO_READY_BLOCK" },
    };
    expect(utf8Bytes(JSON.stringify(envelope))).toBeGreaterThan(REPORT_LIMITS.maxEnvelopeBytes);
    expect(reportEnvelope.safeParse(envelope).success).toBe(false);
  });
});

describe("reportEnvelopeFits", () => {
  /** The golden report with its ready block's `staleDatasets` replaced. */
  function goldenWithStale(staleDatasets: readonly string[]) {
    const attempts = { ...RETRY_SCENARIO.firstAttempts, b_revenue: { ...RETRY_SCENARIO.firstAttempts.b_revenue, staleDatasets: [...staleDatasets] } };
    const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, attempts);
    if (!formed.ok) throw new Error(JSON.stringify(formed.error));
    return formed.value;
  }
  // Each value passes the attempt's 48-character cap; a control character costs six bytes in JSON, so together they
  // outgrow the 2 KiB envelope.
  const overflowing = Array.from({ length: 8 }, (_, i) => `${i}${"\u0001".repeat(47)}`);

  it("fits the golden report, and the built envelope has the size it checked", async () => {
    const formed = composeReportPayload(RETRY_SCENARIO.reportId, VALID_SPEC, RETRY_SCENARIO.firstAttempts);
    if (!formed.ok) throw new Error(JSON.stringify(formed.error));
    expect(reportEnvelopeFits(formed.value, SUBJECT_CODES)).toBe(true);
    const envelope = await buildReportEnvelope(formed.value, SUBJECT_CODES);
    expect(utf8Bytes(JSON.stringify(envelope))).toBeLessThanOrEqual(REPORT_LIMITS.maxEnvelopeBytes);
  });

  it("does not fit a payload whose staleDatasets overflow the envelope, and buildReportEnvelope throws for it", async () => {
    const payload = goldenWithStale(overflowing);
    expect(reportEnvelopeFits(payload, SUBJECT_CODES)).toBe(false);
    await expect(buildReportEnvelope(payload, SUBJECT_CODES)).rejects.toThrow();
  });

  it("agrees with buildReportEnvelope on every size across the 2 KiB boundary", async () => {
    // Grow the stale datasets one value at a time across the limit: the check and the build agree at every size.
    const sizes: { fits: boolean; bytes: number | null }[] = [];
    for (let count = 0; count <= overflowing.length; count++) {
      const payload = goldenWithStale(overflowing.slice(0, count));
      const fits = reportEnvelopeFits(payload, SUBJECT_CODES);
      const built = await buildReportEnvelope(payload, SUBJECT_CODES).then(
        (envelope) => envelope,
        () => null,
      );
      expect(built !== null).toBe(fits);
      sizes.push({ fits, bytes: built === null ? null : utf8Bytes(JSON.stringify(built)) });
    }
    expect(sizes.some(({ fits }) => fits)).toBe(true);
    expect(sizes.some(({ fits }) => !fits)).toBe(true);
    // Every envelope that fits stays within the limit, and fitting is monotonic in the number of stale datasets.
    expect(sizes.map(({ fits }) => fits)).toEqual([...sizes].map(({ fits }) => fits).sort((a, b) => Number(b) - Number(a)));
    for (const { fits, bytes } of sizes) if (fits) expect(bytes!).toBeLessThanOrEqual(REPORT_LIMITS.maxEnvelopeBytes);
  });
});
