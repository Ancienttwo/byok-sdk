import { expect, test } from "nsh/test";
import config from "../../nsh.json";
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

/** WCAG 2 relative luminance of an opaque `#rrggbb` color. */
function luminance(hex: string): number {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(first: string, second: string): number {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test("each price color has at least 4.5:1 contrast on the card, in light and dark", () => {
  const { light, dark } = config.theme.cssVars;
  for (const colors of [light, dark]) {
    expect(contrast(colors["price-up"], colors.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors["price-down"], colors.card)).toBeGreaterThanOrEqual(4.5);
  }
});
