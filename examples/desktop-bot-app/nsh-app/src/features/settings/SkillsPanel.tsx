import { cleanup, Text, View, type ViewRef } from "nsh";
import type { SkillBot, SkillsLibraryView, SkillsMutationResult } from "../../../../src/host/settings/types.ts";
import { t } from "../../i18n.ts";
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, Field, Input, Separator, Spinner,
  type BadgeVariant,
} from "../../ui/index.ts";

export type Skill = SkillsLibraryView["skills"][number];
export type SkillsFailure = string | Exclude<SkillsMutationResult, { readonly ok: true }>;

export interface SkillsPanelProps {
  /** The last list that was read. Without a list, the panel is loading until `failure` is set. */
  library: SkillsLibraryView | undefined;
  /** The one action that is running. `add` covers the folder picker and the Host's add. */
  running: "add" | "reload" | "remove" | null;
  /** The Host's refusal, or an error text that is already in the app language. */
  failure: SkillsFailure | null;
  agents: readonly { readonly id: string; readonly name: string; readonly takesBotSkills: boolean }[];
  /** The picked folder and the id the owner types for it; null while no folder is picked. */
  addDraft: { readonly path: string; readonly id: string } | null;
  /** The entry as it was when the owner opened Remove; the dialog shows only this one. */
  removing: Skill | null;
  /** The owner opens the native folder picker. */
  onAddFolder: () => void;
  onAddIdChange: (id: string) => void;
  onConfirmAdd: () => void;
  onCancelAdd: () => void;
  onReload: () => void;
  onRemove: (skill: Skill) => void;
  onConfirmRemove: () => void;
  onCancelRemove: () => void;
}

const STATUS_BADGE = {
  verified: { variant: "success", symbol: "✓" },
  missing: { variant: "warning", symbol: "!" },
  invalid: { variant: "danger", symbol: "✕" },
} as const satisfies Record<Skill["status"], { variant: BadgeVariant; symbol: string }>;

const botNames = (bots: readonly SkillBot[]) => bots.map(({ name }) => name).join(", ");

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
      return t(`skills.refusal.${failure.code}`);
    default:
      return t("skills.refusal.check", { code: failure.code, message: failure.message });
  }
}

function SkillRow(props: { skill: Skill; testID: string; removeDisabled?: boolean; onRemove?: (restoreFocus: () => void) => void }) {
  const badge = () => STATUS_BADGE[props.skill.status];
  const used = () => props.skill.usedByBots.length > 0;
  let removeButton: ViewRef | undefined;
  cleanup(() => {
    removeButton = undefined;
  });
  return (
    <View testID={props.testID} class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground">{props.skill.id}</Text>
        <View class="shrink-0">
          <Badge
            testID={`${props.testID}-status`}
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
      <If when={props.onRemove !== undefined}>
        <View class="flex-row items-center gap-2">
          <Button
            testID={`${props.testID}-remove`}
            size="sm"
            variant="ghost"
            disabled={props.removeDisabled}
            accessibilityLabel={t("skills.removeNamed", { id: props.skill.id })}
            ref={(node) => {
              removeButton = node;
            }}
            onPress={() => props.onRemove?.(() => removeButton?.focus())}
          >
            {t("skills.remove")}
          </Button>
        </View>
      </If>
    </View>
  );
}

function SkillGroup(props: {
  title: string;
  skills: readonly Skill[];
  empty?: string;
  removeDisabled: boolean;
  onRemove: (skill: Skill, restoreFocus: () => void) => void;
}) {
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
                  testID={`skill-${skill().id}`}
                  removeDisabled={props.removeDisabled}
                  onRemove={(restoreFocus) => props.onRemove(skill(), restoreFocus)}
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
      <Each of={props.agents} key={(agent) => agent.id}>
        {(agent) => (
          <View testID={`skills-agent-${agent().id}`} class="flex-row items-center gap-2">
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

function AddDraft(props: Pick<SkillsPanelProps, "running" | "onAddIdChange" | "onConfirmAdd" | "onCancelAdd"> & {
  draft: NonNullable<SkillsPanelProps["addDraft"]>;
}) {
  return (
    <View testID="skills-add-draft" class="gap-3">
      <Separator />
      <View selectable>
        <Text class="text-xs text-muted-foreground">{t("skills.folder", { path: props.draft.path })}</Text>
      </View>
      <Field label={t("skills.id")}>
        <Input
          testID="skills-add-id"
          value={props.draft.id}
          disabled={props.running !== null}
          accessibilityLabel={t("skills.id")}
          onChange={({ value }) => props.onAddIdChange(value)}
        />
      </Field>
      <View class="flex-row items-center gap-2">
        <Button
          testID="skills-add-confirm"
          size="sm"
          loading={props.running === "add"}
          disabled={props.running !== null}
          onPress={props.onConfirmAdd}
        >
          {t("skills.addConfirm")}
        </Button>
        <Button testID="skills-add-cancel" size="sm" variant="ghost" disabled={props.running !== null} onPress={props.onCancelAdd}>
          {t("common.cancel")}
        </Button>
      </View>
    </View>
  );
}

/**
 * Settings > Skills: the Host's skills library. The owner reads it, runs the actions and keeps their state, and calls
 * `loadSkillsTranslations()` first. The panel keeps no state.
 */
export function SkillsPanel(props: SkillsPanelProps) {
  const folders = () => props.library?.skills.filter(({ source }) => "path" in source) ?? [];
  // The desktop serves no skill packs, so only a saved pack shows its group (joint decision 7335695882).
  const packs = () => props.library?.skills.filter(({ source }) => "pack" in source) ?? [];
  const loading = () => props.library === undefined && props.failure === null;
  let keepRemoveButton: ViewRef | undefined;
  let restoreRemoveFocus: (() => void) | undefined;
  cleanup(() => {
    keepRemoveButton = undefined;
    restoreRemoveFocus = undefined;
  });
  const requestRemove = (skill: Skill, restoreFocus: () => void) => {
    restoreRemoveFocus = restoreFocus;
    props.onRemove(skill);
  };

  return (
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
            disabled={props.running !== null || props.library === undefined || props.addDraft !== null}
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
        <If when={props.addDraft}>
          {(draft) => (
            <AddDraft
              draft={draft()}
              running={props.running}
              onAddIdChange={props.onAddIdChange}
              onConfirmAdd={props.onConfirmAdd}
              onCancelAdd={props.onCancelAdd}
            />
          )}
        </If>
        <If when={props.library}>
          <SkillGroup
            title={t("skills.folders")}
            empty={t("skills.foldersEmpty")}
            skills={folders()}
            removeDisabled={props.running !== null}
            onRemove={requestRemove}
          />
        </If>
        <If when={packs().length > 0}>
          <SkillGroup
            title={t("skills.packs")}
            skills={packs()}
            removeDisabled={props.running !== null}
            onRemove={requestRemove}
          />
        </If>
        <AgentsGroup agents={props.agents} />
      </CardContent>
      <Dialog
        testID="skills-remove-dialog"
        role="alertdialog"
        open={props.removing !== null}
        title={t("skills.removeTitle")}
        description={t("skills.removeDescription")}
        onOpenChange={(open) => {
          if (!open && props.running !== "remove") props.onCancelRemove();
        }}
        initialFocusRef={() => keepRemoveButton}
        onReturnFocus={() => {
          const restore = restoreRemoveFocus;
          restoreRemoveFocus = undefined;
          restore?.();
        }}
        footer={
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="skills-remove-keep"
              variant="outline"
              disabled={props.running === "remove"}
              ref={(node) => {
                keepRemoveButton = node;
              }}
              onPress={props.onCancelRemove}
            >
              {t("skills.keep")}
            </Button>
            <Button
              testID="skills-remove-confirm"
              variant="danger"
              loading={props.running === "remove"}
              disabled={props.running === "remove"}
              onPress={props.onConfirmRemove}
            >
              {t("skills.remove")}
            </Button>
          </View>
        }
      >
        <If when={props.removing}>
          {(skill) => <SkillRow skill={skill()} testID="skills-remove-entry" />}
        </If>
      </Dialog>
    </Card>
  );
}
