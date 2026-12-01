import { signal, Text, View } from "nsh";
import type { SkillBot, SkillsLibraryView, SkillsMutationResult } from "../../../../src/host/settings/types.ts";
import { t } from "../../i18n.ts";
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, Separator, Spinner, type BadgeVariant,
} from "../../ui/index.ts";

type Skill = SkillsLibraryView["skills"][number];
type SkillsFailure = string | Exclude<SkillsMutationResult, { readonly ok: true }>;

export interface SkillsPanelProps {
  /** The last list that was read. Without a list, the panel is loading until `failure` is set. */
  library: SkillsLibraryView | undefined;
  /** The one action that is running. */
  running: "add" | "reload" | { readonly remove: string } | null;
  /** The Host's refusal, or an error text that is already in the app language. */
  failure: SkillsFailure | null;
  /** Whether the deployment serves skill packs. A saved pack shows even when it does not. */
  servesPacks: boolean;
  agents: readonly { readonly name: string; readonly takesBotSkills: boolean }[];
  /** The owner opens the native folder picker. */
  onAddFolder: () => void;
  /** Runs only after the user confirms. */
  onRemove: (id: string) => void;
  onReload: () => void;
}

const STATUS_BADGE = {
  verified: { variant: "success", symbol: "✓" },
  missing: { variant: "warning", symbol: "!" },
  invalid: { variant: "danger", symbol: "✕" },
} as const satisfies Record<Skill["status"], { variant: BadgeVariant; symbol: string }>;

const botNames = (bots: readonly SkillBot[]) => bots.map(({ name }) => name).join(", ");

/** Each Host read returns new objects, so an entry is the same while its id, source and verified content are the same. */
const entryIdentity = (skill: Skill) =>
  JSON.stringify([skill.id, skill.source, skill.status === "verified" ? skill.contentHash : null]);

const brokenSkill = (skill: Skill) => (skill.status === "verified" ? null : skill);

function sourceLines(skill: Skill): readonly string[] {
  if ("path" in skill.source) return [t("skills.folder", { path: skill.source.path })];
  const lines = [t("skills.pack", { pack: skill.source.pack })];
  if (skill.status !== "verified") return lines;
  if (skill.packVersion !== undefined) lines.push(t("skills.packVersion", { version: skill.packVersion }));
  return [...lines, t("skills.contentHash", { hash: skill.contentHash })];
}

function failureText(failure: SkillsFailure): string {
  if (typeof failure === "string") return failure;
  switch (failure.code) {
    case "skill_in_use":
      return t("skills.refusal.skill_in_use", { bots: botNames(failure.bots) });
    case "skill_already_saved":
    case "skill_library_full":
    case "skill_library_revision_conflict":
    case "skill_not_saved":
      return t(`skills.refusal.${failure.code}`);
    default:
      return t("skills.refusal.check", { code: failure.code, message: failure.message });
  }
}

function SkillRow(props: { skill: Skill; removing: boolean; disabled: boolean; onRemove: () => void }) {
  const badge = () => STATUS_BADGE[props.skill.status];
  const used = () => props.skill.usedByBots.length > 0;
  return (
    <View testID={`skill-${props.skill.id}`} class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground">{props.skill.id}</Text>
        <View class="shrink-0">
          <Badge
            testID={`skill-${props.skill.id}-status`}
            variant={badge().variant}
            symbol={badge().symbol}
            label={t(`skills.status.${props.skill.status}`)}
          />
        </View>
      </View>
      <View selectable class="gap-1">
        <Each of={sourceLines(props.skill)} key="index">
          {(line) => <Text class="text-xs text-muted-foreground">{line()}</Text>}
        </Each>
      </View>
      <If when={brokenSkill(props.skill)}>
        {(broken) => (
          <View class="gap-1">
            <View selectable>
              <Text class="text-xs text-destructive">{t("common.fact", { label: broken().code, value: broken().message })}</Text>
            </View>
            <Text class="text-xs text-foreground">{t("skills.blocksTurns")}</Text>
          </View>
        )}
      </If>
      <Text class="text-xs text-muted-foreground">
        {used() ? t("skills.usedBy", { bots: botNames(props.skill.usedByBots) }) : t("skills.unused")}
      </Text>
      <View class="flex-row items-center gap-2">
        <Button
          testID={`skill-${props.skill.id}-remove`}
          size="sm"
          variant="ghost"
          loading={props.removing}
          disabled={props.disabled || used()}
          accessibilityLabel={t("skills.removeNamed", { id: props.skill.id })}
          onPress={props.onRemove}
        >
          {t("skills.remove")}
        </Button>
      </View>
    </View>
  );
}

function SkillGroup(props: {
  title: string;
  empty: string;
  skills: readonly Skill[];
  running: SkillsPanelProps["running"];
  onRemove: (skill: Skill) => void;
}) {
  const removing = (id: string) => typeof props.running === "object" && props.running?.remove === id;
  return (
    <View class="gap-3">
      <Separator />
      <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">{props.title}</Text>
      <If
        when={props.skills.length > 0}
        else={<Text class="text-sm text-muted-foreground">{props.empty}</Text>}
      >
        <View role="list" accessibilityLabel={props.title} class="gap-3">
          <Each of={props.skills} key={(skill) => skill.id}>
            {(skill, index) => (
              <View class="gap-3">
                <If when={index() > 0}><Separator /></If>
                <SkillRow
                  skill={skill()}
                  removing={removing(skill().id)}
                  disabled={props.running !== null}
                  onRemove={() => props.onRemove(skill())}
                />
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function AgentsGroup(props: Pick<SkillsPanelProps, "agents">) {
  return (
    <View testID="skills-agents" class="gap-3">
      <Separator />
      <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">{t("settings.agents")}</Text>
      <Text class="text-xs text-muted-foreground">{t("skills.agentsNote")}</Text>
      <Each of={props.agents} key={(agent) => agent.name}>
        {(agent) => (
          <View testID={`skills-agent-${agent().name}`} class="flex-row items-center gap-2">
            <Text class="flex-1 min-w-0 text-sm text-foreground">{agent().name}</Text>
            <View class="shrink-0">
              <Badge
                variant={agent().takesBotSkills ? "success" : "neutral"}
                symbol={agent().takesBotSkills ? "✓" : "–"}
                label={t(agent().takesBotSkills ? "skills.agentSupported" : "skills.agentUnsupported")}
              />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}

/**
 * Settings > Skills: the Host's skills library. The owner reads it, runs the actions and keeps their state, and calls
 * `loadSkillsTranslations()` first. The panel keeps only the open confirmation.
 */
export function SkillsPanel(props: SkillsPanelProps) {
  /** The entry as it was when the confirmation opened. */
  const asked = signal<Skill | null>(null);
  const folders = () => props.library?.skills.filter(({ source }) => "path" in source) ?? [];
  const packs = () => props.library?.skills.filter(({ source }) => "pack" in source) ?? [];
  const loading = () => props.library === undefined && props.failure === null;
  /** The skill that Confirm may remove, or `null`: the props can change while the confirmation is open. */
  const removable = () => {
    const opened = asked();
    if (opened === null || props.running !== null) return null;
    const current = props.library?.skills.find(({ id }) => id === opened.id);
    if (current === undefined || current.usedByBots.length > 0) return null;
    return entryIdentity(current) === entryIdentity(opened) ? current : null;
  };
  const confirm = () => {
    const skill = removable();
    if (skill === null) return;
    asked.set(null);
    props.onRemove(skill.id);
  };

  return (
    <View>
      <Card testID="settings-skills-card">
        <CardHeader>
          <CardTitle>{t("skills.title")}</CardTitle>
          <CardDescription>{t("skills.description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="skills-reload"
              size="sm"
              variant="outline"
              loading={props.running === "reload"}
              disabled={props.running !== null || loading()}
              onPress={props.onReload}
            >
              {t("skills.reload")}
            </Button>
            <Button
              testID="skills-add"
              size="sm"
              loading={props.running === "add"}
              disabled={props.running !== null || props.library === undefined}
              onPress={props.onAddFolder}
            >
              {t("skills.add")}
            </Button>
          </View>
          <If when={loading()}><Spinner label={t("skills.loading")} /></If>
          <If when={props.failure}>
            {(failure) => (
              <View testID="skills-error" role="alert">
                <Text class="text-sm text-destructive">{failureText(failure())}</Text>
              </View>
            )}
          </If>
          <If when={props.library}>
            <SkillGroup
              title={t("skills.folders")}
              empty={t("skills.foldersEmpty")}
              skills={folders()}
              running={props.running}
              onRemove={(skill) => asked.set(skill)}
            />
          </If>
          <If when={props.library !== undefined && (props.servesPacks || packs().length > 0)}>
            <SkillGroup
              title={t("skills.packs")}
              empty={t("skills.packsEmpty")}
              skills={packs()}
              running={props.running}
              onRemove={(skill) => asked.set(skill)}
            />
          </If>
          <AgentsGroup agents={props.agents} />
        </CardContent>
      </Card>
      <Dialog
        testID="skills-remove-dialog"
        role="alertdialog"
        open={asked() !== null}
        title={t("skills.confirmTitle")}
        description={asked() === null ? undefined : t("skills.confirmDetail", { id: asked()!.id })}
        onOpenChange={(open) => {
          if (!open) asked.set(null);
        }}
        footer={
          <View class="flex-row items-center gap-2">
            <Button testID="skills-remove-cancel" variant="outline" size="sm" onPress={() => asked.set(null)}>
              {t("common.cancel")}
            </Button>
            <Button testID="skills-remove-confirm" variant="danger" size="sm" disabled={removable() === null} onPress={confirm}>
              {t("skills.confirm")}
            </Button>
          </View>
        }
      />
    </View>
  );
}
