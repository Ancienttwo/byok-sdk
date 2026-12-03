import { Text, View, type JSX } from "nsh";
import { t } from "../../i18n.ts";
import { setSettingsDetailsOpen, settingsDetailsOpen } from "../../store.ts";
import { cx, Disclosure, Surface } from "../../ui/index.ts";

/**
 * The pieces every settings page is built from (DESIGN.md §17): the intro line with the page's actions, titled sections
 * of divided rows on one grouped surface, and the Technical details disclosure.
 */

/** The line under the window's page title: what the page is for, and the page's actions. */
export function PageIntro(props: { text?: string; testID?: string; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class="flex-row flex-wrap items-center gap-3">
      <Text class="flex-1 min-w-48 text-xs text-muted-foreground">{props.text ?? ""}</Text>
      <View class="flex-row flex-wrap items-center gap-2">{props.children}</View>
    </View>
  );
}

/** A titled group of rows on one inset grouped surface, with optional help text under it. */
export function Section(props: {
  title: string;
  testID?: string;
  trailing?: JSX.Element;
  help?: readonly string[];
  children?: JSX.Element;
}) {
  return (
    <View testID={props.testID} class="gap-1.5">
      <View class="min-h-6 flex-row items-center justify-between gap-2 px-4">
        <Text role="header" accessibilityLevel={2} class="flex-1 min-w-0 text-xs font-semibold text-muted-foreground">
          {props.title}
        </Text>
        <If when={Boolean(props.trailing)}>{props.trailing}</If>
      </View>
      <Surface class="overflow-hidden">{props.children}</Surface>
      <Each of={props.help ?? []} key="index">
        {(line) => <Text class="px-4 text-xs text-muted-foreground">{line()}</Text>}
      </Each>
    </View>
  );
}

/**
 * One row of a section: a label (and its description) on the leading side, controls on the trailing side. `divided`
 * draws the hairline above every row but a section's first.
 */
export function Row(props: {
  label?: string;
  description?: string;
  divided?: boolean;
  testID?: string;
  start?: boolean;
  children?: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      class={cx(
        "min-h-11 flex-row flex-wrap gap-3 px-4 py-2",
        props.start ? "items-start" : "items-center",
        props.divided ? "border-t border-border" : "",
      )}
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
      <Text class="basis-1/3 min-w-0 text-xs text-muted-foreground">{props.label}</Text>
      <If
        when={props.mono}
        else={<Text class="flex-1 min-w-0 text-xs text-foreground">{props.value}</Text>}
      >
        <View selectable class="flex-1 min-w-0">
          <Text class="font-mono text-xs text-foreground">{props.value}</Text>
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
    <Disclosure
      testID={props.testID}
      title={t("settings.technicalDetails")}
      open={settingsDetailsOpen(props.id)}
      onToggle={(open) => setSettingsDetailsOpen(props.id, open)}
    >
      <Each of={props.facts} key="index">
        {(fact) => <FactLine label={fact().label} value={fact().value} mono={fact().mono} />}
      </Each>
    </Disclosure>
  );
}
