import { signal, Text, View, type JSX } from "nsh";
import { t } from "../../i18n.ts";
import { setSettingsDetailsOpen, settingsDetailsOpen, type SettingsPage } from "../../store.ts";
import { Button, Collapsible, CollapsibleTrigger, cn, SERIF } from "../../ui/index.ts";

/**
 * The pieces every settings page is built from (DESIGN.md §21): the intro line with the page's actions, titled sections
 * in the platform's settings look (`SettingsGroup`, `settingsLook`), and the Technical details disclosure.
 */

/**
 * How wide a settings page reads (settings review 2026-12-10): every page starts at the same left edge beside the
 * navigation; a column of rows is at most `max-w-3xl`, Tools' card grid and Connections' list beside its detail at
 * most `max-w-6xl`, so switching pages never moves the content sideways.
 */
export function pageWidth(page: SettingsPage): string {
  return page === "skills" || page === "connectors" ? "max-w-6xl" : "max-w-3xl";
}

/** The page's title at the top of its column, on the content's left edge (the Claude app's settings). */
export function SettingsTitle(props: { page: SettingsPage }) {
  return (
    <Text testID="settings-title" role="header" accessibilityLevel={1} class={`${SERIF} text-3xl font-semibold text-foreground`}>
      {t(`settings.page.${props.page}`)}
    </Text>
  );
}

/**
 * An error in one line (#2993): a long or multi-line one (a `cf` error) shows its first line, and Details shows the rest
 * in place, so it never pushes the page down.
 */
export function ErrorText(props: { message: string; testID?: string; class?: string }) {
  const open = signal(false);
  const first = () => props.message.split("\n")[0]!;
  // More than fits one line: a second line, or a first line longer than a narrow pane shows whole.
  const more = () => props.message.trim() !== first().trim() || first().length > 100;
  return (
    <View role="alert" testID={props.testID} class={cn("gap-1", props.class)}>
      <View class="flex-row items-center gap-2">
        <Text class={cn("min-w-0 shrink text-xs text-destructive", open() ? "" : "line-clamp-1")}>{open() ? props.message : first()}</Text>
        <If when={more()}>
          <Button testID={props.testID === undefined ? undefined : `${props.testID}-details`} variant="link" size="xs" expanded={open()} onPress={() => open.update((value) => !value)}>
            {open() ? t("settings.errorLess") : t("settings.errorDetails")}
          </Button>
        </If>
      </View>
    </View>
  );
}

/** The line under the window's page title: what the page is for, and the page's actions. */
export function PageIntro(props: { text?: string; testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class="flex-row flex-wrap items-center gap-3">
      <Text class="text-sm flex-1 min-w-48 text-muted-foreground">{props.text ?? ""}</Text>
      <View class="flex-row flex-wrap items-center gap-2">{props.children}</View>
    </View>
  );
}

/**
 * The settings look (DESIGN.md §21, owner 2026-12-07: the Claude app's settings), one for every platform: no boxes. A
 * group is its rows on the page itself, divided by hairlines, with a hairline under the last one.
 */
export const settingsLook = {
  group: "border-b border-border",
  row: "min-h-14 gap-3 py-3 border-t border-border first:border-t-0",
} as const;

/** A group of `Row`s. */
export function SettingsGroup(props: { testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class={settingsLook.group}>
      {props.children}
    </View>
  );
}

/**
 * A titled group in the settings look (`SettingsGroup`, DESIGN.md §21): the content of a `rows` section is `Row`s; a
 * `card` section holds other content (a `ListItem` list, a form) above the group's closing hairline; a `bare` section
 * stacks content that draws its own frame (`Notice`s, or a `role="list"` view in `settingsLook.group`). A trailing control sits beside the title, help text under the group.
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
        <Text role="header" accessibilityLevel={2} class="flex-1 min-w-0 text-base font-semibold text-foreground">
          {props.title}
        </Text>
        <If when={Boolean(props.trailing)}>{props.trailing}</If>
      </View>
      {/* One frame per call site: `kind` is fixed there, and the children are read once. */}
      {props.kind === "card" ? (
        <View class={settingsLook.group}>{props.children}</View>
      ) : props.kind === "bare" ? (
        <View class="gap-2">{props.children}</View>
      ) : (
        <SettingsGroup>{props.children}</SettingsGroup>
      )}
      <Each of={props.help ?? []} key="index">
        {(line) => <Text class="text-xs text-muted-foreground">{line()}</Text>}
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
            <Text class="text-xs text-muted-foreground">{props.description ?? ""}</Text>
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
      <Text class="text-xs basis-1/3 min-w-0 text-muted-foreground">{props.label}</Text>
      <If
        when={props.mono}
        else={<Text class="text-xs flex-1 min-w-0 text-foreground">{props.value}</Text>}
      >
        <View selectable class="flex-1 min-w-0">
          <Text class="text-xs font-mono text-foreground">{props.value}</Text>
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
    <View class="border-b border-border pb-2">
      <Collapsible
        open={settingsDetailsOpen(props.id)}
        trigger={<CollapsibleTrigger testID={props.testID} open={settingsDetailsOpen(props.id)} onOpenChange={(open) => setSettingsDetailsOpen(props.id, open)}>{t("settings.technicalDetails")}</CollapsibleTrigger>}
      >
        <View class="gap-2 pt-2">
        <Each of={props.facts} key="index">
          {(fact) => <FactLine label={fact().label} value={fact().value} mono={fact().mono} />}
        </Each>
        </View>
      </Collapsible>
    </View>
  );
}
