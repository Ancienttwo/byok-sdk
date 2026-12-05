import { expect, test } from "nsh/test";
import { priceClass } from "./price.ts";

test("up is red in zh-Hans and green in en and zh-Hant, and flat is neutral", () => {
  for (const locale of ["en", "zh-Hant"] as const) {
    expect(priceClass("up", locale)).toBe("text-price-up");
    expect(priceClass("down", locale)).toBe("text-price-down");
    expect(priceClass("flat", locale)).toBe("text-foreground");
  }
  expect(priceClass("up", "zh-Hans")).toBe("text-price-down");
  expect(priceClass("down", "zh-Hans")).toBe("text-price-up");
  expect(priceClass("flat", "zh-Hans")).toBe("text-foreground");
});

test("an override replaces the convention of every locale", () => {
  for (const locale of ["en", "zh-Hans", "zh-Hant"] as const) {
    expect(priceClass("up", locale, "green_up")).toBe("text-price-up");
    expect(priceClass("down", locale, "green_up")).toBe("text-price-down");
    expect(priceClass("up", locale, "red_up")).toBe("text-price-down");
    expect(priceClass("down", locale, "red_up")).toBe("text-price-up");
    expect(priceClass("flat", locale, "red_up")).toBe("text-foreground");
  }
});
