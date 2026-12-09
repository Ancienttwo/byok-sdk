import { describe, expect, test } from "nsh/test";
import { plainText } from "./messageActions.ts";

describe("Copy message as plain text", () => {
  test("drops Markdown marks but keeps code exactly as written", () => {
    expect(plainText("## Plan\n\nUse `__init__` here, **not** _that_.")).toBe("Plan\n\nUse __init__ here, not that.");
    expect(plainText("Run:\n\n```python\ndef __init__(self):\n    *args = 1\n```\n\n- one")).toBe(
      "Run:\n\ndef __init__(self):\n    *args = 1\n\n• one",
    );
    expect(plainText("> quoted [link](https://example.com)")).toBe("quoted link");
  });
});
