import { expect, test } from "nsh/test";
import { actionReasonText, cardErrorText, cardTitle } from "./copy.ts";

test("a card command's refusal reads the Host's leading code; any other failure reads its bridge code (#2714)", () => {
  expect(cardErrorText({ code: "invalid_params", message: "card_expired: Card expired" })).toBe("This card expired before your answer.");
  expect(cardErrorText({ code: "invalid_params", message: "card_decided: Card already confirmed" })).toBe("This card was already answered.");
  expect(cardErrorText({ code: "invalid_params", message: "card_not_found: no card c9" })).toBe("This card is gone.");
  expect(cardErrorText({ code: "invalid_params", message: "card_not_running: the run ended" })).toBe("This operation is no longer running.");
  expect(cardErrorText({ code: "invalid_params", message: "decision must be confirmed or rejected" })).toBe("The request wasn't accepted.");
  expect(cardErrorText({ code: "host_exited", message: "card_expired: stale" })).toBe("The app has stopped running.");
});

test("a thread running a confirmed card says what runs (ADR-058 D2)", () => {
  expect(actionReasonText({ kind: "action", subject: "watch", target: "EUR/USD" })).toBe("Running: watch “EUR/USD”");
  expect(actionReasonText({ kind: "action", subject: "secret", target: "FX_KEY" })).toBe("Running: writing FX_KEY");
  expect(actionReasonText({ kind: "action", subject: "bot", target: "Researcher" })).toBe("Running: creating “Researcher”");
  expect(cardTitle({
    kind: "bot", name: "Researcher", role: "Reads", persona: "Short.",
    model: { id: "pi", label: "Pi" }, tools: [], skills: [], autonomy: "observe",
  })).toBe("Create a Bot");
});
