import { expect, test } from "nsh/test";
import { matchThreads, slashQuery, threadQuery } from "./mention.ts";

const TARGETS = [
  { threadId: "t1", name: "Release notes" },
  { threadId: "t2", name: "Draft v0.31.0 release notes" },
  { threadId: "m", name: "Main" },
];

test("the text ends with an @ query at the start of a word, on one line (#2716)", () => {
  expect(threadQuery("@")).toEqual({ start: 0, query: "" });
  expect(threadQuery("ship it @rel")).toEqual({ start: 8, query: "rel" });
  expect(threadQuery("@Draft v0")).toEqual({ start: 0, query: "Draft v0" });
  expect(threadQuery("（@草稿")).toEqual({ start: 1, query: "草稿" });
  // An address, a line break after the @, or a query longer than a title is no query.
  expect(threadQuery("mail bo@example.com")).toBeNull();
  expect(threadQuery("@rel\nmore")).toBeNull();
  expect(threadQuery(`@${"x".repeat(81)}`)).toBeNull();
  expect(threadQuery("no mention")).toBeNull();
});

test("a query names the threads that start with it first, then those that contain it, case ignored", () => {
  expect(matchThreads(TARGETS, "").map((target) => target.threadId)).toEqual(["t1", "t2", "m"]);
  expect(matchThreads(TARGETS, "REL").map((target) => target.threadId)).toEqual(["t1", "t2"]);
  expect(matchThreads(TARGETS, "release notes").map((target) => target.threadId)).toEqual(["t1", "t2"]);
  expect(matchThreads(TARGETS, "draft").map((target) => target.threadId)).toEqual(["t2"]);
  expect(matchThreads(TARGETS, "zzz")).toEqual([]);
});

test("a Chinese input method's ＠ and 、 (its / key) work like @ and / at the start of a word", () => {
  expect(threadQuery("＠")).toEqual({ start: 0, query: "" });
  expect(threadQuery("看一下 ＠美股")).toEqual({ start: 4, query: "美股" });
  expect(slashQuery("/")).toEqual({ start: 0, query: "" });
  expect(slashQuery("、周报")).toEqual({ start: 0, query: "周报" });
  expect(slashQuery("帮我 ／ppt")).toEqual({ start: 3, query: "ppt" });
  // An enumeration comma inside a sentence stays a comma.
  expect(slashQuery("苹果、香蕉")).toBeNull();
  expect(slashQuery("a/b")).toBeNull();
});
