import { expect, test } from "nsh/test";
import { roomMentions, withMention } from "./mentions.ts";

const MEMBERS = [
  { id: "ann", name: "Ann" },
  { id: "ann-lee", name: "Ann Lee" },
  { id: "bo", name: "Bo" },
];

test("a room post addresses the members it names, every member with @all, and nobody without a mention (#2713)", () => {
  expect(roomMentions("@Bo what do you think?", MEMBERS)).toEqual(["bo"]);
  expect(roomMentions("@ann lee and @Bo, compare", MEMBERS)).toEqual(["ann-lee", "bo"]);
  expect(roomMentions("@Ann, then @Annie", MEMBERS)).toEqual(["ann"]);
  expect(roomMentions("mail bo@example.com", MEMBERS)).toEqual([]);
  expect(roomMentions("@all please review", MEMBERS)).toBe("all");
  expect(roomMentions("请 @所有人 看一下", MEMBERS)).toBe("all");
  expect(roomMentions("Just a note", MEMBERS)).toEqual([]);
});

test("a member chip appends its mention on a new word", () => {
  expect(withMention("", "Bo")).toBe("@Bo ");
  expect(withMention("Hi", "Bo")).toBe("Hi @Bo ");
  expect(withMention("Hi ", "Bo")).toBe("Hi @Bo ");
});
