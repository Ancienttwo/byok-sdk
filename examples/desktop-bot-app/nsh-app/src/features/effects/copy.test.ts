import { expect, test } from "nsh/test";
import { actionReasonText, cardErrorText, desktopStepText, targetText } from "./copy.ts";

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

test("a step names its element by role and name, never by ref (#2838)", () => {
  expect(targetText({ role: "button", name: "Save" })).toBe("the “Save” button");
  expect(targetText({ role: "AXButton", name: "Save" })).toBe("“Save”");
  expect(targetText({ role: "textfield" })).toBe("an unnamed text field");
  expect(targetText({ role: "node" })).toBe("an element");
  expect(targetText(undefined)).toBe("an element");
  expect(targetText({ role: "link", name: "x".repeat(60) })).toBe(`the “${"x".repeat(39)}…” link`);
  const targets = { "@s1:e1": { role: "button", name: "Save" } };
  expect(desktopStepText({ op: "click", ref: "@s1:e1" }, "Notepad", targets)).toBe("Click the “Save” button");
  expect(desktopStepText({ op: "click", ref: "e1" }, "Notepad", targets)).toBe("Click an element");
});
