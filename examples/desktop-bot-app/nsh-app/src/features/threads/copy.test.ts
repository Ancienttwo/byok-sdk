import { expect, test } from "nsh/test";
import { refusalText, statusLine, threadErrorText } from "./copy.ts";

test("a thread command's refusal reads K8's leading code; any other failure reads its bridge code (#2712)", () => {
  expect(threadErrorText({ code: "invalid_params", message: "bot_thread_limit: A Bot has at most 32 open threads" }))
    .toBe("This Bot has too many open threads. Close one first.");
  expect(threadErrorText({ code: "invalid_params", message: "thread_closed: the thread is closed" }))
    .toBe("This thread is closed. Reopen it first.");
  // A refusal K8 did not word, or another bridge failure, keeps the bridge's own copy.
  expect(threadErrorText({ code: "invalid_params", message: "thread.open needs a title" })).toBe("The request wasn't accepted.");
  expect(threadErrorText({ code: "host_exited", message: "thread_closed: stale" })).toBe("The app has stopped running.");
  expect(refusalText("thread_closed")).toBe("This thread is closed. Reopen it first.");
  expect(refusalText("unheard_of")).toBe("The operation failed.");
});

test("the status line adds the reason, else the note, and pending approvals as a fact", () => {
  const base = { status: "working", approvals: 0 } as const;
  expect(statusLine(base)).toBe("Working");
  expect(statusLine({ ...base, note: "Drafting section 2" })).toBe("Working · Drafting section 2");
  expect(statusLine({ ...base, approvals: 1 })).toBe("Working · 1 approval pending");
  expect(statusLine({
    status: "waiting", approvals: 2, note: "ignored",
    reason: { kind: "queued", after: { kind: "dream" }, ahead: 1 },
  })).toBe("Waiting · After memory tidying, 1 ahead · 2 approvals pending");
});

test("a watch thread reads K8's health first, then its next check (ADR-059 D7)", () => {
  const idle = { status: "idle", approvals: 0 } as const;
  expect(statusLine({ ...idle, reason: { kind: "watch", state: "paused" } })).toBe("Idle · Watch paused");
  expect(statusLine({ ...idle, reason: { kind: "watch", state: "active", health: "source_error", nextCheckAt: 0 } }))
    .toBe("Idle · Source error");
  expect(statusLine({ ...idle, reason: { kind: "watch", state: "active" } })).toBe("Idle · Watching");
});
