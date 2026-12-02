import { Text, View } from "nsh";
import type { SkillsLibraryView } from "../../../../src/bridge/domains/settings.ts";
import { t } from "../../i18n.ts";
import { Button, Checkbox, Separator, Spinner } from "../../ui/index.ts";

export function BotSkillsPicker(props: {
  library: SkillsLibraryView | undefined;
  selected: readonly string[];
  /** Whether the Bot's model takes skills; the owner shows the notice when it does not. */
  supported: boolean;
  error: string | null;
  loading: boolean;
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onRefresh: () => void;
}) {
  return (
    <View testID="conv-profile-skills" class="gap-3">
      <Separator />
      <View class="flex-row flex-wrap items-center gap-2">
        <Text role="header" accessibilityLevel={3} class="flex-1 min-w-0 text-sm font-semibold text-foreground">
          {t("profile.skills")}
        </Text>
        <Button size="sm" variant="ghost" testID="conv-skills-refresh" onPress={props.onRefresh} disabled={props.disabled || props.loading}>
          {t("common.refresh")}
        </Button>
      </View>
      <If when={props.loading}><Spinner label={t("profile.skillsLoading")} /></If>
      <If when={props.error}>
        {(error) => <View role="alert"><Text class="text-xs text-destructive">{error()}</Text></View>}
      </If>
      <If when={props.library?.skills.length === 0 && !props.loading}>
        <Text class="text-sm text-muted-foreground">{t("profile.skillsEmpty")}</Text>
      </If>
      <Each of={props.library?.skills ?? []} key={(skill) => skill.id}>
        {(skill) => {
          const selected = () => props.selected.includes(skill().id);
          const broken = () => {
            const entry = skill();
            return entry.status === "verified" ? null : entry;
          };
          // A skill that did not verify can still be cleared: while it stays selected, the Host refuses every save.
          const locked = () => broken() !== null && !selected();
          return (
            <View class="gap-1">
              <Checkbox
                testID={`conv-skill-${skill().id}`}
                label={skill().id}
                checked={selected()}
                disabled={!props.supported || props.disabled || props.loading || locked()}
                onChange={(checked) => props.onToggle(skill().id, checked)}
              />
              <If when={selected() ? broken() : null}>
                {(entry) => (
                  <View testID={`conv-skill-${skill().id}-broken`} role="alert">
                    <Text class="text-xs text-destructive">{t("profile.skillBroken", { code: entry().code })}</Text>
                  </View>
                )}
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
