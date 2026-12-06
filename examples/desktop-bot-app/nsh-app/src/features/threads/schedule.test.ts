import { expect, test } from "nsh/test";
import { scheduleText } from "./schedule.ts";

test("a routine's schedule names weekdays, weekends and every day as such, other days by name (#2713)", () => {
  const at = { minute: 25, hour: 18, tz: "Asia/Hong_Kong" };
  expect(scheduleText({ ...at, daysOfWeek: ["fri", "mon", "tue", "wed", "thu"] })).toBe("Weekdays at 6:25 PM (Asia/Hong_Kong)");
  expect(scheduleText({ ...at, daysOfWeek: ["sun", "sat"] })).toBe("Weekends at 6:25 PM (Asia/Hong_Kong)");
  expect(scheduleText({ ...at, daysOfWeek: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] })).toBe("Every day at 6:25 PM (Asia/Hong_Kong)");
  expect(scheduleText({ ...at, daysOfWeek: ["wed", "mon"] })).toBe("Mon & Wed at 6:25 PM (Asia/Hong_Kong)");
  expect(scheduleText(at)).toBe("Every day at 6:25 PM (Asia/Hong_Kong)");
});
