import { t } from "../../i18n.ts";
import { openBotSheet } from "../../store.ts";
import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, Icon, SERIF, type IconName } from "../../ui/index.ts";
import { Text } from "nsh";

/**
 * The page before the first Bot (DESIGN.md §4, the Claude app's empty home): a serif headline, one plain line on what a
 * Bot does and the one next step. No frame: the page itself is the empty state.
 */
export function NoBotsHero(props: { testID?: string }) {
  return (
    <Empty testID={props.testID} class="border-0 py-24">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon name="sparkles" class="size-5 text-primary" />
        </EmptyMedia>
        <Text role="header" accessibilityLevel={2} class={`${SERIF} text-center text-2xl font-medium text-foreground`}>
          {t("conversation.emptyTitle")}
        </Text>
        <EmptyDescription>{t("conversation.emptyBody")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button testID={props.testID ? `${props.testID}-new` : undefined} onPress={() => openBotSheet({ mode: "new" })}>
          <Icon name="plus" />
          {t("shell.newBot")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** A quiet centered note where a page or panel has nothing to show: an icon in a muted tile, a title, one line. */
export function QuietEmpty(props: { testID?: string; icon: IconName; title: string; description?: string; class?: string }) {
  return (
    <Empty testID={props.testID} class={`border-0 ${props.class ?? "py-16"}`}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon name={props.icon} class="size-5 text-muted-foreground" />
        </EmptyMedia>
        <Text class="text-center text-sm font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>{(text) => <EmptyDescription>{text()}</EmptyDescription>}</If>
      </EmptyHeader>
    </Empty>
  );
}
