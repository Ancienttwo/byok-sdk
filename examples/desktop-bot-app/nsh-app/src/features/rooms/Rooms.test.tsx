import { describe, expect, open, test } from "nsh/test";
import type { RoomSummary, RoomView } from "../../../../src/host/rooms/view.ts";
import { mainThread } from "../threads/testkit.ts";

type Call = { method: string; params: any };

const bot = (id: string, name: string) => ({
  id, name, role: "Helps", persona: "Short.", model: "claude", archived: false, state: "idle", pendingApprovals: 0, mainThreadId: `main:${id}`,
});
const BOTS = [bot("writer", "Writer"), bot("reader", "Reader")];
const ROOM: RoomSummary = { id: "room-1", name: "Launch", members: ["writer", "reader"], announcement: "Ship on Friday", at: Date.now() };

/** A started shell whose Host runs and keeps rooms in memory: `room.save` adds or edits one, `room.send` posts. */
function roomShell(calls: Call[], rooms: RoomSummary[], view: (roomId: string) => RoomView) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") {
          return { bots: BOTS, roles: [], models: [], groups: [], needsYou: 0, busy: false, ...(params?.botId ? mainThread(params.botId) : {}) };
        }
        if (method === "room.list") return rooms;
        if (method === "room.view") return view(params.roomId);
        if (method === "room.save") {
          const index = rooms.findIndex((room) => room.id === params.id);
          const saved = { id: params.id, name: params.name, members: params.members, announcement: params.announcement ?? null, at: null };
          if (index === -1) rooms.unshift(saved);
          else rooms[index] = saved;
          return null;
        }
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "routine.list") return [];
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        return null;
      },
    },
  };
}

const roomView = (room: RoomSummary, overrides: Partial<RoomView> = {}): RoomView => ({
  room,
  messages: [
    { id: "input:a1", from: "user", text: "@Writer draft the notes", late: false, at: Date.now() - 60_000 },
    { id: "m-2", from: "writer", text: "Here is the **draft**.", late: false, at: Date.now() - 30_000 },
    { id: "m-3", from: "reader", text: "Looks good.", late: true, at: Date.now() - 10_000 },
  ],
  earlier: 0,
  replying: [],
  ...overrides,
});

async function openApp(modules: ReturnType<typeof roomShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor("id:conv-bot-writer");
  return app;
}

describe("Rooms (#2713)", () => {
  test("the sidebar lists rooms; a room shows its announcement, messages and who is replying", async () => {
    const calls: Call[] = [];
    const app = await openApp(roomShell(calls, [ROOM], (roomId) => roomView({ ...ROOM, id: roomId }, { replying: ["reader"] })));
    await app.waitFor("id:room-row-room-1");
    expect(app.accessibility("id:room-row-room-1")?.label).toBe("Launch, 2 members");

    await app.press("id:room-row-room-1");
    await app.waitFor("id:room-section");
    expect(app.accessibility("id:room-row-room-1")?.selected).toBe(true);
    expect(app.shows("id:conversation-section")).toBe(false);
    expect(app.shows("id:room-announcement >> text:Ship on Friday")).toBe(true);
    expect(app.shows("id:room-message-m-2 >> text:Writer")).toBe(true);
    expect(app.shows("id:room-message-m-3-late")).toBe(true);
    expect(app.shows("id:room-replying >> text:Reader replying…")).toBe(true);
    expect(app.accessibility("id:room-header-members")?.label).toBe("2 members");

    // A Bot row leaves the room.
    await app.press("id:conv-bot-writer");
    await app.waitFor("id:conversation-section");
    expect(app.shows("id:room-section")).toBe(false);
  });

  test("a post addresses the members it mentions, keeps its action id on retry, and a chip adds a mention", async () => {
    const calls: Call[] = [];
    let sends = 0;
    const shell = roomShell(calls, [ROOM], (roomId) => roomView({ ...ROOM, id: roomId }));
    const call = shell["byok-nsh-adapter"]["ByokShell.call"];
    shell["byok-nsh-adapter"]["ByokShell.call"] = (method: string, params: any) => {
      if (method === "room.send") {
        calls.push({ method, params });
        sends += 1;
        if (sends === 1) throw Object.assign(new Error("Host restarting"), { code: "host_exited" });
        return null;
      }
      return call(method, params);
    };
    const app = await openApp(shell);
    await app.press("id:room-row-room-1");
    await app.waitFor("id:room-composer-input");
    expect(app.shows("id:room-section >> text:/^No one is mentioned/")).toBe(true);

    await app.press("id:room-mention-reader");
    expect(app.value("id:room-composer-input")).toBe("@Reader ");
    await app.type("id:room-composer-input", "check the numbers");
    expect(app.shows("id:room-section >> text:/^Asks Reader to reply\\./")).toBe(true);
    await app.press("id:room-send");
    await app.waitFor("id:room-composer-error");
    expect(app.value("id:room-composer-input")).toBe("@Reader check the numbers");
    await app.press("id:room-send");
    await app.waitUntil(() => app.value("id:room-composer-input") === "");

    await app.type("id:room-composer-input", "@all wrap up");
    await app.submit("id:room-composer-input");
    await app.waitUntil(() => app.value("id:room-composer-input") === "");

    const sent = calls.filter((entry) => entry.method === "room.send").map((entry) => entry.params);
    expect(sent.length).toBe(3);
    expect(sent[0]).toMatchObject({ roomId: "room-1", text: "@Reader check the numbers", mentions: ["reader"] });
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]).toMatchObject({ text: "@all wrap up", mentions: "all" });
    expect(sent[2].actionId === sent[0].actionId).toBe(false);
  });

  test("New Room saves a named room of the chosen Bots and opens it; Archive asks first", async () => {
    const calls: Call[] = [];
    const rooms: RoomSummary[] = [];
    const app = await openApp(roomShell(calls, rooms, (roomId) => roomView(rooms.find((room) => room.id === roomId)!, { messages: [] })));
    await app.waitFor("id:room-new");
    expect(app.shows("id:room-list >> text:No rooms yet")).toBe(true);

    await app.press("id:room-new");
    await app.waitFor("id:room-dialog");
    expect(app.accessibility("id:room-dialog-save")?.disabled).toBe(true);
    await app.type("id:room-dialog-name", "Research");
    await app.press("id:room-dialog-member-writer");
    await app.press("id:room-dialog-member-reader");
    await app.type("id:room-dialog-announcement", "Cite sources");
    await app.press("id:room-dialog-save");
    await app.waitFor("id:room-section");
    expect(app.shows("id:room-dialog")).toBe(false);

    const saved = calls.find((entry) => entry.method === "room.save")!.params;
    expect(saved).toMatchObject({ name: "Research", members: ["writer", "reader"], announcement: "Cite sources" });
    await app.waitFor(`id:room-row-${saved.id}`);
    expect(app.accessibility(`id:room-row-${saved.id}`)?.selected).toBe(true);

    app.onDialog(() => "Cancel");
    await app.press("id:room-more");
    await app.press("id:room-archive");
    expect(calls.some((entry) => entry.method === "room.archive")).toBe(false);
    app.onDialog(() => "Archive Room");
    await app.press("id:room-more");
    await app.press("id:room-archive");
    await app.waitFor("id:board-section");
    expect(calls.filter((entry) => entry.method === "room.archive").map((entry) => entry.params)).toEqual([{ id: saved.id }]);
  });
});
