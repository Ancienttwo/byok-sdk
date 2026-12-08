import { describe, expect, open, test, type App } from "nsh/test";
import { skillsTranslations } from "./skillsLabels.ts";

const LONG = "long".repeat(32);
const en = skillsTranslations.en;

async function launch(shown: string, options: { width?: number; languages?: string[] } = {}): Promise<App> {
  const app = await open("./SkillsPanel.fixture.tsx", {
    platform: "macos", width: options.width ?? 1200, height: 1400, locale: "en-US",
    localeSettings: { languages: options.languages ?? ["en-US"] },
  });
  await app.press(`id:show-${shown}`);
  return app;
}

const called = (app: App, ...calls: string[]) => app.shows(`text:calls ${JSON.stringify(calls)}`);

describe("SkillsPanel (#2562 S3, #2700)", () => {
  test("a found folder says it is on this computer and keeps its path under Technical details, and a missing one says what it blocks", async () => {
    const app = await launch("folders");
    expect(app.shows("id:skill-notes >> text:On this computer")).toBe(true);
    expect(app.shows("id:skill-notes >> text:/^\\/skills\\/notes$/")).toBe(false);
    expect(app.shows("id:skill-notes-status >> text:✓")).toBe(true);
    expect(app.shows("id:skill-notes-status >> text:Found")).toBe(true);
    expect(app.shows("id:skill-notes >> text:Used by no Bot yet")).toBe(true);
    await app.press("id:skill-notes-details");
    expect(app.shows("id:skill-notes >> text:/^\\/skills\\/notes$/")).toBe(true);

    expect(app.shows("id:skill-review-status >> text:▲")).toBe(true);
    expect(app.shows("id:skill-review-status >> text:Folder missing")).toBe(true);
    expect(app.shows("id:skill-review >> text:path_not_found: no such folder")).toBe(false);
    await app.press("id:skill-review-details");
    expect(app.accessibility("id:skill-review-details")?.expanded).toBe(true);
    expect(app.shows("id:skill-review >> text:path_not_found: no such folder")).toBe(true);
  });

  test("a verified pack shows its version in its name and keeps its content hash under Technical details", async () => {
    const app = await launch("verified pack");
    expect(app.shows("id:skill-charts >> text:charts 1.2.0")).toBe(true);
    expect(app.shows("id:skill-charts >> text:Skill pack")).toBe(true);
    expect(app.shows("id:skill-charts-status >> text:Verified")).toBe(true);
    const hash = `sha256:${"a".repeat(64)}`;
    expect(app.shows(`id:skill-charts >> text:${hash}`)).toBe(false);
    await app.press("id:skill-charts-details");
    expect(app.shows(`id:skill-charts >> text:${hash}`)).toBe(true);
  });

  test("an empty library says so, and a saved pack shows in the library with its own status", async () => {
    const app = await launch("empty");
    expect(app.shows(`id:skills-library >> text:${en["skills.empty"]}`)).toBe(true);

    await app.press("id:show-saved pack");
    expect(app.shows(`text:${en["skills.empty"]}`)).toBe(false);
    expect(app.shows("id:skill-tables-status >> text:✕")).toBe(true);
    expect(app.shows("id:skill-tables-status >> text:Can’t be used")).toBe(true);
    await app.press("id:skill-tables-details");
    expect(app.shows("id:skill-tables >> text:pack_corrupt: wrong hash")).toBe(true);
  });

  test("the status glyphs colour only the skills that cannot be used", async () => {
    const app = await launch("saved pack");
    expect(app.accessibility("id:skill-notes-status")?.label).toContain("Found");
    expect(app.accessibility("id:skill-tables-status")?.label).toContain("Can’t be used");
    await app.press("id:show-folders");
    expect(app.accessibility("id:skill-review-status")?.label).toContain("Folder missing");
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

  test("Locate shows only on a folder skill that no longer verifies, names its skill, and calls back (#2704)", async () => {
    const app = await launch("folders");
    expect(app.shows("id:skill-notes-locate")).toBe(false);
    expect(app.accessibility("id:skill-review-locate")?.label).toBe("Locate the folder of review");
    await app.press("id:skill-review-locate");
    expect(called(app, "locate review")).toBe(true);
    await app.press("id:show-broken kinds");
    // An invalid folder can be pointed elsewhere too; a pack has no folder to locate.
    expect(app.shows("id:skill-review-locate")).toBe(true);
    expect(app.shows("id:skill-tables-locate")).toBe(false);
    await app.press("id:show-locating");
    expect(app.enabled("id:skill-review-locate")).toBe(false);
    expect(app.enabled("id:skills-add")).toBe(false);
    expect(app.enabled("id:skill-review-remove")).toBe(false);
  });

  test("a skill's row names the Bots that use it, and a broken skill says they cannot start work", async () => {
    const app = await launch("folders");
    const usage = "Used by Writer, Editor, which can’t start work until you fix or remove this skill";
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

  test("an error text or a refusal shows above the library", async () => {
    const app = await launch("folders");
    const cases = [
      ["error", "The operation failed."],
      ["in use", "Writer, Editor still use this skill. Turn it off in each Bot’s settings, wait for any work in progress to finish, then try again."],
      ["conflict", en["skills.refusal.skill_library_revision_conflict"]],
      ["failed check", "The skill did not pass the check, so nothing changed. no SKILL.md"],
    ] as const;
    for (const [shown, text] of cases) {
      await app.press(`id:show-${shown}`);
      expect(app.accessibility("id:skills-error")?.role).toBe("alert");
      expect(app.shows(`id:skills-error >> text:${text}`)).toBe(true);
      expect(app.shows("id:skill-notes")).toBe(true);
      expect(app.enabled("id:skills-reload")).toBe(true);
    }
  });

  test("the agents section shows the capability it is given, whatever the agent's name", async () => {
    const app = await launch("loading");
    expect(app.shows("text:Claude, Codex and Antigravity also use skills you installed yourself.")).toBe(true);
    expect(app.shows(`id:skills-agents >> text:${en["skills.agentsTitle"]}`)).toBe(true);
    expect(app.shows("id:skills-agent-claude >> text:Claude Code")).toBe(true);
    expect(app.shows("id:skills-agent-claude >> text:Not yet")).toBe(true);
    expect(app.shows("id:skills-agent-other >> text:Yes")).toBe(true);
  });

  test("Remove names the row's entry, and the dialog shows the entry it was opened with, not the later row", async () => {
    const app = await launch("folders");
    await app.press("id:skill-review-remove");
    expect(called(app, "remove review")).toBe(true);

    await app.press("id:show-removing changed entry");
    await app.waitFor("id:skills-remove-dialog");
    expect(app.shows("id:skills-remove-entry >> text:review")).toBe(true);
    expect(app.shows("id:skills-remove-entry-status >> text:Folder missing")).toBe(true);
    expect(app.shows("id:skills-remove-entry-status >> text:Can’t be used")).toBe(false);
    expect(app.shows("id:skill-review-status >> text:Can’t be used")).toBe(true);
    // The dialog shows the entry alone: no Remove and no Technical details of its own.
    expect(app.shows("id:skills-remove-entry-remove")).toBe(false);
    expect(app.shows("id:skills-remove-entry-details")).toBe(false);
    await app.press("id:skills-remove-keep");
    await app.press("id:skills-remove-confirm");
    expect(called(app, "remove review", "keep", "confirm remove")).toBe(true);
  });

  test("an add draft names the picked folder, not its path, and Add folder waits for it", async () => {
    const app = await launch("add draft");
    expect(app.shows("id:skills-add-draft >> text:Folder “new”")).toBe(true);
    expect(app.shows("id:skills-add-draft >> text:/^\\/skills\\/new$/")).toBe(false);
    expect(app.value("id:skills-add-id")).toBe("new");
    expect(app.enabled("id:skills-add")).toBe(false);
    await app.press("id:skills-add-confirm");
    await app.press("id:skills-add-cancel");
    expect(called(app, "confirm add", "cancel add")).toBe(true);
  });

  test("long ids, paths and messages stay inside the page", async () => {
    const app = await launch("long", { width: 560 });
    const right = (selector: string) => {
      const box = app.layout(selector);
      expect(box === null).toBe(false);
      return box!.x + box!.width;
    };
    const edge = right("id:settings-skills-card");
    expect(edge).toBeLessThanOrEqual(560);
    const row = `id:skill-${LONG}`;
    await app.press(`${row}-details`);
    for (const selector of [
      `${row} >> text:${LONG}`,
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
    const { en: english, ...others } = skillsTranslations;
    for (const labels of Object.values(others)) {
      for (const [key, text] of Object.entries(labels)) {
        expect(argumentsIn(text)).toEqual(argumentsIn(english[key as keyof typeof english]));
      }
    }
  });
});
