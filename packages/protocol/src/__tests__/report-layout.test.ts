import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  REPORT_LIMITS,
  REPORT_SPEC_RULES,
  buildReportEnvelope,
  defaultReportFilterSelection,
  visibleReportElements,
  canRetryReportBlock,
  composeReportPayload,
  findUnsupportedReportNumber,
  reportBlockStatus,
  reportEnvelope,
  reportEnvelopeFits,
  reportLayoutSpec,
  retryReportBlock,
  utf8Bytes,
  validateReportLayout,
  type ReportEvidenceNumber,
  type ReportValidationHooks,
} from "../report-layout";
import {
  EVIDENCE,
  INVALID_CASES,
  NO_READY_ATTEMPTS,
  NUMBER_CASES,
  RETRY_SCENARIO,
  SUBJECT_CODES,
  VALID_SPEC,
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
