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

  test("the pack group shows only when a saved pack exists", async () => {
    const app = await launch("empty");
    expect(app.shows("text:No folders added")).toBe(true);
    expect(app.shows("text:Skill packs")).toBe(false);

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

  test("a skill's row names the Bots that use it", async () => {
    const app = await launch("folders");
    const usage = "Used by Writer, Editor.";
    expect(app.shows(`id:skill-review >> text:${usage}`)).toBe(true);
  });

  test("the running action's button is busy, and every action is disabled", async () => {
    const app = await launch("folders");
    const cases = [["adding", "skills-add"], ["reloading", "skills-reload"]] as const;
    for (const [shown, running] of cases) {
      await app.press(`id:show-${shown}`);
      for (const id of ["skills-add", "skills-reload"]) {
        expect(app.enabled(`id:${id}`)).toBe(false);
        expect(app.accessibility(`id:${id}`)?.busy).toBe(id === running);
      }
    }
  });

  test("an error text or a Host refusal shows above the last list", async () => {
    const app = await launch("folders");
    const cases = [
      ["error", "The operation failed."],
      ["in use", "This change would remove a skill that is in use by Writer, Editor. Remove the skill from each Bot, wait for any active Turn to end, then try again."],
      ["conflict", skillsTranslations.en["skills.refusal.skill_library_revision_conflict"]],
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
    expect(app.shows("id:skills-agent-claude >> text:Claude Code")).toBe(true);
    expect(app.shows("id:skills-agent-claude >> text:Does not take Bot skills")).toBe(true);
    expect(app.shows("id:skills-agent-other >> text:Takes Bot skills")).toBe(true);
  });

  test("Remove names the row's entry, and the dialog shows the entry it was opened with, not the later row", async () => {
    const app = await launch("folders");
    await app.press("id:skill-review-remove");
    expect(called(app, "remove review")).toBe(true);

    await app.press("id:show-removing changed entry");
    await app.waitFor("id:skills-remove-dialog");
    expect(app.shows("id:skills-remove-entry >> text:review")).toBe(true);
    expect(app.shows("id:skills-remove-entry-status >> text:Missing")).toBe(true);
    expect(app.shows("id:skills-remove-entry >> text:path_not_found: no such folder")).toBe(true);
    expect(app.shows("id:skills-remove-entry >> text:entry_missing: no SKILL.md")).toBe(false);
    expect(app.shows("id:skill-review >> text:entry_missing: no SKILL.md")).toBe(true);
    await app.press("id:skills-remove-keep");
    await app.press("id:skills-remove-confirm");
    expect(called(app, "remove review", "keep", "confirm remove")).toBe(true);
  });

  test("an add draft shows the picked folder and its ID, and Add folder waits for it", async () => {
    const app = await launch("add draft");
    expect(app.shows("id:skills-add-draft >> text:Folder: /skills/new")).toBe(true);
    expect(app.value("id:skills-add-id")).toBe("new");
    expect(app.enabled("id:skills-add")).toBe(false);
    await app.press("id:skills-add-confirm");
    await app.press("id:skills-add-cancel");
    expect(called(app, "confirm add", "cancel add")).toBe(true);
  });

  test("long ids, paths and messages stay inside the panel", async () => {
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
