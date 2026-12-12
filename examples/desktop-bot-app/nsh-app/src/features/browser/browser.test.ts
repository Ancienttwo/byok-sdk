import { describe, expect, test } from "nsh/test";
import { addressFromInput, addressParts, defaultImportChoice, importGroups, pageTitle } from "./state.ts";

describe("the in-app browser's address field (ADR-0073 D5)", () => {
  test("a typed address opens as typed, a bare host gets https, anything else is a search", () => {
    expect(addressFromInput("https://example.com/a")).toBe("https://example.com/a");
    expect(addressFromInput("  github.com/acme ")).toBe("https://github.com/acme");
    expect(addressFromInput("best tea in Hangzhou")).toBe("https://www.google.com/search?q=best%20tea%20in%20Hangzhou");
    expect(addressFromInput("   ")).toBe(null);
  });

  test("the address shows its host apart from the rest, with the lock for https only", () => {
    expect(addressParts("https://research.example.com/reports/2026?q=1")).toEqual({
      secure: true, host: "research.example.com", rest: "/reports/2026?q=1",
    });
    expect(addressParts("http://example.com/")).toEqual({ secure: false, host: "example.com", rest: "" });
    expect(addressParts("about:blank")).toBe(null);
    expect(addressParts("")).toBe(null);
  });

  test("a tab is named by its page's title, else its host, else New tab", () => {
    expect(pageTitle({ title: " Quarterly report ", url: "https://a.example/x" }, "New tab")).toBe("Quarterly report");
    expect(pageTitle({ title: "", url: "https://a.example/x" }, "New tab")).toBe("a.example");
    expect(pageTitle({ title: "", url: "" }, "New tab")).toBe("New tab");
  });
});

describe("the import card (ADR-0073 D6)", () => {
  const sites = [
    { domain: "gmail.com", name: "Gmail", category: "mail" as const },
    { domain: "cmbchina.com", name: "招商银行", category: "bank" as const },
    { domain: "github.com", name: "GitHub", category: null },
    { domain: "feishu.cn", name: "飞书", category: null },
  ];

  test("mail, banks and sign-in providers come first and start unchecked; the rest start checked", () => {
    const groups = importGroups(sites, "");
    expect(groups.careful.map((site) => site.domain)).toEqual(["gmail.com", "cmbchina.com"]);
    expect(groups.other.map((site) => site.domain)).toEqual(["github.com", "feishu.cn"]);
    expect([...defaultImportChoice(sites)]).toEqual(["github.com", "feishu.cn"]);
  });

  test("the search finds sites by name or domain, in any case", () => {
    expect(importGroups(sites, "GIT").other.map((site) => site.domain)).toEqual(["github.com"]);
    expect(importGroups(sites, "飞书").other.map((site) => site.domain)).toEqual(["feishu.cn"]);
    expect(importGroups(sites, "cmb").careful.map((site) => site.domain)).toEqual(["cmbchina.com"]);
    expect(importGroups(sites, "nothing")).toEqual({ careful: [], other: [] });
  });
});
