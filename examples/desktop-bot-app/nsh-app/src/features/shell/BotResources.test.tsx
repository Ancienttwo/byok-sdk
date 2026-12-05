import { describe, expect, open, test } from "nsh/test";
import type { BotResourcesView, BotResourceView } from "../../../../src/bridge/domains/bot.ts";
import { mainThread } from "../threads/testkit.ts";

type Call = { method: string; params: any };

const WRITER = {
  id: "writer", name: "Writer", role: "Writes", persona: "Short.", model: "pi", archived: false, state: "idle", pendingApprovals: 0,
  mainThreadId: "main:writer",
};

function folder(overrides: Partial<BotResourceView> = {}): BotResourceView {
  return { id: "r1", kind: "folder", name: "notes", path: "/Users/me/notes", access: "read", added: 1, available: true, ...overrides };
}

function profileShell(calls: Call[], resources: () => BotResourcesView, answer: (method: string, params: any) => unknown = () => null) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") {
          return { bots: [WRITER], roles: [], models: [], groups: [], needsYou: 0, busy: false, ...(params?.botId ? mainThread(params.botId) : {}) };
        }
        if (method === "activity.cards") return [];
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "routine.list") return [];
        if (method === "bot.autonomy") return { autonomy: "observe", suggested: [] };
        if (method === "room.list") return [];
        if (method === "bot.resources") return resources();
        return answer(method, params);
      },
    },
  };
}

async function openProfile(modules: ReturnType<typeof profileShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor("id:conv-bot-writer");
  await app.press("id:conv-bot-writer");
  await app.keyboard.press("mod+alt+2");
  return app;
}

const count = (calls: Call[], method: string) => calls.filter((entry) => entry.method === method).length;

describe("Profile › Workspace: folders and files (#2713)", () => {
  test("links a picked folder read-only, lets the Bot edit it, and unlinks it after a confirmation", async () => {
    const calls: Call[] = [];
    let resources: BotResourceView[] = [];
    const shell = profileShell(calls, () => ({ supported: true, resources }), (method, params) => {
      if (method === "shell.pickFolder") return count(calls, "shell.pickFolder") === 1 ? null : { path: "/Users/me/notes" };
      if (method === "bot.linkFolder") resources = [folder({ id: params.resourceId, access: params.access })];
      if (method === "bot.setFolderAccess") resources = resources.map((entry) => ({ ...entry, access: params.access }));
      if (method === "bot.removeResource") resources = [];
      return null;
    });
    const app = await openProfile(shell);
    await app.waitFor("id:inspector-resources-link");
    expect(app.shows("id:inspector-resources >> text:None")).toBe(true);
    // A cancelled picker links nothing.
    await app.press("id:inspector-resources-link");
    await app.waitUntil(() => count(calls, "shell.pickFolder") === 1 && app.enabled("id:inspector-resources-link"));
    expect(count(calls, "bot.linkFolder")).toBe(0);

    await app.press("id:inspector-resources-link");
    await app.waitUntil(() => count(calls, "bot.linkFolder") === 1);
    const linked = calls.find((entry) => entry.method === "bot.linkFolder")!.params;
    expect(linked).toMatchObject({ botId: "writer", path: "/Users/me/notes", access: "read" });
    const row = `id:inspector-resource-${linked.resourceId}`;
    await app.waitFor(row);
    expect(app.shows(`${row} >> text:notes`)).toBe(true);
    expect(app.shows(`${row} >> text:/^\\/Users\\/me\\/notes$/`)).toBe(true);
    expect(app.accessibility(`${row}-write`)?.checked).toBe("false");

    await app.press(`${row}-write`);
    await app.waitUntil(() => app.accessibility(`${row}-write`)?.checked === "true");
    expect(calls.filter((entry) => entry.method === "bot.setFolderAccess").map((entry) => entry.params))
      .toEqual([{ botId: "writer", resourceId: linked.resourceId, access: "write" }]);

    app.onDialog(() => "Cancel");
    await app.press(`${row}-remove`);
    expect(count(calls, "bot.removeResource")).toBe(0);
    app.onDialog(() => "Unlink");
    await app.press(`${row}-remove`);
    await app.waitUntil(() => count(calls, "bot.removeResource") === 1);
    await app.waitUntil(() => !app.shows(row));
  });

  test("adds a picked file, shows a missing folder, and shows a refusal in words", async () => {
    const calls: Call[] = [];
    const resources = [folder({ available: false })];
    const shell = profileShell(calls, () => ({ supported: true, resources }), (method) => {
      if (method === "shell.pickFile") return { path: "/Users/me/link.md" };
      if (method === "bot.addFile") return { ok: false, code: "resource_path_refused", message: "/Users/me/link.md is a link" };
      return null;
    });
    const app = await openProfile(shell);
    await app.waitFor("id:inspector-resource-r1-missing");
    expect(app.shows("id:inspector-resource-r1 >> text:Missing")).toBe(true);
    await app.press("id:inspector-resources-add");
    await app.waitFor("id:inspector-resources-error");
    expect(app.shows("id:inspector-resources-error >> text:/^This can't be added/")).toBe(true);
    expect(calls.find((entry) => entry.method === "bot.addFile")!.params).toMatchObject({ botId: "writer", path: "/Users/me/link.md" });
  });

  test("a Bot on a model without a file scope shows why, and nothing can be added", async () => {
    const calls: Call[] = [];
    const app = await openProfile(profileShell(calls, () => ({ supported: false, resources: [] })));
    await app.waitFor("id:inspector-resources-unsupported");
    expect(app.shows("id:inspector-resources >> text:/^Only a Pi model/")).toBe(true);
    expect(app.shows("id:inspector-resources-link")).toBe(false);
    expect(app.shows("id:inspector-resources-add")).toBe(false);
  });
});
