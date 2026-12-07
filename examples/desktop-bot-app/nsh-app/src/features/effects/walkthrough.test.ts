import { describe, expect, test } from "nsh/test";
import type { CardItem } from "../../../../src/host/conversation/view.ts";
import {
  buildWalkthrough,
  canStepNext,
  canStepPrev,
  clampWalkthroughIndex,
  stepWalkthroughIndex,
  WalkthroughValidationError,
  walkthroughTrail,
} from "./walkthrough.ts";
import { walkthroughTranslations } from "./walkthroughCopy.ts";

const BROWSER_DRAFT = {
  basedOn: "fresh",
  origins: ["https://shop.example.com"],
  steps: [
    { op: "open", url: "https://shop.example.com/cart" },
    { op: "fill", ref: "e5", text: "2" },
    { op: "click", ref: "e9" },
  ],
} as const;

const DESKTOP_DRAFT = {
  basedOn: "obs-1",
  app: "Notes",
  steps: [
    { op: "focus" },
    { op: "type", text: "Hello" },
    { op: "press", chord: "enter" },
  ],
} as const;

function makeCard(overrides: Partial<CardItem> = {}): CardItem {
  return {
    kind: "card",
    key: "kc1",
    id: "c1",
    folded: false,
    subject: { kind: "browser", targets: {}, draft: BROWSER_DRAFT },
    summary: "Put two in the cart",
    phase: "succeeded",
    expiresAt: Date.UTC(2026, 11, 6, 9, 0),
    ...overrides,
  };
}

function expectValidationCode(fn: () => unknown, code: WalkthroughValidationError["code"]): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof WalkthroughValidationError).toBe(true);
  expect((caught as WalkthroughValidationError).code).toBe(code);
}

describe("Walkthrough pure model and state machine (#2714)", () => {
  test("builds strict single-semantic browser step nodes with status, canonical text, failure code, and shot", () => {
    const model = buildWalkthrough(
      makeCard({
        run: {
          outcome: "ref_unknown",
          previewUnavailable: false,
          steps: [
            { index: 0, op: "open", ok: true, shot: "shot-0" },
            { index: 1, op: "fill", ok: false, code: "ref_unknown" },
          ],
        },
      }),
    );
    expect(model.kind).toBe("browser");
    expect(model.title).toBe("Use the browser");
    expect(model.phaseGlyph).toBe("✕");
    expect(model.phaseText).toBe("Stopped on a step");
    expect(model.steps).toHaveLength(3);

    const [step0, step1, step2] = model.steps;
    expect(step0).toMatchObject({
      kind: "browser",
      index: 0,
      op: "open",
      category: "navigate",
      status: "done",
      glyph: "✓",
      text: "Open https://shop.example.com/cart",
      shot: "shot-0",
    });
    expect("app" in step0!).toBe(false);

    expect(step1).toMatchObject({
      kind: "browser",
      index: 1,
      op: "fill",
      category: "interact",
      status: "failed",
      glyph: "✕",
      text: "Type “2” into an element",
      failureCode: "ref_unknown",
      failureText: "An element the Bot had not seen",
    });
    expect(step1?.shot).toBeUndefined();

    expect(step2).toMatchObject({
      kind: "browser",
      index: 2,
      op: "click",
      category: "interact",
      status: "unrun",
      glyph: "○",
      text: "Click an element",
    });
  });

  test("builds strict single-semantic desktop step nodes including unrun running cards and pre-step failures", () => {
    const running = buildWalkthrough(
      makeCard({
        id: "c2",
        phase: "running",
        subject: { kind: "desktop", targets: {}, draft: DESKTOP_DRAFT },
      }),
    );
    expect(running.kind).toBe("desktop");
    expect(running.app).toBe("Notes");
    expect(running.title).toBe("Operate Notes");
    expect(running.steps.map((step) => ({ kind: step.kind, op: step.op, status: step.status, category: step.category }))).toEqual([
      { kind: "desktop", op: "focus", status: "unrun", category: "navigate" },
      { kind: "desktop", op: "type", status: "unrun", category: "interact" },
      { kind: "desktop", op: "press", status: "unrun", category: "interact" },
    ]);
    expect(running.steps[0]?.text).toBe("Bring Notes to the front");
    expect(running.steps[1]?.text).toBe("Type “Hello”");
    expect(running.steps[2]?.text).toBe("Press enter");

    const stale = buildWalkthrough(
      makeCard({
        id: "c3",
        phase: "succeeded",
        subject: { kind: "desktop", targets: {}, draft: DESKTOP_DRAFT },
        run: { outcome: "stale_observation", previewUnavailable: false, steps: [] },
      }),
    );
    expect(stale.outcome).toBe("stale_observation");
    expect(stale.steps.every((step) => step.status === "unrun")).toBe(true);
  });

  test("fails closed on non-effect subjects and malformed drafts", () => {
    expectValidationCode(
      () => buildWalkthrough(makeCard({ subject: { kind: "secret", name: "API_KEY" } })),
      "invalid_subject",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: { kind: "browser", targets: {}, draft: { basedOn: "", origins: ["https://a.test"], steps: [{ op: "back" }] } },
          }),
        ),
      "invalid_draft",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: { kind: "browser", targets: {}, draft: { basedOn: "fresh", origins: [], steps: [{ op: "back" }] } },
          }),
        ),
      "invalid_draft",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: { kind: "browser", targets: {}, draft: { basedOn: "fresh", origins: ["https://a.test"], steps: [] } },
          }),
        ),
      "invalid_draft",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: { kind: "desktop", targets: {}, draft: { basedOn: "fresh", app: "   ", steps: [{ op: "focus" }] } },
          }),
        ),
      "invalid_draft",
    );
  });

  test("fails closed on mixed-kind steps, cross-domain fields, and compound step objects", () => {
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "browser",
              targets: {},
              draft: {
                basedOn: "fresh",
                origins: ["https://shop.example.com"],
                steps: [{ op: "open", url: "https://shop.example.com" }, { op: "focus" } as any],
              },
            },
          }),
        ),
      "mixed_kind_step",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "desktop",
              targets: {},
              draft: {
                basedOn: "fresh",
                app: "Notes",
                steps: [{ op: "focus" }, { op: "open", url: "https://shop.example.com" } as any],
              },
            },
          }),
        ),
      "mixed_kind_step",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "browser",
              targets: {},
              draft: {
                basedOn: "fresh",
                origins: ["https://shop.example.com"],
                steps: [{ op: "press", chord: "enter" } as any],
              },
            },
          }),
        ),
      "mixed_kind_step",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "desktop",
              targets: {},
              draft: {
                basedOn: "fresh",
                app: "Notes",
                steps: [{ op: "press", key: "Enter" } as any],
              },
            },
          }),
        ),
      "mixed_kind_step",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "browser",
              targets: {},
              draft: {
                basedOn: "fresh",
                origins: ["https://shop.example.com"],
                app: "Notes",
                steps: [{ op: "back" }],
              } as any,
            },
          }),
        ),
      "mixed_kind_step",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            subject: {
              kind: "browser",
              targets: {},
              draft: {
                basedOn: "fresh",
                origins: ["https://shop.example.com"],
                steps: [{ op: "click", ref: "e1", extra: true } as any],
              },
            },
          }),
        ),
      "invalid_step",
    );
  });

  test("fails closed on duplicate, non-contiguous, mismatched, or post-failure logged steps", () => {
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "completed",
              previewUnavailable: false,
              steps: [
                { index: 0, op: "open", ok: true },
                { index: 0, op: "open", ok: true },
              ],
            },
          }),
        ),
      "duplicate_step_index",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "completed",
              previewUnavailable: false,
              steps: [
                { index: 0, op: "open", ok: true },
                { index: 2, op: "click", ok: true },
              ],
            },
          }),
        ),
      "non_contiguous_step_index",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "completed",
              previewUnavailable: false,
              steps: [{ index: 1, op: "fill", ok: true }],
            },
          }),
        ),
      "non_contiguous_step_index",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "completed",
              previewUnavailable: false,
              steps: [{ index: 0, op: "click", ok: true }],
            },
          }),
        ),
      "step_op_mismatch",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "ref_unknown",
              previewUnavailable: false,
              steps: [
                { index: 0, op: "open", ok: false, code: "tool_failed" },
                { index: 1, op: "fill", ok: true },
              ],
            },
          }),
        ),
      "step_after_failure",
    );
    expectValidationCode(
      () =>
        buildWalkthrough(
          makeCard({
            run: {
              outcome: "completed",
              previewUnavailable: false,
              steps: [{ index: 0, op: "open", ok: true, shot: "   " }],
            },
          }),
        ),
      "invalid_run_steps",
    );
  });

  test("derives visited trail states for active, passed, failed, and unrun nodes", () => {
    const model = buildWalkthrough(
      makeCard({
        run: {
          outcome: "ref_unknown",
          previewUnavailable: false,
          steps: [
            { index: 0, op: "open", ok: true, shot: "shot-0" },
            { index: 1, op: "fill", ok: false, code: "ref_unknown" },
          ],
        },
      }),
    );

    expect(
      walkthroughTrail(model.steps, 0).map(({ index, inTrail, isActive, trailState }) => ({
        index,
        inTrail,
        isActive,
        trailState,
      })),
    ).toEqual([
      { index: 0, inTrail: true, isActive: true, trailState: "active" },
      { index: 1, inTrail: false, isActive: false, trailState: "failed" },
      { index: 2, inTrail: false, isActive: false, trailState: "unrun" },
    ]);

    expect(
      walkthroughTrail(model.steps, 1).map(({ index, inTrail, isActive, trailState }) => ({
        index,
        inTrail,
        isActive,
        trailState,
      })),
    ).toEqual([
      { index: 0, inTrail: true, isActive: false, trailState: "passed" },
      { index: 1, inTrail: true, isActive: true, trailState: "active" },
      { index: 2, inTrail: false, isActive: false, trailState: "unrun" },
    ]);

    expect(
      walkthroughTrail(model.steps, 2).map(({ index, inTrail, isActive, trailState }) => ({
        index,
        inTrail,
        isActive,
        trailState,
      })),
    ).toEqual([
      { index: 0, inTrail: true, isActive: false, trailState: "passed" },
      { index: 1, inTrail: true, isActive: false, trailState: "failed" },
      { index: 2, inTrail: true, isActive: true, trailState: "active" },
    ]);
  });

  test("bounds single-step prev/next movement and boundary guards", () => {
    expect(canStepPrev(0, 3)).toBe(false);
    expect(canStepNext(0, 3)).toBe(true);
    expect(stepWalkthroughIndex(0, "prev", 3)).toBe(0);
    expect(stepWalkthroughIndex(0, "next", 3)).toBe(1);

    expect(canStepPrev(1, 3)).toBe(true);
    expect(canStepNext(1, 3)).toBe(true);
    expect(stepWalkthroughIndex(1, "prev", 3)).toBe(0);
    expect(stepWalkthroughIndex(1, "next", 3)).toBe(2);

    expect(canStepPrev(2, 3)).toBe(true);
    expect(canStepNext(2, 3)).toBe(false);
    expect(stepWalkthroughIndex(2, "next", 3)).toBe(2);
    expect(stepWalkthroughIndex(2, "prev", 3)).toBe(1);

    expect(canStepPrev(0, 1)).toBe(false);
    expect(canStepNext(0, 1)).toBe(false);
    expect(clampWalkthroughIndex(-5, 3)).toBe(0);
    expect(clampWalkthroughIndex(99, 3)).toBe(2);
    expect(stepWalkthroughIndex(0, "next", 0)).toBe(0);
  });

  test("registers complete walkthrough translations across en, zh-Hans, and zh-Hant", () => {
    const enKeys = Object.keys(walkthroughTranslations.en).sort();
    expect(Object.keys(walkthroughTranslations["zh-Hans"]).sort()).toEqual(enKeys);
    expect(Object.keys(walkthroughTranslations["zh-Hant"]).sort()).toEqual(enKeys);
    for (const locale of ["en", "zh-Hans", "zh-Hant"] as const) {
      for (const key of enKeys) {
        expect(walkthroughTranslations[locale][key as keyof typeof walkthroughTranslations.en].trim().length).toBeGreaterThan(0);
      }
    }
  });
});
