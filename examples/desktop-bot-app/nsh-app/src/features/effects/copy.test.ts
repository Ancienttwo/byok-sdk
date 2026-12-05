import { expect, test } from "nsh/test";
import { actionReasonText, cardErrorText } from "./copy.ts";

test("a card command's refusal reads the Host's leading code; any other failure reads its bridge code (#2714)", () => {
  expect(cardErrorText({ code: "invalid_params", message: "card_expired: Card expired" })).toBe("This card expired before your answer.");
  expect(cardErrorText({ code: "invalid_params", message: "card_decided: Card already confirmed" })).toBe("This card was already answered.");
  expect(cardErrorText({ code: "invalid_params", message: "card_not_found: no card c9" })).toBe("This card is gone.");
  expect(cardErrorText({ code: "invalid_params", message: "card_not_running: the run ended" })).toBe("This operation is no longer running.");
  expect(cardErrorText({ code: "invalid_params", message: "decision must be confirmed or rejected" })).toBe("The request wasn't accepted.");
  expect(cardErrorText({ code: "host_exited", message: "card_expired: stale" })).toBe("The app has stopped running.");
});

test("a thread running an external operation says what runs, or what it waits for", () => {
  expect(actionReasonText({ kind: "action", subject: "browser", target: "example.com", queued: false })).toBe("Running: browser on example.com");
  expect(actionReasonText({ kind: "action", subject: "desktop", target: "Notes", queued: false })).toBe("Running: Notes");
  expect(actionReasonText({ kind: "action", subject: "desktop", target: "Notes", queued: true })).toBe("Waiting for the desktop");
});
