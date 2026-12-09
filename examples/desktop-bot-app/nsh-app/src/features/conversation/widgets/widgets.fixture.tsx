import { effect, List, mount, signal, Text, View, windowSize, type JSX } from "nsh";
import { Menu } from "nsh/desktop";
import { ADDED, GOLDEN, LIVE_UPDATES } from "../../../../../src/widgets/fixtures.ts";
import type { FinanceItem, HostItem } from "../../../../../src/widgets/types.ts";
import { openAllowedExternalUrl } from "../../../links.ts";
import { dropWidgetDetail, noteWindowWidth, openWidgetDetail, route, widgetDetailInInspector } from "../../../store.ts";
import { WidgetConfirmation } from "./ActionCard.tsx";
import { actionOf, type ConfirmationRequest, type SubmissionStatus, type WidgetDraft, type WidgetSubmission } from "./actions.ts";
import { loadWidgetTranslations, type ActionItem, type DrawnItem } from "./catalog.ts";
import { dataTables } from "./data.ts";
import { WidgetCard, WidgetDetailPane, WidgetDetailSheet } from "./WidgetCard.tsx";
import { WidgetShell } from "./WidgetShell.tsx";
import { Button, Progress, Sheet } from "../../../ui/index.ts";
import { MarkdownView, type PriceConvention } from "../../../components/index.ts";

/** Test entry: one case at a time, chosen by its `show-<name>` button. */
const ALLOWED = ["https://www.hkexnews.hk", "https://www.sec.gov"];
const UNTRUSTED = "Raw <b>tag</b>\n\nChart ![chart alt](https://images.byok.test/chart.png) here\n\n[docs](https://www.sec.gov/docs)";

const selected = signal("");
const revised = signal(false);
const replaced = signal(false);
const tab = signal(0);
const priceConvention = signal<PriceConvention | undefined>(undefined);
const linkOutcome = signal("none");

/** What the owner of an action card keeps. */
const draft = signal<WidgetDraft>({});
const status = signal<SubmissionStatus>({ state: "idle" });
const asked = signal<ConfirmationRequest | null>(null);
const accepted = signal(false);
const sent = signal<readonly WidgetSubmission[]>([]);
const submit = (submission: WidgetSubmission) => sent.update((all) => [...all, submission]);

function show(name: string): void {
  draft.set({});
  status.set({ state: "idle" });
  asked.set(null);
  accepted.set(false);
  sent.set([]);
  dropWidgetDetail();
  selected.set(name);
}

/** The states that the buttons above the stage set. */
const CONTROLS: Readonly<Record<string, () => void>> = {
  idle: () => status.set({ state: "idle" }),
  running: () => status.set({ state: "running" }),
  failed: () => status.set({ state: "failed", message: "The operation failed." }),
  accepted: () => accepted.set(true),
  "ask rev 1": () => asked.set({ widgetId: "w18", rev: 1, actionId: "watchlist.remove" }),
  "other widget": () => replaced.update((on) => !on),
  red_up: () => priceConvention.set("red_up"),
};

const golden = (name: string): HostItem => [...GOLDEN, ...LIVE_UPDATES].find((fixture) => fixture.name === name)!.item;

const envelope = { kind: "widget", specVersion: 1, rev: 1, snapshot: null, state: "ready" } as const;
const KEY_VALUE: Extract<DrawnItem, { component: "key_value" }> = {
  ...envelope, id: "w90", component: "key_value", props: { rows: [{ label: "Quiet hours", value: "22:00" }] },
};
const OTHER_KEY_VALUE: typeof KEY_VALUE = { ...KEY_VALUE, id: "w97" };
const UNTRUSTED_TEXT: HostItem = { ...envelope, id: "w91", component: "text", props: { markdown: UNTRUSTED } };
const READY_TABLE: HostItem = {
  ...envelope, id: "w26", component: "table", props: { columns: [{ key: "time", label: "Time", type: "text" }], rows: [{ time: "16:19:59" }] },
};
const POPULATED_LIST: HostItem = {
  ...envelope, id: "w98", component: "list",
  props: {
    asOf: "2026-11-27",
    items: [{ title: "HBLH above 50", detail: "16:02 HKT", status: { label: "Sent", variant: "positive" } }, { title: "KWNE below 20" }],
  },
};
const CLEAN_UP: ActionItem = {
  ...envelope, id: "w94", component: "form",
  props: {
    fields: [
      { id: "folder", type: "select", label: "Folder", default: "inbox", options: [{ value: "inbox", label: "Inbox" }, { value: "sent", label: "Sent mail" }] },
      { id: "notify", type: "toggle", label: "Notify me", default: true },
    ],
    submit: { actionId: "clean", label: "Clean up", destructive: true },
  },
};
// The Host refuses these four. They stand for a newer Host and for a block type that tabs may not hold.
const UNKNOWN = { ...envelope, id: "w99", component: "hologram", props: {} } as unknown as HostItem;
const NEWER_CHOICE = { ...envelope, id: "w95", component: "choice", specVersion: 2, props: {} } as unknown as HostItem;
const NEWER_SPEC = { ...KEY_VALUE, id: "w92", specVersion: 2, props: {} } as unknown as HostItem;
const FOREIGN_BLOCK = {
  ...envelope, id: "w93", component: "tabs",
  props: { tabs: [{ label: "Only", blocks: [{ component: "choice", props: {} }, { component: "status", props: { label: "Kept", variant: "positive" } }] }] },
} as unknown as HostItem;
// Reading a row's `series` throws once, when `<ChangeListCard>` draws it; fin-ui's `financeTables` decodes the same
// snapshot in the fallback and reads the row's `series` (ADR-053 D7.8 `failed`). A malformed snapshot would not do:
// fin-ui's prop boundary only warns and keeps drawing.
const WATCHLIST = golden("w14") as Extract<FinanceItem, { component: "change_list" }>;
function brokenChanges(id: string): HostItem {
  let drew = false;
  return {
    ...WATCHLIST,
    id,
    snapshot: {
      ...WATCHLIST.snapshot,
      items: WATCHLIST.snapshot.items.map((row) => ({
        ...row,
        get series() {
          if (!drew) {
            drew = true;
            throw new Error("the drawing failed");
          }
          return row.series;
        },
      })),
    },
  } as unknown as HostItem;
}

/** The Bot the fixture's detail panel belongs to. */
const BOT = "fixture";

/**
 * A card, its confirmation, and its detail panel as the app places it (#2702 D11): in an inspector column at a window
 * width of 1100 pt and more, else in a `Sheet`. The store routes it, as in the app.
 */
function Stage(props: { item: HostItem; allowedOrigins?: readonly string[] }) {
  return (
    <View class="flex-row gap-3">
      <View class="flex-1">
        <StageCard item={props.item} allowedOrigins={props.allowedOrigins} />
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

function StageCard(props: { item: HostItem; allowedOrigins?: readonly string[] }) {
  return (
    <View>
      <WidgetCard
        item={props.item}
        tab={tab()}
        onTabChange={(next) => tab.set(next)}
        onExpand={(restoreFocus, next) => openWidgetDetail(BOT, "fixture-thread", props.item.id, next, restoreFocus)}
        priceConvention={priceConvention()}
        allowedOrigins={props.allowedOrigins}
        draft={draft()}
        status={status()}
        onDraftChange={(next) => draft.set(next)}
        onConfirm={(request) => asked.set(request)}
        onSubmit={submit}
      />
      <WidgetConfirmation
        item={props.item}
        request={asked()}
        draft={draft()}
        status={status()}
        onClose={() => asked.set(null)}
        onSubmit={submit}
      />
    </View>
  );
}

/**
 * ADR-053 D2: one widget id in every state a component can take, in a real NSH List with a row after it. The
 * `state-<group>-<n>` buttons replace the item in place, as a new rev or a renderer's state does.
 */
const table = (rows: unknown[], extra: object = {}) =>
  ({
    ...envelope, id: "w50", component: "table",
    props: { title: "Open issues", columns: [{ key: "issue", label: "Issue", type: "text" }], rows }, ...extra,
  }) as unknown as HostItem;
const as50 = (item: HostItem, extra: object = {}) => ({ ...item, id: "w50", ...extra }) as unknown as HostItem;
const STATE_GROUPS: Readonly<Record<string, readonly HostItem[]>> = {
  table: [
    table([{ issue: "Flaky test" }]),
    table([{ issue: "Flaky test" }], { state: "partial", page: { shown: 1, total: 40 } }),
    table([], { state: "empty" }),
    // Drawing a null row throws: the renderer's `failed`.
    table([null]),
    table([], { specVersion: 2 }),
  ],
  change_list: [
    as50(golden("w14")),
    as50([...GOLDEN, ...ADDED].find((fixture) => fixture.name === "change_list without rows")!.item),
    brokenChanges("w50"),
    as50(golden("w14"), { specVersion: 2 }),
  ],
  financial_trend: [
    as50(golden("w03")),
    as50([...GOLDEN, ...ADDED].find((fixture) => fixture.name === "financial_trend with a gap")!.item),
    as50(golden("w03"), { specVersion: 2 }),
  ],
};
const stateItem = signal<HostItem>(STATE_GROUPS["table"]![0]!);

type StateRow = { readonly key: "card"; readonly item: HostItem } | { readonly key: "next" };

function StateRowView(props: { row: () => StateRow }) {
  const row = props.row();
  if (row.key === "next") return <Text testID="state-next">The row after the card</Text>;
  return (
    <WidgetCard
      item={(props.row() as Extract<StateRow, { key: "card" }>).item}
      tab={0}
      onTabChange={() => {}}
      onExpand={() => {}}
      draft={{}}
      status={{ state: "idle" }}
      onDraftChange={() => {}}
      onConfirm={() => {}}
      onSubmit={() => {}}
    />
  );
}

function StateList() {
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap gap-1">
        <Each of={Object.entries(STATE_GROUPS)}>
          {(group) => (
            <Each of={group()[1].map((_, index) => index)}>
              {(index) => (
                <Button
                  testID={`state-${group()[0]}-${index()}`}
                  size="sm"
                  variant="ghost"
                  onPress={() => stateItem.set(group()[1][index()]!)}
                >
                  {`${group()[0]} ${index()}`}
                </Button>
              )}
            </Each>
          )}
        </Each>
      </View>
      <List
        testID="state-list"
        class="h-160"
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

/**
 * The item as the Host sends it after the controls: a newer rev, or a new object of the same rev that is accepted. It
 * can also be another widget, which differs only in its id.
 */
const live = (item: ActionItem): HostItem =>
  ({ ...item, id: replaced() ? "w89" : item.id, rev: revised() ? 2 : 1, ...(accepted() ? { acceptedActions: [actionOf(item).actionId] } : {}) }) as HostItem;
const ACTIONS = ["w18", "w19", "w20", "w21"].map((name) => [name, golden(name) as ActionItem] as const);

function FailsOnce(props: { rev: number }) {
  if (props.rev === 1) throw new Error("draw failed");
  return <Text>Drawn again</Text>;
}

/** The marker is the last keyboard stop of the window, unless the text after it has one. */
function MarkdownStage(props: { inert: boolean }) {
  return (
    <View class="gap-2">
      <Button testID="marker" size="sm" onPress={() => linkOutcome.set("marker")}>Marker</Button>
      <MarkdownView
        markdown={UNTRUSTED}
        inert={props.inert}
        onLinkPress={(url) => {
          linkOutcome.set(url);
          void openAllowedExternalUrl(url, ALLOWED);
        }}
      />
    </View>
  );
}

const CASES: Readonly<Record<string, () => JSX.Element>> = {
  ...Object.fromEntries([...GOLDEN, ...ADDED].map(({ name, item }) => [name, () => <Stage item={item} />])),
  ...Object.fromEntries([...ACTIONS, ["clean up", CLEAN_UP] as const].map(([name, item]) => [name, () => <Stage item={live(item)} />])),
  "newer choice": () => <Stage item={NEWER_CHOICE} />,
  "failed choice": () => (
    <WidgetShell
      item={golden("w20") as ActionItem}
      tables={dataTables}
      draw={() => <FailsOnce rev={1} />}
      action={() => <Button>Send anyway</Button>}
      onExpand={() => {}}
    />
  ),
  "links allowed": () => <Stage item={golden("w12")} allowedOrigins={ALLOWED} />,
  "untrusted text": () => <Stage item={UNTRUSTED_TEXT} />,
  "ready table": () => <Stage item={READY_TABLE} />,
  "populated list": () => <Stage item={POPULATED_LIST} />,
  "unknown component": () => <Stage item={UNKNOWN} />,
  "newer spec": () => <Stage item={NEWER_SPEC} />,
  "foreign block": () => <Stage item={FOREIGN_BLOCK} />,
  "broken change_list": () => <Stage item={brokenChanges("w96")} />,
  "live progress": () => <Stage item={golden(revised() ? "w22 rev 2" : "w22")} />,
  "failed drawing": () => (
    <WidgetShell
      item={{ ...KEY_VALUE, rev: revised() ? 2 : 1 }}
      tables={dataTables}
      draw={(item) => <FailsOnce rev={item().rev} />}
      onExpand={() => {}}
    />
  ),
  "failed then replaced": () => (
    <WidgetShell
      item={replaced() ? OTHER_KEY_VALUE : KEY_VALUE}
      tables={dataTables}
      draw={(item) => (item().id === OTHER_KEY_VALUE.id ? <Text>Other widget drawn</Text> : <FailsOnce rev={1} />)}
      onExpand={() => {}}
    />
  ),
  "failed data": () => (
    <WidgetShell
      item={KEY_VALUE}
      tables={() => { throw new Error("tables failed"); }}
      draw={(item) => <FailsOnce rev={item().rev} />}
      onExpand={() => {}}
    />
  ),
  "states in a list": () => <StateList />,
  "default markdown": () => <MarkdownStage inert={false} />,
  "inert markdown": () => <MarkdownStage inert />,
  progress: () => (
    <View class="gap-2">
      <Progress testID="determinate" label="Upload" value={40} valueText="40%" />
      <Progress testID="indeterminate" label="Connect" valueText="Waiting" />
    </View>
  ),
};

loadWidgetTranslations();

/** As `App.tsx`: the store follows the window width, which places the detail panel. */
effect(() => noteWindowWidth(windowSize().width));

// An open dialog covers the buttons, but not these shortcuts.
Menu.setApplicationMenu([{
  label: "Stage",
  submenu: [
    { label: "Running", shortcut: "mod+1", onSelect: () => CONTROLS["running"]!() },
    { label: "Failed", shortcut: "mod+2", onSelect: () => CONTROLS["failed"]!() },
    { label: "Other widget", shortcut: "mod+3", onSelect: () => CONTROLS["other widget"]!() },
  ],
}]);

mount(() => (
  <View class="flex-1 bg-background p-4 gap-3">
    <View class="flex-row flex-wrap gap-1">
      <Button testID="next-rev" size="sm" onPress={() => revised.set(true)}>Next rev</Button>
      <Button testID="next-item" size="sm" onPress={() => replaced.set(true)}>Next item</Button>
      <Each of={Object.keys(CONTROLS)}>
        {(name) => <Button testID={`set-${name()}`} size="sm" onPress={() => CONTROLS[name()]!()}>{name()}</Button>}
      </Each>
      <Each of={Object.keys(CASES)}>
        {(name) => (
          <Button testID={`show-${name()}`} size="sm" variant="ghost" onPress={() => show(name())}>
            {name()}
          </Button>
        )}
      </Each>
    </View>
    <Text testID="link-outcome">{`link ${linkOutcome()}`}</Text>
    <Text testID="asked">{`asked ${JSON.stringify(asked())}`}</Text>
    <Text testID="sent">{`sent ${JSON.stringify(sent())}`}</Text>
    <Text testID="route">{`route ${JSON.stringify(route())}`}</Text>
    <View testID="stage">
      <Each of={selected() === "" ? [] : [selected()]}>{(name) => CASES[name()]!()}</Each>
    </View>
  </View>
));
