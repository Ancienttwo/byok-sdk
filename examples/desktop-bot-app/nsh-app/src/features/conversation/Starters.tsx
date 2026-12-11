import { signal, Text, View } from "nsh";
import brand, { rolePreset } from "../../../../brand.config.ts";
import { appLocale, t } from "../../i18n.ts";
import { botById } from "../../store.ts";
import { Button, Icon } from "../../ui/index.ts";
import { fillComposer } from "./messageActions.ts";

/** How many starter tasks show at once. */
const SHOWN = 3;
const GENERIC = 6;

/**
 * A Bot's starter tasks (DESIGN.md §31): its role preset's, or a general set for a Bot made without one. The brand's
 * roles decide which preset ids still exist, so a Bot made from a preset the brand dropped gets the general set.
 */
export function starterTasks(preset: string | undefined): readonly string[] {
  if (preset !== undefined && brand.roles.some((role) => role.id === preset)) return rolePreset(preset, appLocale()).starters;
  return Array.from({ length: GENERIC }, (_, index) => t(`starters.generic.${index + 1}`));
}

/** The `page`-th run of three, wrapping round the list. */
export function starterPage(tasks: readonly string[], page: number): readonly string[] {
  if (tasks.length <= SHOWN) return tasks;
  const start = (page * SHOWN) % tasks.length;
  return Array.from({ length: SHOWN }, (_, index) => tasks[(start + index) % tasks.length]!);
}

/**
 * The empty chat's "Try handing me one of these" (owner 2026-12-11): three tasks as chips; a chip puts its words in the
 * composer for the owner to edit and send, never sends; "More ideas" shows the next three.
 */
export function Starters(props: { botId: string; threadId: string }) {
  const page = signal(0);
  const tasks = () => starterTasks(botById(props.botId)?.preset);
  return (
    <View testID="conv-starters" class="w-full max-w-xl gap-2.5">
      <View class="flex-row items-center gap-2">
        <Text role="header" accessibilityLevel={3} class="flex-1 text-xs font-medium text-muted-foreground">{t("starters.title")}</Text>
        <If when={tasks().length > SHOWN}>
          <Button testID="conv-starters-more" variant="ghost" size="xs" onPress={() => page.update((n) => n + 1)}>
            <Icon name="refresh-cw" />
            {t("starters.more")}
          </Button>
        </If>
      </View>
      <View role="list" accessibilityLabel={t("starters.title")} class="gap-2">
        <Each of={starterPage(tasks(), page())} key={(task) => task}>
          {(task, index) => (
            <Button
              testID={`conv-starter-${index()}`}
              variant="outline"
              class="h-auto justify-start whitespace-normal py-2.5 text-left"
              accessibilityHint={t("starters.hint")}
              onPress={() => fillComposer({ botId: props.botId, threadId: props.threadId, text: task() })}
            >
              <Icon name="sparkles" class="text-primary" />
              <Text class="flex-1 text-sm text-foreground">{task()}</Text>
            </Button>
          )}
        </Each>
      </View>
    </View>
  );
}
