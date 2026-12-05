import { effect, ErrorBoundary, Scroll, signal, Text, View, type JSX } from "nsh";
import type { ReportLayoutElement } from "@byok-sdk/protocol/report-layout";
import brand from "../../../../../brand.config.ts";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { appLocale, t } from "../../../i18n.ts";
import { errorText } from "../../../statusCopy.ts";
import {
  openSettings,
  reportBlockRetry,
  reportPayloadOf,
  reportRead,
  requestReport,
  retryReportBlock,
  type ReportReadKey,
} from "../../../store.ts";
import { FinanceBody } from "../finance/FinanceBody.tsx";
import { bodyHeight, isFinance, type PanelTab } from "../widgets/catalog.ts";
import { DataView } from "../widgets/DataTable.tsx";
import { WidgetBody } from "../widgets/WidgetBody.tsx";
import {
  blockSource,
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
  reportTechnical,
  reportTitle,
  type BlockItem,
  type BlockView,
} from "./model.ts";
import { Button, Card, Collapsible, CollapsibleTrigger, Separator, Sheet, Spinner, Tabs, TabsList, TabsTrigger, cn } from "../../../ui/index.ts";
import { AiNarrative, type PriceConvention } from "../../../components/index.ts";

/** The body height of a `compact` data block (DESIGN.md §22); a `primary` one has its component's full body height. */
const COMPACT_BODY_HEIGHT = "h-32";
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
  technical: boolean;
  onTechnicalChange: (open: boolean) => void;
  reportTabs: Readonly<Record<string, string>>;
  onReportTabChange: (tabsId: string, panelId: string) => void;
  priceConvention?: PriceConvention;
}

/**
 * A report's full view (ADR-056 D8, DESIGN.md §22): its header with the report-level Data as of, the Report and Data
 * tabs, and Technical details. The payload comes from `thread.report`, kept in the store by `(itemKey, rev)`. A payload of
 * an unknown schema version or node type is `upgrade_required`; an unknown block kind is only that block's.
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
  return (
    <View testID={props.testID} class="flex-1 gap-3">
      <View class="gap-0.5">
        <Text role="header" accessibilityLevel={3} class="text-base font-semibold text-foreground">
          {root()?.props.title ?? reportTitle(props.item)}
        </Text>
        <If when={root()?.props.subtitle}>
          <Text class={cn("text-xs", "text-muted-foreground")}>{root()?.props.subtitle}</Text>
        </If>
        <If when={supported() && reportAsOf(props.item) !== ""}>
          <Text testID="report-as-of" class={cn("text-xs", "text-muted-foreground")}>{reportAsOf(props.item)}</Text>
        </If>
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
                  const context: ReportContext = {
                    botId: props.botId,
                    itemKey: props.item.key,
                    read: each(),
                    elements: elementIndex(each().payload),
                    reportTabs: () => props.reportTabs,
                    onReportTabChange: props.onReportTabChange,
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
      <Card size="xs">
        <Collapsible
          open={props.technical}
          trigger={<CollapsibleTrigger testID="report-technical" open={props.technical} onOpenChange={props.onTechnicalChange}>{t("widget.technical")}</CollapsibleTrigger>}
        >
          <View class="gap-2 border-t border-border pt-2">
          <Each of={reportTechnical(props.item, read())}>
            {(line) => <Text class={cn("text-xs", "font-mono text-muted-foreground")}>{line()}</Text>}
          </Each>
          </View>
        </Collapsible>
      </Card>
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

/** `upgrade_required` (ADR-056 D10): what to do, and the way to Settings › Updates. Versions are in Technical details. */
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
      <Each of={props.ids} key={(id) => id}>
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
              <Text class={cn("text-xs", "text-muted-foreground")}>{element.props.description}</Text>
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
    const ids = props.element.children;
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
      <Text role="header" accessibilityLevel={5} class={cn("text-xs", "font-semibold text-foreground")}>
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
            <Scroll class={props.emphasis === "primary" ? bodyHeight(item.component) : COMPACT_BODY_HEIGHT} contentClass="gap-2">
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
            </Scroll>
          </ErrorBoundary>
          <Text testID={`report-block-${view.spec.blockId}-source`} class={cn("text-xs", "text-muted-foreground")}>
            {blockSource(view)}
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
        {(code) => <Text class={cn("text-xs", "text-muted-foreground")}>{errorText(code())}</Text>}
      </If>
    </MutedState>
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
