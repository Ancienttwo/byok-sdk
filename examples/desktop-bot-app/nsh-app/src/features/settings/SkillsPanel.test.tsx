import { describe, expect, open, test, type App } from "nsh/test";
import { skillsTranslations } from "./skillsLabels.ts";

const BLOCKS_TURNS = "A Bot that uses this skill cannot start a Turn until the skill verifies or is removed from the Bot.";
const LONG = "long".repeat(32);

async function launch(shown: string, options: { width?: number; languages?: string[] } = {}): Promise<App> {
  const app = await open("./SkillsPanel.fixture.tsx", {
    platform: "macos", width: options.width ?? 1200, height: 1400, locale: "en-US",
    localeSettings: { languages: options.languages ?? ["en-US"] },
  });
  await app.press(`id:show-${shown}`);
  return app;
}

const called = (app: App, ...calls: string[]) => app.shows(`text:calls ${JSON.stringify(calls)}`);

describe("SkillsPanel (#2562 S3)", () => {
  test("a verified folder shows its path, and a missing one also shows its error and what it blocks", async () => {
    const app = await launch("folders");
    expect(app.shows("id:skill-notes >> text:Folder: /skills/notes")).toBe(true);
    expect(app.shows("id:skill-notes-status >> text:✓")).toBe(true);
    expect(app.shows("id:skill-notes-status >> text:Verified")).toBe(true);
    expect(app.shows("id:skill-notes >> text:No Bot uses this skill.")).toBe(true);
    expect(app.shows(`id:skill-notes >> text:${BLOCKS_TURNS}`)).toBe(false);

    expect(app.shows("id:skill-review-status >> text:!")).toBe(true);
    expect(app.shows("id:skill-review-status >> text:Missing")).toBe(true);
    expect(app.shows("id:skill-review >> text:path_not_found: no such folder")).toBe(true);
    expect(app.shows(`id:skill-review >> text:${BLOCKS_TURNS}`)).toBe(true);
  });

  test("a verified pack shows its version and content hash", async () => {
    const app = await launch("verified pack");
    for (const line of ["Pack: charts-pack", "Version: 1.2.0", `Content hash: sha256:${"a".repeat(64)}`]) {
      expect(app.shows(`id:skill-charts >> text:${line}`)).toBe(true);
    }
  });

  test("the pack group is hidden without served packs, but a saved pack always shows", async () => {
    const app = await launch("empty");
    expect(app.shows("text:No folders added")).toBe(true);
    expect(app.shows("text:Skill packs")).toBe(false);

    await app.press("id:show-empty with packs");
    expect(app.shows("text:No skill packs in the library")).toBe(true);

    await app.press("id:show-saved pack");
    expect(app.shows("text:Skill packs")).toBe(true);
    expect(app.shows("id:skill-tables-status >> text:✕")).toBe(true);
    expect(app.shows("id:skill-tables-status >> text:Invalid")).toBe(true);
    expect(app.shows("id:skill-tables >> text:pack_corrupt: wrong hash")).toBe(true);
  });

  test("the first read shows as loading, and its failure leaves only Reload", async () => {
    const app = await launch("loading");
    expect(app.shows("text:Loading skills…")).toBe(true);
    expect(app.enabled("id:skills-reload")).toBe(false);
    expect(app.enabled("id:skills-add")).toBe(false);

    await app.press("id:show-first read failed");
    expect(app.shows("text:Loading skills…")).toBe(false);
    expect(app.shows("id:skills-error >> text:The operation failed.")).toBe(true);
    expect(app.enabled("id:skills-add")).toBe(false);
    await app.press("id:skills-reload");
    expect(called(app, "reload")).toBe(true);
  });

  test("Add folder only calls back", async () => {
    const app = await launch("folders");
    await app.press("id:skills-add");
    expect(called(app, "add")).toBe(true);
  });

  test("Remove asks first: Escape and Cancel keep the skill, and the confirmation sends its id", async () => {
    const app = await launch("folders");
    const closed = () => app.waitFor("id:skills-remove-dialog", { state: "gone" });
    const ask = async () => {
      await app.press("label:Remove notes…");
      await app.waitFor("id:skills-remove-dialog");
    };
    await ask();
    expect(app.accessibility("id:skills-remove-dialog")?.role).toBe("alertdialog");
    expect(app.shows("text:This only takes notes out of the library. It never deletes the folder or the skill pack.")).toBe(true);
    await app.keyboard.press("escape");
    await closed();
    await ask();
    await app.press("id:skills-remove-cancel");
    await closed();
    expect(called(app)).toBe(true);

    await ask();
    await app.press("id:skills-remove-confirm");
    await closed();
    expect(called(app, "remove notes")).toBe(true);
  });

  test("the open confirmation removes only the idle, unused entry that it was opened for", async () => {
    const app = await launch("folders");
    const ask = async () => {
      await app.press("id:show-folders");
      await app.press("id:skill-notes-remove");
      await app.waitFor("id:skills-remove-dialog");
      expect(app.enabled("id:skills-remove-confirm")).toBe(true);
    };
    const closed = () => app.waitFor("id:skills-remove-dialog", { state: "gone" });
    const changes = [
      ["mod+1", "an action starts"],
      ["mod+2", "the skill is gone"],
      ["mod+3", "the entry has another source"],
      ["mod+4", "the entry has other content"],
      ["mod+5", "a Bot uses the skill"],
    ] as const;
    for (const [keys] of changes) {
      await ask();
      await app.keyboard.press(keys);
      expect(app.enabled("id:skills-remove-confirm")).toBe(false);
      await expect(app.press("id:skills-remove-confirm")).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
      await app.press("id:skills-remove-cancel");
      await closed();
      expect(called(app)).toBe(true);
    }

    // A new read of the same entry has new objects.
    await ask();
    await app.keyboard.press("mod+6");
    await app.press("id:skills-remove-confirm");
    await closed();
    expect(called(app, "remove notes")).toBe(true);
  });

  test("a skill that Bots use cannot be removed, and its row names them", async () => {
    const app = await launch("folders");
    expect(app.enabled("id:skill-notes-remove")).toBe(true);
    expect(app.enabled("id:skill-review-remove")).toBe(false);
    const usage = "Used by Writer, Editor. Remove this skill from each Bot before you remove it from the library.";
    expect(app.shows(`id:skill-review >> text:${usage}`)).toBe(true);
  });

  test("the running action's button is busy, and every action is disabled", async () => {
    const app = await launch("folders");
    const cases = [["adding", "skills-add"], ["reloading", "skills-reload"], ["removing", "skill-notes-remove"]] as const;
    for (const [shown, running] of cases) {
      await app.press(`id:show-${shown}`);
      for (const id of ["skills-add", "skills-reload", "skill-notes-remove"]) {
        expect(app.enabled(`id:${id}`)).toBe(false);
        expect(app.accessibility(`id:${id}`)?.busy).toBe(id === running);
      }
    }
    // Another row stays disabled, but it is not busy.
    expect(app.enabled("id:skill-tables-remove")).toBe(false);
    expect(app.accessibility("id:skill-tables-remove")?.busy).toBe(false);
  });

  test("an error text or a Host refusal shows above the last list", async () => {
    const app = await launch("folders");
    const cases = [
      ["error", "The operation failed."],
      ["in use", "This change would remove a skill that is in use by Writer, Editor. Remove the skill from each Bot, wait for any active Turn to end, then try again."],
      ["conflict", "The library changed. Reload it, then try again."],
      ["failed check", "The skill did not pass the check, so nothing changed. entry_missing: no SKILL.md"],
    ] as const;
    for (const [shown, text] of cases) {
      await app.press(`id:show-${shown}`);
      expect(app.accessibility("id:skills-error")?.role).toBe("alert");
      expect(app.shows(`id:skills-error >> text:${text}`)).toBe(true);
      expect(app.shows("id:skill-notes")).toBe(true);
      expect(app.enabled("id:skills-reload")).toBe(true);
    }
  });

  test("the Agents group shows the capability it is given, whatever the agent's name", async () => {
    const app = await launch("loading");
    expect(app.shows("text:Claude Code and Codex also load your own skills.")).toBe(true);
    expect(app.shows("id:skills-agent-Claude Code >> text:Does not take Bot skills")).toBe(true);
    expect(app.shows("id:skills-agent-Other agent >> text:Takes Bot skills")).toBe(true);
  });

  test("long ids, paths and messages stay inside the panel and the confirmation", async () => {
    const app = await launch("long", { width: 560 });
    const right = (selector: string) => {
      const box = app.layout(selector);
      expect(box === null).toBe(false);
      return box!.x + box!.width;
    };
    const edge = right("id:settings-skills-card");
    expect(edge).toBeLessThanOrEqual(560);
    const row = `id:skill-${LONG}`;
    for (const selector of [
      `${row} >> text:${LONG}`,
      `${row} >> text:Folder: /${LONG}`,
      `${row} >> text:path_unsafe: unsafe ${LONG}`,
      `${row}-status`,
      "id:skills-error",
    ]) {
      expect(right(selector)).toBeLessThanOrEqual(edge);
    }
    await app.press(`${row}-remove`);
    await app.waitFor("id:skills-remove-confirm");
    const detail = `text:This only takes ${LONG} out of the library. It never deletes the folder or the skill pack.`;
    expect(right(detail)).toBeLessThanOrEqual(560);
  });

  test("the Chinese labels show, and each language has the same arguments", async () => {
    const app = await launch("folders", { languages: ["zh-Hans"] });
    expect(app.shows("text:添加文件夹…")).toBe(true);
    await app.setLocaleSettings({ languages: ["zh-Hant"] });
    await app.waitFor("text:新增資料夾…");

    const argumentsIn = (text: string) => [...text.matchAll(/%\{([^}]+)\}/g)].map((match) => match[1]).sort();
    const { en, ...others } = skillsTranslations;
    for (const labels of Object.values(others)) {
      for (const [key, text] of Object.entries(labels)) {
        expect(argumentsIn(text)).toEqual(argumentsIn(en[key as keyof typeof en]));
      }
    }
  });
});
