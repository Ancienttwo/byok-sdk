import { effect, List, mount, signal, Text, View, windowSize, type JSX } from "nsh";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import { dropWidgetDetail, noteWindowWidth, openWidgetDetail, widgetDetailInInspector } from "../../../store.ts";
import { loadWidgetTranslations, type PanelTab } from "../widgets/catalog.ts";
import { WidgetDetailPane, WidgetDetailSheet } from "../widgets/WidgetCard.tsx";
import { BLANKS, CARD_STATES, FAILED, FILTERED, NEWER_KIND, NEWER_NODE, NEWER_SCHEMA, NO_ENVELOPE, NOT_DRAWN, READY, UNAVAILABLE } from "./fixtures.ts";
import { ReportCard } from "./ReportCard.tsx";
import { ReportDetails } from "./ReportDetails.tsx";
import { Button, Sheet } from "../../../ui/index.ts";

/** Test entry for reports (ADR-056 D14 item 3): one case at a time, chosen by its `show-<name>` button. */
const BOT = "fixture";

const selected = signal("");
/** The Host's answer after a retry: the next rev of r2. */
const retried = signal(false);

function show(name: string): void {
  dropWidgetDetail();
  retried.set(false);
  selected.set(name);
}

/**
 * A report card and its full view as the app places it (#2702 D11): in an inspector column at a window width of
 * 1100 pt and more, else in a `Sheet`. The store routes it, as in the app.
 */
function Stage(props: { item: ReportItem }) {
  return (
    <View class="flex-row gap-3">
      <View class="flex-1">
        <ReportCard item={props.item} onOpen={(restoreFocus) => openWidgetDetail(BOT, "fixture-thread", props.item.key, "report", restoreFocus)} />
        <WidgetDetailSheet item={props.item} />
      </View>
      <If when={widgetDetailInInspector()}>
        <View testID="inspector" class="w-70 shrink-0">
          <WidgetDetailPane item={props.item} />
        </View>
      </If>
    </View>
  );
}

/** ADR-053 D2: one report key in every state its card takes, in a real NSH List with a row after it. */
const stateItem = signal<ReportItem>(CARD_STATES[0]!);

type StateRow = { readonly key: "card"; readonly item: ReportItem } | { readonly key: "next" };

function StateRowView(props: { row: () => StateRow }) {
  const row = props.row();
  if (row.key === "next") return <Text testID="state-next">The row after the card</Text>;
  return <ReportCard item={(props.row() as Extract<StateRow, { key: "card" }>).item} onOpen={() => {}} />;
}

function StateList() {
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap gap-1">
        <Each of={CARD_STATES.map((_, index) => index)}>
          {(index) => (
            <Button testID={`state-${index()}`} size="sm" variant="ghost" onPress={() => stateItem.set(CARD_STATES[index()]!)}>
              {`state ${index()}`}
            </Button>
          )}
        </Each>
      </View>
      <List
        testID="state-list"
        class="h-100"
        contentClass="gap-3 p-1"
        each={[{ key: "card", item: stateItem() }, { key: "next" }] as StateRow[]}
        keyExtractor={(row) => row.key}
        estimatedItemSize={64}
      >
        {(row) => (
          <Each of={[row()]} key={(current) => current.key}>
            {(current) => <StateRowView row={current} />}
          </Each>
        )}
      </List>
    </View>
  );
}

/** The full view outside the detail panel, at a width that holds two grid columns, or one that does not. */
const wideTab = signal<PanelTab>("report");
const wideTechnical = signal(false);
const wideTabs = signal<Readonly<Record<string, string>>>({});
const wideFilters = signal<Readonly<Record<string, string>>>({});

function Standalone(props: { width: string }) {
  return (
    <View testID="standalone" class={`${props.width} h-160`}>
      <ReportDetails
        testID="standalone-details"
        botId={BOT}
        item={READY.item}
        tab={wideTab()}
        onTabChange={(tab) => wideTab.set(tab)}
        technical={wideTechnical()}
        onTechnicalChange={(open) => wideTechnical.set(open)}
        reportTabs={wideTabs()}
        onReportTabChange={(tabsId, panelId) => wideTabs.update((tabs) => ({ ...tabs, [tabsId]: panelId }))}
        reportFilters={wideFilters()}
        onReportFilterChange={(filterId, value) => wideFilters.update((filters) => ({ ...filters, [filterId]: value }))}
      />
    </View>
  );
}

const CASES: Readonly<Record<string, () => JSX.Element>> = {
  ready: () => <Stage item={READY.item} />,
  failed: () => <Stage item={FAILED[retried() ? 1 : 0].item} />,
  unavailable: () => <Stage item={UNAVAILABLE.item} />,
  "not drawn": () => <Stage item={NOT_DRAWN.item} />,
  "newer node": () => <Stage item={NEWER_NODE.item} />,
  "newer kind": () => <Stage item={NEWER_KIND.item} />,
  "newer schema": () => <Stage item={NEWER_SCHEMA.item} />,
  "no envelope": () => <Stage item={NO_ENVELOPE.item} />,
  blanks: () => <Stage item={BLANKS.item} />,
  filtered: () => <Stage item={FILTERED.item} />,
  "states in a list": () => <StateList />,
  wide: () => <Standalone width="w-140" />,
  narrow: () => <Standalone width="w-70" />,
};

loadWidgetTranslations();

/** As `App.tsx`: the store follows the window width, which places the detail panel. */
effect(() => noteWindowWidth(windowSize().width));

mount(() => (
  <View class="flex-1 bg-background p-4 gap-3">
    <View class="flex-row flex-wrap gap-1">
      <Button testID="next-rev" size="sm" onPress={() => retried.set(true)}>Next rev</Button>
      <Each of={Object.keys(CASES)}>
        {(name) => (
          <Button testID={`show-${name()}`} size="sm" variant="ghost" onPress={() => show(name())}>
            {name()}
          </Button>
        )}
      </Each>
    </View>
    <View testID="stage">
      <Each of={selected() === "" ? [] : [selected()]}>{(name) => CASES[name()]!()}</Each>
    </View>
  </View>
));
