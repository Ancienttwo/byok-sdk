import { cleanup, Image, resource, Scroll, signal, Text, View, type JSX } from "nsh";
import { GenUiItem, type ReadResult, type RendererSource } from "gen-ui";
import driveMark from "../../../../assets/connectors/google-drive.svg";
import brand from "../../../../../brand.config.ts";
import { DRIVE_LINK_ORIGINS, type DriveSaveTarget } from "../../../../../src/bridge/domains/drive.ts";
import { appLocale, priceConventionOverride, t } from "../../../i18n.ts";
import { openAllowedExternalUrl } from "../../../links.ts";
import {
  closeWidgetDetail,
  driveConnected,
  driveSavedFor,
  noteWidgetDetailFocus,
  printReport,
  retryReportBlock,
  saveFile,
  saveToDrive,
  setWidgetDetailTab,
  submitAction,
  widgetDetail,
  widgetDetailInInspector,
  type DetailItem,
} from "../../../store.ts";
import { Button, Icon, Sheet, SheetContent, SheetHeader, SheetTitle, Spinner, Tabs, TabsList, TabsTrigger, Tooltip } from "../../../ui/index.ts";
import { dataBlocks, type DataBlock } from "./data.ts";
import { DataView } from "./DataView.tsx";
import { reportCsv, reportFileName } from "./export.ts";
import { catalogRegistry, itemAppearance, itemRenderer } from "./renderer.tsx";
import { readerSelection, readReport, reportCard, reportDocument } from "./reports.ts";
import { contentOf, panelTabs, type PanelTab, type ReportShape, type SurfaceContent, type WidgetShape } from "./surface.ts";
import { widgetSource, WidgetSurface, widgetTitle } from "./WidgetCard.tsx";

const TAB_LABELS: Readonly<Record<PanelTab, string>> = { chart: "widget.chart", data: "widget.data", report: "report.tab.report" };

/** The report's tabs (ADR-056 D8). */
export const REPORT_TABS: readonly PanelTab[] = ["report", "data"];

/** The Data tab of a surface: each block's tables in reading order, hidden blocks too, or why a block has none. */
function DataTab(props: { blocks: () => readonly DataBlock[] }) {
  return (
    <View class="gap-4">
      <If when={props.blocks().length > 0} else={<Text class="text-sm text-muted-foreground">{t("widget.noData")}</Text>}>
        <Each of={props.blocks()} key={(block) => block.componentId}>
          {(block) => (
            <View testID={`data-block-${block().componentId}`} class="gap-1">
              <If
                when={"tables" in block() ? (block() as Extract<DataBlock, { tables: unknown }>) : null}
                else={<Text class="text-sm text-muted-foreground">{`${block().title}: ✕ ${(block() as Extract<DataBlock, { reason: string }>).reason}`}</Text>}
              >
                {(ready) => <DataView tables={() => ready().tables} />}
              </If>
            </View>
          )}
        </Each>
      </If>
    </View>
  );
}

function PanelTabs(props: { tabs: readonly PanelTab[]; tab: PanelTab; label: string; onTabChange: (tab: PanelTab) => void }) {
  return (
    <Tabs value={props.tab} onValueChange={(value) => props.onTabChange(value as PanelTab)}>
      <TabsList accessibilityLabel={props.label}>
        <Each of={props.tabs} key={(tab) => tab}>
          {(tab) => <TabsTrigger value={tab()}>{t(TAB_LABELS[tab()])}</TabsTrigger>}
        </Each>
      </TabsList>
    </Tabs>
  );
}

/**
 * A widget's detail panel: its title, a finance widget's chart (the surface again, in the panel's own renderer), and its
 * Data tables. A chart that fails to draw shows its tables in its place.
 */
export function WidgetDetails(props: { testID: string; botId: string; item: WidgetShape; tab: PanelTab; onTabChange: (tab: PanelTab) => void; trailing?: JSX.Element }) {
  const tabs = () => panelTabs(props.item);
  const tab = () => (tabs().includes(props.tab) ? props.tab : tabs()[0]!);
  // The chart tab draws no action: only a finance widget has it, and fin-ui's components send none.
  const source = widgetSource(() => props.item, async () => {
    throw new Error("The detail panel sends no actions");
  });
  const content = () => contentOf(props.item.surface);
  return (
    <View testID={props.testID} class="flex-1 gap-3">
      <View class="flex-row items-start gap-1">
        <View class="flex-1 min-w-0">
          <Text role="header" accessibilityLevel={3} class="text-base font-semibold text-foreground">
            {widgetTitle(props.item)}
          </Text>
        </View>
        {props.trailing}
      </View>
      <PanelTabs tabs={tabs()} tab={tab()} label={t("widget.panel")} onTabChange={props.onTabChange} />
      <Scroll class="flex-1" contentClass="gap-4">
        <If
          when={tab() === "chart"}
          else={<DataTab blocks={() => (content() === null ? [] : dataBlocks(content()!, appLocale()))} />}
        >
          <WidgetSurface botId={props.botId} item={() => props.item} source={source} testID={`${props.testID}-surface`} />
        </If>
      </Scroll>
    </View>
  );
}

/** The result of the last export of the open report: where its file was written, or why it was not. */
type ExportResult = { readonly path: string } | { readonly error: string };

const exportText = (result: ExportResult) =>
  "path" in result ? t("report.exportedTo", { path: result.path }) : t("report.exportFailed", { reason: result.error });

const printText = (result: ExportResult) =>
  "path" in result ? t("report.printOpened") : t("report.printFailed", { reason: result.error });

/** Runs one export at a time and keeps its result: `run` gives the written file, or null when the reader cancelled. */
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
 * The header's actions for the shown tab, as icons: Print (the Report tab, ADR-056 D18: the print document in the
 * default browser at the filters the reader set now) or Export CSV (the Data tab: every block), then Google Drive
 * (ADR-0075). What an action did, or why it failed, shows under the header row's end.
 */
function ReportActions(props: { botId: string; itemKey: string; rev: number; content: SurfaceContent; tab: PanelTab }) {
  const document = () => reportDocument(props.content, readerSelection(props.botId, props.itemKey, props.content));
  const csv = () => reportCsv(document().title, dataBlocks(props.content, appLocale()));
  const printing = exporter(() => printReport(reportFileName(document().title, "html"), document().html));
  const exporting = exporter(() => saveFile(reportFileName(document().title, "csv"), csv()));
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
          rev={props.rev}
          kind={props.tab === "report" ? "report_pdf" : "report_table"}
          target={() =>
            props.tab === "report"
              ? { kind: "report_pdf", key: props.itemKey, rev: props.rev, title: document().title, html: document().html }
              : { kind: "report_table", key: props.itemKey, rev: props.rev, title: document().title, csv: csv() }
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

/**
 * A report's full view (ADR-056 D8, DESIGN.md §22): one header row with the title and Data as of, and the tab's actions;
 * then the Report tab (the surface through gen-ui, in the panel's renderer) and the Data tab. `thread.report` answers
 * the committed rev; a surface of a catalog this app lacks is the upgrade notice. A failed block's Retry asks the Host to
 * run that block again (`thread.retryReportBlock`); its refusal stays a renderer diagnostic.
 */
export function ReportDetails(props: { testID: string; botId: string; item: ReportShape; tab: PanelTab; onTabChange: (tab: PanelTab) => void; trailing?: JSX.Element }) {
  const read = resource(
    () => JSON.stringify([props.botId, props.item.key, props.item.rev]),
    () => readReport(props.botId, props.item.key, props.item.rev),
  );
  const content = () => {
    const current = read();
    return current === undefined ? null : contentOf(current.surface);
  };
  const tab = () => (REPORT_TABS.includes(props.tab) ? props.tab : REPORT_TABS[0]!);
  const source: RendererSource = {
    read: async () => (await readReport(props.botId, props.item.key, props.item.rev)).surface as unknown as ReadResult,
    act: (action) => submitAction({ botId: props.botId, itemKey: props.item.key, action: action.name, values: action.context }),
    retryBlock: (itemKey, componentId) => retryReportBlock(props.botId, itemKey, componentId),
  };
  const card = () => reportCard(props.item);
  return (
    <View testID={props.testID} class="flex-1 gap-3">
      <View class="flex-row items-start gap-1">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text role="header" accessibilityLevel={3} class="text-base font-semibold text-foreground">
            {card().title}
          </Text>
          <If when={card().asOf !== ""}>
            <Text testID="report-as-of" class="text-xs text-muted-foreground">{card().asOf}</Text>
          </If>
        </View>
        <If when={content()}>
          {(current) => <ReportActions botId={props.botId} itemKey={props.item.key} rev={props.item.rev} content={current()} tab={tab()} />}
        </If>
        {props.trailing}
      </View>
      <PanelTabs tabs={REPORT_TABS} tab={tab()} label={t("report.panel")} onTabChange={props.onTabChange} />
      <Scroll class="flex-1" contentClass="gap-4">
        <If when={tab() === "report"} else={
          <If when={read() !== undefined} else={<Loading read={read} />}>
            <If when={content()} else={<Text testID="report-upgrade" class="text-sm text-foreground">{t("report.upgrade.body", { app: brand.productName })}</Text>}>
              {(current) => <DataTab blocks={() => dataBlocks(current(), appLocale())} />}
            </If>
          </If>
        }>
          <Each of={[{ locale: appLocale(), convention: priceConventionOverride() }]} key={(each) => `${each.locale}:${each.convention ?? ""}`}>
            {(each) => (
              <GenUiItem
                renderer={itemRenderer(catalogRegistry(each().locale, each().convention), source)}
                botId={props.botId}
                itemKey={props.item.key}
                projection={() => ({ rev: props.item.rev, acceptedActions: [] })}
                appearance={itemAppearance("report")}
              />
            )}
          </Each>
        </If>
      </Scroll>
    </View>
  );
}

/** While the surface loads, or after its read failed: then the reader can read it again. */
function Loading(props: { read: { error(): unknown; loading(): boolean; refetch(): void } }) {
  return (
    <If when={props.read.error() !== undefined && !props.read.loading()} else={<Spinner label={t("report.loading")} />}>
      <View class="gap-2 items-start">
        <View role="alert">
          <Text class="text-sm text-muted-foreground">{`✕ ${t("report.loadFailed")}`}</Text>
        </View>
        <Button testID="report-reload" variant="secondary" size="sm" onPress={() => props.read.refetch()}>
          {t("common.retry")}
        </Button>
      </View>
    </If>
  );
}

const isReport = (item: DetailItem): item is Extract<DetailItem, { kind: "report" }> => item.kind === "report";

/** The panel's heading and its Close button's label. */
const panelTitle = (item: DetailItem) => t(isReport(item) ? "report.panel" : "widget.panel");
const closeLabel = (item: DetailItem) => t(isReport(item) ? "report.closePanel" : "widget.closePanel");

/** The detail panel bound to the store's one `widgetDetail()` (#2702 D11), for a widget or a report. */
function StoredDetails(props: { testID: string; item: DetailItem; trailing?: JSX.Element }) {
  return (
    // A widget and a report have their own view: switching between them mounts the other.
    <Each of={[props.item]} key={(item) => `${item.kind}:${item.key}`}>
      {(item) => {
        const current = item();
        return isReport(current) ? (
          <ReportDetails
            testID={props.testID}
            botId={widgetDetail()?.botId ?? ""}
            item={item() as ReportShape}
            tab={widgetDetail()?.tab ?? REPORT_TABS[0]!}
            onTabChange={setWidgetDetailTab}
            trailing={props.trailing}
          />
        ) : (
          <WidgetDetails
            testID={props.testID}
            botId={widgetDetail()?.botId ?? ""}
            item={item() as WidgetShape}
            tab={widgetDetail()?.tab ?? panelTabs(item() as WidgetShape)[0]!}
            onTabChange={setWidgetDetailTab}
            trailing={props.trailing}
          />
        );
      }}
    </Each>
  );
}

/**
 * The detail panel as a `Sheet`, while the window is narrower than 1100 pt (#2702 D11). The owner mounts it outside the
 * List, which unmounts the row that scrolls away, for as long as the store keeps the item's detail.
 */
export function WidgetDetailSheet(props: { item: DetailItem }) {
  return (
    <Sheet
      open={widgetDetail()?.open === true && !widgetDetailInInspector()}
      accessibilityLabel={panelTitle(props.item)}
      class="w-96"
      onOpenChange={(open) => {
        // The Sheet also closes when the panel moves to the inspector; only a dismissal closes the panel.
        if (!open && !widgetDetailInInspector()) closeWidgetDetail();
      }}
    >
      <SheetHeader>
        <SheetTitle>{panelTitle(props.item)}</SheetTitle>
      </SheetHeader>
      <SheetContent class="pb-4">
        <If when={!widgetDetailInInspector()}>
          <StoredDetails testID="widget-sheet-details" item={props.item} />
        </If>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The detail panel in the inspector column, at a window width of 1100 pt and more (#2702 D11). It tells the store
 * where the keyboard focus is, so an inspector shortcut that replaces it gives the focus back to its opener (DESIGN.md
 * §12, §22).
 */
export function WidgetDetailPane(props: { item: DetailItem }) {
  // A view removed with the focus inside it hears no `onFocusOut`.
  cleanup(() => noteWidgetDetailFocus(false));
  return (
    <View
      testID="widget-inspector-panel"
      class="flex-1 p-4 gap-3"
      onFocusIn={() => noteWidgetDetailFocus(true)}
      onFocusOut={() => noteWidgetDetailFocus(false)}
    >
      <StoredDetails
        testID="widget-inspector-details"
        item={props.item}
        trailing={
          <Button variant="ghost" testID="widget-inspector-close" size="icon-sm" accessibilityLabel={closeLabel(props.item)} onPress={closeWidgetDetail}>
            <Icon name="x" />
          </Button>
        }
      />
    </View>
  );
}
