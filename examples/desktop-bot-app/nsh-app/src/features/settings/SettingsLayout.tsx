import { Text, View, type JSX } from "nsh";
import { t } from "../../i18n.ts";
import { setSettingsDetailsOpen, settingsDetailsOpen } from "../../store.ts";
import { Card, Collapsible, CollapsibleTrigger, cn } from "../../ui/index.ts";

/**
 * The pieces every settings page is built from (DESIGN.md §21): the intro line with the page's actions, titled sections
 * in the platform's settings look (`SettingsGroup`, `settingsLook`), and the Technical details disclosure.
 */

/** The line under the window's page title: what the page is for, and the page's actions. */
export function PageIntro(props: { text?: string; testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class="flex-row flex-wrap items-center gap-3">
      <Text class={cn("text-xs", "flex-1 min-w-48 text-muted-foreground")}>{props.text ?? ""}</Text>
      <View class="flex-row flex-wrap items-center gap-2">{props.children}</View>
    </View>
  );
}

/**
 * The settings look (DESIGN.md §20), one for every platform: a group is one shadcn/ui `Card` frame, its rows divided
 * by hairlines, as the shadcn/ui settings blocks draw them.
 */
export const settingsLook = {
  group: "overflow-hidden rounded-xl border border-border bg-card shadow-sm",
  row: "min-h-12 gap-3 px-4 py-3 border-t border-border first:border-t-0",
} as const;

/** A group of `Row`s on one card. */
export function SettingsGroup(props: { testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class={settingsLook.group}>
      {props.children}
    </View>
  );
}

/**
 * A titled group in the platform's settings look (`SettingsGroup`, DESIGN.md §20): the content of a `rows` section is
 * `Row`s (one inset grouped card on macOS and Linux, a card per row on Windows); a `card` section holds other content
 * (a `ListItem` list, a form) on one card; a `bare` section stacks content that draws its own frame (`Notice`s, or a
 * `role="list"` view in `settingsLook().group`). A trailing control sits beside the title, help text under the group.
 */
export function Section(props: {
  title: string;
  testID?: string;
  trailing?: JSX.Element;
  help?: readonly string[];
  kind?: "rows" | "card" | "bare";
  children?: JSX.Element;
}) {
  return (
    <View testID={props.testID} class="gap-2">
      <View class="min-h-6 flex-row items-center justify-between gap-2">
        <Text role="header" accessibilityLevel={2} class="flex-1 min-w-0 text-sm font-semibold text-foreground">
          {props.title}
        </Text>
        <If when={Boolean(props.trailing)}>{props.trailing}</If>
      </View>
      {/* One frame per call site: `kind` is fixed there, and the children are read once. */}
      {props.kind === "card" ? (
        <Card size="xs" class="overflow-hidden">{props.children}</Card>
      ) : props.kind === "bare" ? (
        <View class="gap-2">{props.children}</View>
      ) : (
        <SettingsGroup>{props.children}</SettingsGroup>
      )}
      <Each of={props.help ?? []} key="index">
        {(line) => <Text class={cn("text-xs", "text-muted-foreground")}>{line()}</Text>}
      </Each>
    </View>
  );
}

/**
 * One row of a `rows` section in the platform's settings row look (`settingsLook.row`, as `SettingsRow` draws it): a
 * label and its description on the leading side, the controls on the trailing side, wrapping under the label when
 * narrow. Unlike `SettingsRow` it takes several controls, a value text or a top-aligned body.
 */
export function Row(props: {
  label?: string;
  description?: string;
  testID?: string;
  start?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      class={cn("flex-row flex-wrap", settingsLook.row, props.start ? "items-start" : "items-center")}
    >
      <If when={props.label !== undefined}>
        <View class="flex-1 min-w-40 gap-0.5">
          <Text class="text-sm text-foreground">{props.label ?? ""}</Text>
          <If when={Boolean(props.description)}>
            <Text class={cn("text-xs", "text-muted-foreground")}>{props.description ?? ""}</Text>
          </If>
        </View>
      </If>
      {props.children}
    </View>
  );
}

export interface DetailFact {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}

/** One label and value, read as one element by a screen reader; mono values are selectable (paths, ids, commands). */
export function FactLine(props: DetailFact) {
  return (
    <View class="flex-row gap-3" accessible accessibilityLabel={t("common.fact", { label: props.label, value: props.value })}>
      <Text class={cn("text-xs", "basis-1/3 min-w-0 text-muted-foreground")}>{props.label}</Text>
      <If
        when={props.mono}
        else={<Text class={cn("text-xs", "flex-1 min-w-0 text-foreground")}>{props.value}</Text>}
      >
        <View selectable class="flex-1 min-w-0">
          <Text class={cn("text-xs", "font-mono text-foreground")}>{props.value}</Text>
        </View>
      </If>
    </View>
  );
}

/**
 * The facts a person does not act on. `id` names the disclosure in the store, so it stays open across page switches
 * and re-reads.
 */
export function TechnicalDetails(props: { id: string; testID?: string; facts: readonly DetailFact[] }) {
  return (
    <Card size="xs">
      <Collapsible
        open={settingsDetailsOpen(props.id)}
        trigger={<CollapsibleTrigger testID={props.testID} open={settingsDetailsOpen(props.id)} onOpenChange={(open) => setSettingsDetailsOpen(props.id, open)}>{t("settings.technicalDetails")}</CollapsibleTrigger>}
      >
        <View class="gap-2 border-t border-border pt-2">
        <Each of={props.facts} key="index">
          {(fact) => <FactLine label={fact().label} value={fact().value} mono={fact().mono} />}
        </Each>
        </View>
      </Collapsible>
    </Card>
  );
}
