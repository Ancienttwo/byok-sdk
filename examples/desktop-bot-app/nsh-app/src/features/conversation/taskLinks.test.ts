import { describe, expect, test } from "nsh/test";
import { linkTasks, taskOfLink, type TaskRef } from "./taskLinks.ts";

const EV: TaskRef = { botId: "cap", threadId: "t/1", title: "新能源车市场调研" };
const EV_PRICES: TaskRef = { botId: "cap", threadId: "t2", title: "新能源车市场调研 价格" };

describe("task names in a reply (owner 2026-12-12)", () => {
  test("links every named task, the longer title first, and the link opens that task", () => {
    const tasks = [EV_PRICES, EV];
    const out = linkTasks("- 新能源车市场调研 价格：好了\n- 新能源车市场调研：需要你", tasks);
    expect(out).toBe(
      "- [新能源车市场调研 价格](byok-task:cap/t2)：好了\n- [新能源车市场调研](byok-task:cap/t%2F1)：需要你",
    );
    expect(taskOfLink("byok-task:cap/t%2F1")).toEqual({ botId: "cap", threadId: "t/1" });
    expect(taskOfLink("https://example.test/a")).toBeNull();
  });

  test("leaves code and links the Bot wrote as written", () => {
    const text = "`新能源车市场调研` and [新能源车市场调研](https://example.test) then 新能源车市场调研";
    expect(linkTasks(text, [EV])).toBe(
      "`新能源车市场调研` and [新能源车市场调研](https://example.test) then [新能源车市场调研](byok-task:cap/t%2F1)",
    );
    expect(linkTasks(text, [])).toBe(text);
  });
});
