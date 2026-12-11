import { effect, ErrorBoundary, Image, Scroll, signal, Text, View, type JSX } from "nsh";
import driveMark from "../../../../assets/connectors/google-drive.svg";
import {
  defaultReportFilterSelection,
  visibleReportElements,
  type ReportFilterSelection,
  type ReportLayoutElement,
  type ReportLayoutSpec,
} from "@byok-sdk/protocol/report-layout";
import brand from "../../../../../brand.config.ts";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { appLocale, t } from "../../../i18n.ts";
import { errorText } from "../../../statusCopy.ts";
import {
  driveConnected,
  driveSavedFor,
  openSettings,
  printReport,
  reportBlockRetry,
  reportPayloadOf,
  reportRead,
  requestReport,
  retryReportBlock,
  saveFile,
  saveToDrive,
  type ReportReadKey,
} from "../../../store.ts";
import { openAllowedExternalUrl } from "../../../links.ts";
import { DRIVE_LINK_ORIGINS, type DriveSaveTarget } from "../../../../../src/bridge/domains/drive.ts";
import { FinanceBody } from "../finance/FinanceBody.tsx";
import { isFinance, type PanelTab } from "../widgets/catalog.ts";
import { DataView } from "../widgets/DataTable.tsx";
import { WidgetBody } from "../widgets/WidgetBody.tsx";
import { reportCsv } from "./csv.ts";
import { reportPrintHtml, type PrintHeader } from "./print.ts";
import {
  blockAsOf,
  blockTables,
  blockTitle,
  blockView,
  canRetry,
  citedTitles,
  drawsPayload,
  elementIndex,
  isSupportedReport,
  REPORT_TABS,
  reportAsOf,
  reportFileName,
  reportTitle,
  type BlockItem,
  type BlockView,
} from "./model.ts";
import {
  Button, Card, Icon, Select, Separator, Sheet, Spinner, Tabs, TabsList, TabsTrigger, Toggle, ToggleGroup, Tooltip,
} from "../../../ui/index.ts";
import { AiNarrative, type PriceConvention } from "../../../components/index.ts";

/** A `grid` keeps its columns while its width holds two of these (points), else it is one column (ADR-056 D8). */
const MIN_GRID_COLUMN = 240;
/** `gap-3` between grid columns, in points. */
const GRID_GAP = 12;

const TAB_LABELS: Readonly<Record<string, string>> = { report: "report.tab.report", data: "widget.data" };

/** What every node of one report reads. */
interface ReportContext {
  readonly botId: string;
  readonly itemKey: string;
  readonly read: ReportRead;
  readonly elements: ReadonlyMap<string, ReportLayoutElement>;
  /** The selected panel of each `tabs` node, by its element id; absent: its `defaultTabId`. */
  readonly reportTabs: () => Readonly<Record<string, string>>;
  readonly onReportTabChange: (tabsId: string, panelId: string) => void;
  /** The value of each filter: the reader's choice, else its default (ADR-056 D16). */
  readonly filters: () => ReportFilterSelection;
  readonly onFilterChange: (filterId: string, value: string) => void;
  /** The ids of the elements that the filters show. */
  readonly visible: () => ReadonlySet<string>;
  /** Opens the panel's Data tab (an event card's "+N more"). */
  readonly showData: () => void;
  readonly priceConvention?: PriceConvention;
}

export interface ReportDetailsProps {
  /** Names the placement: the Sheet's or the inspector's. */
  testID: string;
  botId: string;
  item: ReportItem;
  /** One of `REPORT_TABS`. */
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  reportTabs: Readonly<Record<string, string>>;
  onReportTabChange: (tabsId: string, panelId: string) => void;
  reportFilters: Readonly<Record<string, string>>;
  onReportFilterChange: (filterId: string, value: string) => void;
  priceConvention?: PriceConvention;
  /** The end of the header row: the inspector's Close. */
  trailing?: JSX.Element;
}

/** Each filter at the reader's value when it is still one of its options, else at its default. */
export function filterSelection(spec: ReportLayoutSpec, chosen: Readonly<Record<string, string>>): ReportFilterSelection {
  const values = new Map(
    spec.elements.flatMap((element) =>
      element.type === "filter_bar" ? element.props.filters.map((filter) => [filter.id, filter.options.map((option) => option.value)] as const) : [],
    ),
  );
  const selection: Record<string, string> = { ...defaultReportFilterSelection(spec) };
  for (const [id, value] of Object.entries(chosen)) if (values.get(id)?.includes(value)) selection[id] = value;
  return selection;
}

/**
 * A report's full view (ADR-056 D8, DESIGN.md §22): one header row with the title, its subtitle and Data as of under it,
 * and the tab's actions as icons (Print or Export CSV, and Google Drive); then the Report and Data tabs. The payload
 * comes from `thread.report`, kept in the store by `(itemKey, rev)`. A payload of an unknown schema version or node type
 * is `upgrade_required`; an unknown block kind is only that block's.
 */
export function ReportDetails(props: ReportDetailsProps) {
  const key = (): ReportReadKey => ({ botId: props.botId, itemKey: props.item.key, rev: props.item.rev });
  const supported = () => isSupportedReport(props.item);
  effect(() => {
    if (supported()) requestReport(key());
  });
  const read = () => (supported() ? reportPayloadOf(key()) : undefined);
  const drawn = () => {
    const current = read();
    return current !== undefined && drawsPayload(current.payload) ? current : undefined;
  };
  const root = () => {
    const current = drawn();
    const element = current?.payload.spec.elements.find((candidate) => candidate.id === current.payload.spec.root);
    return element?.type === "report_root" ? element : undefined;
  };
  const tab = () => (REPORT_TABS.includes(props.tab) ? props.tab : REPORT_TABS[0]!);
  const header = (): PrintHeader => ({
    title: root()?.props.title ?? reportTitle(props.item),
    subtitle: root()?.props.subtitle,
    asOf: reportAsOf(props.item),
  });
  return (
    <View testID={props.testID} class="flex-1 gap-3">
      <View class="flex-row items-start gap-1">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text role="header" accessibilityLevel={3} class="text-base font-semibold text-foreground">
            {header().title}
          </Text>
          <View class="flex-row flex-wrap gap-x-2">
            <If when={header().subtitle}>
              <Text class="text-xs text-muted-foreground">{header().subtitle}</Text>
            </If>
            <If when={supported() && header().asOf !== ""}>
              <Text testID="report-as-of" class="text-xs text-muted-foreground">{header().asOf}</Text>
            </If>
          </View>
        </View>
        <If when={drawn()}>
          {(current) => (
            <ReportActions
              botId={props.botId}
              itemKey={props.item.key}
              read={current()}
              tab={tab()}
              header={header()}
              filters={() => filterSelection(current().payload.spec, props.reportFilters)}
            />
          )}
        </If>
        {props.trailing}
      </View>
      <Tabs value={tab()} onValueChange={(value) => props.onTabChange(value as PanelTab)}>
        <TabsList accessibilityLabel={t("report.panel")}>
          <Each of={REPORT_TABS} key={(each) => each}>
            {(each) => <TabsTrigger value={each()}>{t(TAB_LABELS[each()]!)}</TabsTrigger>}
          </Each>
        </TabsList>
      </Tabs>
      <Scroll class="flex-1" contentClass="gap-4">
        <If when={supported() && (read() === undefined || drawn() !== undefined)} else={<UpgradeBody />}>
          <If when={drawn()} else={<Loading />}>
            {(current) => (
              // A new rev draws the report again, which also clears a block that failed to draw.
              <Each of={[current()]} key={(each) => `${props.item.key}:${each.rev}`}>
                {(each) => {
                  const filters = () => filterSelection(each().payload.spec, props.reportFilters);
                  const context: ReportContext = {
                    botId: props.botId,
                    itemKey: props.item.key,
                    read: each(),
                    elements: elementIndex(each().payload),
                    reportTabs: () => props.reportTabs,
                    onReportTabChange: props.onReportTabChange,
                    filters,
                    onFilterChange: props.onReportFilterChange,
                    visible: () => visibleReportElements(each().payload.spec, filters()),
                    showData: () => props.onTabChange("data"),
                    priceConvention: props.priceConvention,
                  };
                  return (
                    <If when={tab() === "report"} else={<DataTab context={context} />}>
                      <Children context={context} ids={root()?.children ?? []} sections />
                    </If>
                  );
                }}
              </Each>
            )}
          </If>
        </If>
      </Scroll>
    </View>
  );
}

/** While the payload loads, or after its read failed: then the reader can read it again. */
function Loading() {
  return (
    <If when={reportRead.error() !== undefined && !reportRead.loading()} else={<Spinner label={t("report.loading")} />}>
      <View class="gap-2 items-start">
        <View role="alert">
          <Text class="text-sm text-muted-foreground">{`✕ ${t("report.loadFailed")}`}</Text>
        </View>
        <Button testID="report-reload" variant="secondary" size="sm" onPress={() => reportRead.refetch()}>
          {t("common.retry")}
        </Button>
      </View>
    </If>
  );
}

/** `upgrade_required` (ADR-056 D10): what to do, and the way to Settings › Updates. */
function Upgrade(props: { text: string; testID?: string }) {
  return (
    <Card size="xs" variant="muted" testID={props.testID} class="gap-2 items-start">
      <Text class="text-sm text-foreground">{props.text}</Text>
      <Button variant="secondary" size="sm" onPress={() => openSettings("updates")}>
        {t("widget.upgrade.check")}
      </Button>
    </Card>
  );
}

function UpgradeBody() {
  return <Upgrade testID="report-upgrade" text={t("report.upgrade.body", { app: brand.productName })} />;
}

/** A stack of nodes; between two sections of the root, a subtle rule. */
function Children(props: { context: ReportContext; ids: readonly string[]; sections?: boolean }) {
  return (
    <View class={props.sections ? "gap-4" : "gap-3"}>
      <Each of={props.ids.filter((id) => props.context.visible().has(id))} key={(id) => id}>
        {(id, index) => (
          <>
            <If when={props.sections && index() > 0 && props.context.elements.get(id())?.type === "section"}>
              <Separator />
            </If>
            <Node context={props.context} id={id()} />
          </>
        )}
      </Each>
    </View>
  );
}

/** One node. Its type never changes while it is mounted (a new rev mounts the tree again), so the branch is chosen once. */
function Node(props: { context: ReportContext; id: string }) {
  const element = props.context.elements.get(props.id);
  if (element === undefined) return null;
  switch (element.type) {
    case "section":
      return (
        <View testID={`report-node-${element.id}`} class="gap-3">
          <View class="gap-0.5">
            <Text role="header" accessibilityLevel={4} class="text-sm font-semibold text-foreground">
              {element.props.heading}
            </Text>
            <If when={element.props.description}>
              <Text class="text-xs text-muted-foreground">{element.props.description}</Text>
            </If>
          </View>
          <Children context={props.context} ids={element.children} />
        </View>
      );
    case "grid":
      return <GridNode context={props.context} element={element} />;
    case "tabs":
      return <TabsNode context={props.context} element={element} />;
    case "narrative":
      return (
        <AiNarrative
          testID={`report-node-${element.id}`}
          markdown={element.props.markdown}
          sources={citedTitles(props.context.read, element.props.citations)}
        />
      );
    case "callout":
      return (
        <AiNarrative
          testID={`report-node-${element.id}`}
          title={element.props.title}
          tone={element.props.tone}
          markdown={element.props.body}
          sources={citedTitles(props.context.read, element.props.citations)}
        />
      );
    case "data_block":
      return <DataBlock context={props.context} blockId={element.props.blockId} emphasis={element.props.emphasis} />;
    case "filter_bar":
      return <FilterBarNode context={props.context} element={element} />;
    case "report_root":
    case "tab_panel":
      // The root is the view itself, and a panel belongs to its `tabs` (L1 checks both).
      return null;
  }
}

/** `columns` columns while the measured width holds two, else one (the inspector and the Sheet are always one). */
function GridNode(props: { context: ReportContext; element: Extract<ReportLayoutElement, { type: "grid" }> }) {
  const width = signal(0);
  const columns = () => (width() >= 2 * MIN_GRID_COLUMN + GRID_GAP ? props.element.props.columns : 1);
  const rows = () => {
    const ids = props.element.children.filter((id) => props.context.visible().has(id));
    const out: string[][] = [];
    for (let at = 0; at < ids.length; at += columns()) out.push(ids.slice(at, at + columns()));
    return out;
  };
  return (
    <View testID={`report-node-${props.element.id}`} class="gap-3" onLayout={(event) => width.set(event.bounds.size.width)}>
      <Each of={rows()} key={(row) => `${columns()}:${row.join(",")}`}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={[...row(), ...Array<string>(columns() - row().length).fill("")]} key="index">
              {(id) => <View class="flex-1 min-w-0">{id() === "" ? null : <Node context={props.context} id={id()} />}</View>}
            </Each>
          </View>
        )}
      </Each>
    </View>
  );
}

/** A filter with this many options or fewer is a row of toggles; one with more is a Select. */
const TOGGLE_OPTIONS = 3;

/**
 * The report's filters (ADR-056 D16): each changes what the view shows, here and nowhere else; nothing goes to the
 * Bot. The store keeps the values with the open document, as it keeps the selected tab panels.
 */
function FilterBarNode(props: { context: ReportContext; element: Extract<ReportLayoutElement, { type: "filter_bar" }> }) {
  return (
    <View testID={`report-node-${props.element.id}`} accessibilityLabel={t("report.filters")} class="flex-row flex-wrap items-center gap-x-4 gap-y-2">
      <Each of={props.element.props.filters} key={(filter) => filter.id}>
        {(filter) => {
          const value = () => props.context.filters()[filter().id] ?? filter().defaultValue;
          const choose = (next: string) => props.context.onFilterChange(filter().id, next);
          return (
            <View class="flex-row items-center gap-2">
              <Text class="text-xs font-medium text-muted-foreground">{filter().label}</Text>
              <If
                when={filter().options.length <= TOGGLE_OPTIONS}
                else={
                  <Select
                    testID={`report-filter-${filter().id}`}
                    size="sm"
                    accessibilityLabel={filter().label}
                    items={filter().options.map((option) => ({ value: option.value, title: option.label }))}
                    value={value()}
                    onValueChange={(next) => next !== null && choose(next)}
                  />
                }
              >
                <ToggleGroup testID={`report-filter-${filter().id}`}>
                  <Each of={filter().options} key={(option) => option.value}>
                    {(option) => (
                      <Toggle
                        testID={`report-filter-${filter().id}-${option().value}`}
                        variant="outline"
                        size="sm"
                        accessibilityLabel={`${filter().label}: ${option().label}`}
                        pressed={value() === option().value}
                        // A pressed toggle stays pressed: a filter always has a value.
                        onPressedChange={() => choose(option().value)}
                      >
                        {option().label}
                      </Toggle>
                    )}
                  </Each>
                </ToggleGroup>
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

/** `ui/Tabs`, with the widget `tabs` look and keys; the store keeps the selected panel with the detail. */
function TabsNode(props: { context: ReportContext; element: Extract<ReportLayoutElement, { type: "tabs" }> }) {
  const panels = () =>
    props.element.children.flatMap((id) => {
      const panel = props.context.elements.get(id);
      return panel?.type === "tab_panel" ? [panel] : [];
    });
  const selected = () => {
    const chosen = props.context.reportTabs()[props.element.id];
    return panels().some((panel) => panel.id === chosen) ? chosen! : props.element.props.defaultTabId;
  };
  return (
    <View testID={`report-node-${props.element.id}`} class="gap-3">
      <Scroll horizontal>
        <Tabs value={selected()} onValueChange={(value) => props.context.onReportTabChange(props.element.id, value)}>
          <TabsList variant="line" accessibilityLabel={t("report.tabsLabel")}>
            <Each of={panels()} key={(panel) => panel.id}>
              {(panel) => <TabsTrigger value={panel().id}>{panel().props.label}</TabsTrigger>}
            </Each>
          </TabsList>
        </Tabs>
      </Scroll>
      <Each of={panels().filter((panel) => panel.id === selected())} key={(panel) => panel.id}>
        {(panel) => <Children context={props.context} ids={panel().children} />}
      </Each>
    </View>
  );
}

/** A compact block draws its item with `layout: "compact"` (ADR-056 D8). */
const withLayout = (item: BlockItem, emphasis: "primary" | "compact"): BlockItem =>
  emphasis === "compact" ? ({ ...item, props: { ...item.props, layout: "compact" } } as BlockItem) : item;

/** A muted block state (ADR-056 D8 invariant 4): symbol and text, never the destructive color. */
function MutedState(props: { text: string; children?: JSX.Element }) {
  return (
    <Card size="xs" variant="muted" class="gap-2 items-start">
      <Text class="text-sm text-muted-foreground">{props.text}</Text>
      {props.children}
    </Card>
  );
}

/** One data block: its title, its body without the card's Expand footer, and its source with its own Data as of. */
function DataBlock(props: { context: ReportContext; blockId: string; emphasis: "primary" | "compact" }) {
  const view = blockView(props.context.read, props.blockId);
  if (view === null) return null;
  return (
    <View testID={`report-block-${props.blockId}`} class="gap-1">
      <Text role="header" accessibilityLevel={5} class="text-xs font-semibold text-foreground">
        {blockTitle(view)}
      </Text>
      <BlockBody context={props.context} view={view} emphasis={props.emphasis} />
    </View>
  );
}

function BlockBody(props: { context: ReportContext; view: BlockView; emphasis: "primary" | "compact" }) {
  const view = props.view;
  switch (view.state) {
    case "upgrade":
      return <Upgrade testID={`report-block-${view.spec.blockId}-upgrade`} text={t("report.upgrade.block", { app: brand.productName })} />;
    case "failed":
    case "unavailable":
      return <NotLoaded context={props.context} view={view} />;
    case "ready": {
      const item = withLayout(view.item, props.emphasis);
      const tab = signal(0);
      return (
        <View class="gap-1">
          <ErrorBoundary fallback={() => <MutedState text={`✕ ${t("report.block.notDrawn")}`} />}>
            {/* As tall as its content: the view scrolls, so a block never clips (a chat card keeps its fixed height, ADR-053 D2). */}
            <View class="gap-2">
              {isFinance(item) ? (
                <FinanceBody
                  item={item}
                  locale={appLocale()}
                  priceConvention={props.context.priceConvention}
                  allowedOrigins={brand.externalOrigins}
                  onExpand={props.context.showData}
                />
              ) : (
                <WidgetBody content={item} tab={tab()} onTabChange={(next) => tab.set(next)} allowedOrigins={brand.externalOrigins} />
              )}
            </View>
          </ErrorBoundary>
          <Text testID={`report-block-${view.spec.blockId}-source`} class="text-xs text-muted-foreground">
            {blockAsOf(view)}
          </Text>
        </View>
      );
    }
  }
}

/** A failed or unavailable block, with Try again only where L1 allows a retry (ADR-056 D4). */
function NotLoaded(props: { context: ReportContext; view: Extract<BlockView, { state: "failed" | "unavailable" }> }) {
  const blockId = props.view.spec.blockId;
  const retry = () => reportBlockRetry(props.context.itemKey, blockId);
  return (
    <MutedState text={props.view.state === "failed" ? `✕ ${t("report.block.failed")}` : `○ ${t("report.block.unavailable")}`}>
      <If when={canRetry(props.context.read, blockId)}>
        <Button
          testID={`report-block-${blockId}-retry`}
          variant="secondary"
          size="sm"
          loading={retry()?.running === true}
          onPress={() => void retryReportBlock(props.context.botId, props.context.itemKey, blockId)}
        >
          {t("common.retry")}
        </Button>
      </If>
      <If when={retry()?.error}>
        {(code) => <Text class="text-xs text-muted-foreground">{errorText(code())}</Text>}
      </If>
    </MutedState>
  );
}

/** The result of the last export of the open report: where its file was written, or why it was not. */
type ExportResult = { readonly path: string } | { readonly error: string };

const exportText = (result: ExportResult) =>
  "path" in result ? t("report.exportedTo", { path: result.path }) : t("report.exportFailed", { reason: result.error });

const printText = (result: ExportResult) =>
  "path" in result ? t("report.printOpened") : t("report.printFailed", { reason: result.error });

/**
 * Runs one export at a time and keeps its result: `run` gives the written file, or null when the reader cancelled,
 * which shows nothing.
 */
function exporter(run: () => Promise<{ path: string } | null>) {
  const result = signal<ExportResult | null>(null);
  const running = signal(false);
  const start = async () => {
    running.set(true);
    try {
      result.set(await run());
    } catch (error) {
      result.set({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      running.set(false);
    }
  };
  return { result, running, start };
}

/**
 * The header's actions for the shown tab, as icons: Print (the Report tab, ADR-056 D18: the print document in the default
 * browser at the filters shown now) or Export CSV (the Data tab), then Google Drive (ADR-0075). What an action did, or
 * why it failed, shows under the header row's end.
 */
function ReportActions(props: {
  botId: string;
  itemKey: string;
  read: ReportRead;
  tab: PanelTab;
  header: PrintHeader;
  filters: () => ReportFilterSelection;
}) {
  const printing = exporter(() =>
    printReport(reportFileName(props.header.title, "html"), reportPrintHtml(props.header, props.read, props.filters())),
  );
  const exporting = exporter(() => saveFile(reportFileName(props.header.title, "csv"), reportCsv(props.header.title, props.read)));
  const driveFailed = signal<string | null>(null);
  const status = (): { testID: string; text: string } | null => {
    const failed = driveFailed();
    if (failed !== null) return { testID: "report-drive-error", text: t("drive.saveFailed", { reason: failed }) };
    const printed = props.tab === "report" ? printing.result() : null;
    if (printed !== null) return { testID: "report-print-status", text: printText(printed) };
    const exported = props.tab === "data" ? exporting.result() : null;
    return exported === null ? null : { testID: "report-export-status", text: exportText(exported) };
  };
  return (
    <View class="items-end gap-1">
      <View class="flex-row items-center">
        <If
          when={props.tab === "report"}
          else={
            <Tooltip content={t("report.exportCsv")}>
              <Button testID="report-export-csv" variant="ghost" size="icon-sm" accessibilityLabel={t("report.exportCsv")} loading={exporting.running()} onPress={() => void exporting.start()}>
                <Icon name="download" />
              </Button>
            </Tooltip>
          }
        >
          <Tooltip content={t("report.print")}>
            <Button testID="report-print" variant="ghost" size="icon-sm" accessibilityLabel={t("report.print")} loading={printing.running()} onPress={() => void printing.start()}>
              <Icon name="printer" />
            </Button>
          </Tooltip>
        </If>
        <DriveButton
          testID={props.tab === "report" ? "report-drive-pdf" : "report-drive-table"}
          botId={props.botId}
          itemKey={props.itemKey}
          rev={props.read.rev}
          kind={props.tab === "report" ? "report_pdf" : "report_table"}
          target={() =>
            props.tab === "report"
              ? { kind: "report_pdf", key: props.itemKey, rev: props.read.rev, title: props.header.title, html: reportPrintHtml(props.header, props.read, props.filters()) }
              : { kind: "report_table", key: props.itemKey, rev: props.read.rev, title: props.header.title, csv: reportCsv(props.header.title, props.read) }
          }
          onFailed={(reason) => driveFailed.set(reason)}
        />
      </View>
      <If when={status()}>
        {(shown) => <Text testID={shown().testID} class="max-w-60 text-right text-xs text-muted-foreground">{shown().text}</Text>}
      </If>
    </View>
  );
}

/**
 * Google Drive (ADR-0075), shown only while Drive is connected: the Drive mark, with a check once Drive holds this rev.
 * Without the check a press saves the report (a PDF of the print document, or the Data tab's tables as a Google Sheet),
 * into the same Drive file when an older rev is there; with it, a press opens the file in Drive.
 */
function DriveButton(props: {
  testID: string;
  botId: string;
  itemKey: string;
  rev: number;
  kind: DriveSaveTarget["kind"];
  target: () => DriveSaveTarget;
  onFailed: (reason: string | null) => void;
}) {
  const saving = signal(false);
  const saved = () => {
    const file = driveSavedFor(props.botId, props.itemKey, props.kind);
    return file !== undefined && file.rev >= props.rev ? file : null;
  };
  const press = async () => {
    const file = saved();
    if (file !== null) return void openAllowedExternalUrl(file.url, DRIVE_LINK_ORIGINS);
    saving.set(true);
    props.onFailed(null);
    try {
      await saveToDrive(props.botId, props.target());
    } catch (error) {
      props.onFailed(error instanceof Error ? error.message : String(error));
    } finally {
      saving.set(false);
    }
  };
  const label = () => t(saved() === null ? "drive.save" : "drive.openInDrive");
  return (
    <If when={driveConnected()}>
      <Tooltip content={label()}>
        <Button testID={saved() === null ? props.testID : `${props.testID}-open`} variant="ghost" size="icon-sm" accessibilityLabel={label()} loading={saving()} onPress={() => void press()}>
          <View class="size-4 items-center justify-center">
            <Image src={driveMark} accessibilityElementsHidden class="w-4 h-[14px]" />
            <If when={saved()}>
              <View class="absolute -right-1 -bottom-1 size-2.5 items-center justify-center rounded-full bg-success">
                <Icon name="check" class="size-2 text-background" />
              </View>
            </If>
          </View>
        </Button>
      </Tooltip>
    </If>
  );
}

/** The Data tab: each block's tables in the report's block order, or why it has none. */
function DataTab(props: { context: ReportContext }) {
  return (
    <View class="gap-4">
      <Each of={props.context.read.payload.spec.blocks} key={(block) => block.blockId}>
        {(block) => {
          const view = blockView(props.context.read, block().blockId);
          if (view === null) return null;
          switch (view.state) {
            case "ready":
              return <DataView tables={() => blockTables(view.item)} />;
            case "upgrade":
              return <Text class="text-sm text-muted-foreground">{t("report.upgrade.block", { app: brand.productName })}</Text>;
            case "failed":
              return <Text class="text-sm text-muted-foreground">{`${blockTitle(view)}: ✕ ${t("report.block.failed")}`}</Text>;
            case "unavailable":
              return <Text class="text-sm text-muted-foreground">{`${blockTitle(view)}: ○ ${t("report.block.unavailable")}`}</Text>;
          }
        }}
      </Each>
    </View>
  );
}
