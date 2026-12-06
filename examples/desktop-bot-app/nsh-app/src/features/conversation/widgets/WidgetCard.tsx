import { cleanup, ErrorBoundary, Scroll, Text, View } from "nsh";
import brand from "../../../../../brand.config.ts";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import type { FinanceItem, HostItem } from "../../../../../src/widgets/types.ts";
import { appLocale, priceConventionOverride, t } from "../../../i18n.ts";
import {
  closeWidgetDetail,
  noteWidgetDetailFocus,
  setReportFilter,
  setReportTab,
  setWidgetDetailTab,
  setWidgetDetailTechnical,
  widgetDetail,
  widgetDetailInInspector,
} from "../../../store.ts";
import { financeTables } from "../finance/data.ts";
import { FinanceBody } from "../finance/FinanceBody.tsx";
import { REPORT_TABS } from "../reports/model.ts";
import { ReportDetails } from "../reports/ReportDetails.tsx";
import { ActionCard, actionItem, type ActionProps } from "./ActionCard.tsx";
import { frameOf, isAction, isDrawn, isFinance, panelTabs, technicalDetails, type DrawnItem, type PanelTab } from "./catalog.ts";
import { dataTables, type DataTableModel } from "./data.ts";
import { DataView } from "./DataTable.tsx";
import { WidgetBody } from "./WidgetBody.tsx";
import { UnsupportedCard, WidgetShell, type ExpandPanel } from "./WidgetShell.tsx";
import { Button, Card, Collapsible, CollapsibleTrigger, Icon, Sheet, SheetContent, SheetHeader, SheetTitle, Tabs, TabsList, TabsTrigger } from "../../../ui/index.ts";
import { type PriceConvention } from "../../../components/index.ts";

type ShownItem = FinanceItem | DrawnItem;

const readOnlyItem = (item: HostItem) => (isDrawn(item) && !isAction(item) ? item : null);
const financeItem = (item: HostItem) => (isFinance(item) ? item : null);
const shownItem = (item: HostItem): ShownItem | null => (isFinance(item) || isDrawn(item) ? item : null);

const financeData = (item: FinanceItem) => financeTables(item, appLocale());

/** The Data tables of an item that this renderer draws, built apart from any drawing (ADR-053 D1). */
const tablesOf = (item: ShownItem): readonly DataTableModel[] => (isFinance(item) ? financeData(item) : dataTables(item));

/** The action props have no effect on a read-only widget. */
export interface WidgetCardProps extends ActionProps {
  item: HostItem;
  /** The selected tab of a `tabs` widget. The owner keeps it by widget id: a recycled List cell loses its signals. */
  tab: number;
  onTabChange: (tab: number) => void;
  onExpand: ExpandPanel;
  /** The user's override of the locale's up and down colors; absent, the locale decides (ADR-053 D1). */
  priceConvention?: PriceConvention;
  /** Defaults to `brand.externalOrigins`. Injectable for tests. */
  allowedOrigins?: readonly string[];
}

/** One widget item as a card, or as the `upgrade_required` card when this renderer cannot draw it. */
export function WidgetCard(props: WidgetCardProps) {
  const allowedOrigins = () => props.allowedOrigins ?? brand.externalOrigins;
  return (
    <If
      when={readOnlyItem(props.item)}
      else={
        <If
          when={financeItem(props.item)}
          else={
            <If when={actionItem(props.item)} else={<UnsupportedCard item={props.item} onExpand={props.onExpand} />}>
              {(item) => (
                <ActionCard
                  item={item()}
                  draft={props.draft}
                  status={props.status}
                  onDraftChange={props.onDraftChange}
                  onConfirm={props.onConfirm}
                  onSubmit={props.onSubmit}
                  onExpand={props.onExpand}
                />
              )}
            </If>
          }
        >
          {(item) => (
            <WidgetShell
              item={item()}
              tables={financeData}
              onExpand={props.onExpand}
              draw={(current, expand) => (
                <FinanceBody
                  item={current()}
                  locale={appLocale()}
                  priceConvention={props.priceConvention}
                  allowedOrigins={allowedOrigins()}
                  onExpand={() => expand("data")}
                />
              )}
            />
          )}
        </If>
      }
    >
      {(item) => (
        <WidgetShell
          item={item()}
          tables={dataTables}
          onExpand={props.onExpand}
          draw={(current) => (
            <WidgetBody
              content={current()}
              tab={props.tab}
              onTabChange={props.onTabChange}
              allowedOrigins={allowedOrigins()}
            />
          )}
        />
      )}
    </If>
  );
}

const TAB_LABELS: Readonly<Record<PanelTab, string>> = { chart: "widget.chart", data: "widget.data", report: "report.tab.report" };

export interface WidgetDetailsProps {
  /** Names the placement: the Sheet's or the inspector's. */
  testID: string;
  item: HostItem;
  /** One of `panelTabs(item)`. The store keeps it, so "+N more" on a card can open the Data tab (ADR-053 Q18). */
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  /** Whether Technical details is open. */
  technical: boolean;
  onTechnicalChange: (open: boolean) => void;
  priceConvention?: PriceConvention;
}

/**
 * The detail panel's content: the widget's title and as-of line, a finance chart, the content as real tables, and
 * Technical details (#2694 D12: the widget id and rev, the component id, spec version and state). A chart that fails to
 * draw falls back to the same tables, as on the card (ADR-053 D7.8 `failed`).
 */
export function WidgetDetails(props: WidgetDetailsProps) {
  const frame = () => frameOf(props.item);
  return (
    <View testID={props.testID} class="flex-1 gap-3">
      <View class="gap-0.5">
        <Text role="header" accessibilityLevel={3} class="text-base font-semibold text-foreground">
          {frame().title}
        </Text>
        <If when={frame().meta !== ""}>
          <Text class="text-xs text-muted-foreground">{frame().meta}</Text>
        </If>
      </View>
      <Tabs value={props.tab} onValueChange={(value) => props.onTabChange(value as PanelTab)}>
        <TabsList accessibilityLabel={t("widget.panel")}>
          <Each of={panelTabs(props.item)} key={(tab) => tab}>
            {(tab) => <TabsTrigger value={tab()}>{t(TAB_LABELS[tab()])}</TabsTrigger>}
          </Each>
        </TabsList>
      </Tabs>
      <Scroll class="flex-1" contentClass="gap-4">
        <If when={shownItem(props.item)} else={<Text class="text-sm text-muted-foreground">{t("widget.noData")}</Text>}>
          {(shown) => (
            <Each of={[shown()]} key={(current) => `${current.id}:${current.rev}`}>
              {(current) => (
                <If
                  when={props.tab === "chart" ? financeItem(current()) : null}
                  else={<DataView tables={() => tablesOf(current())} />}
                >
                  {(item) => (
                    <ErrorBoundary fallback={() => <DataView tables={() => tablesOf(current())} />}>
                      <FinanceBody
                        item={item()}
                        locale={appLocale()}
                        priceConvention={props.priceConvention}
                        allowedOrigins={brand.externalOrigins}
                        onExpand={() => props.onTabChange("data")}
                      />
                    </ErrorBoundary>
                  )}
                </If>
              )}
            </Each>
          )}
        </If>
      </Scroll>
      <Card size="xs">
        <Collapsible
          open={props.technical}
          trigger={<CollapsibleTrigger testID="widget-technical" open={props.technical} onOpenChange={props.onTechnicalChange}>{t("widget.technical")}</CollapsibleTrigger>}
        >
          <View class="gap-2 border-t border-border pt-2">
          <Each of={technicalDetails(props.item)}>
            {(line) => <Text class="text-xs font-mono text-muted-foreground">{line()}</Text>}
          </Each>
          </View>
        </Collapsible>
      </Card>
    </View>
  );
}

/** What the detail panel shows: a widget (Expand) or a report (Open report, ADR-056 D8). */
export type PanelItem = HostItem | ReportItem;

const isReport = (item: PanelItem): item is ReportItem => item.kind === "report";

/** The panel's heading and its Close button's label. */
const panelTitle = (item: PanelItem) => t(isReport(item) ? "report.panel" : "widget.panel");
const closeLabel = (item: PanelItem) => t(isReport(item) ? "report.closePanel" : "widget.closePanel");

/** The detail panel bound to the store's one `widgetDetail()` (#2702 D11), for a widget or a report. */
function StoredDetails(props: { testID: string; item: PanelItem }) {
  return (
    // A widget and a report have their own view: switching between them mounts the other.
    <Each of={[props.item]} key={(item) => item.kind}>
      {(item) =>
        isReport(item()) ? (
          <ReportDetails
            testID={props.testID}
            botId={widgetDetail()?.botId ?? ""}
            item={item() as ReportItem}
            tab={widgetDetail()?.tab ?? REPORT_TABS[0]!}
            onTabChange={setWidgetDetailTab}
            technical={widgetDetail()?.technical === true}
            onTechnicalChange={setWidgetDetailTechnical}
            reportTabs={widgetDetail()?.reportTabs ?? {}}
            onReportTabChange={setReportTab}
            reportFilters={widgetDetail()?.reportFilters ?? {}}
            onReportFilterChange={setReportFilter}
            priceConvention={priceConventionOverride()}
          />
        ) : (
          <WidgetDetails
            testID={props.testID}
            item={item() as HostItem}
            tab={widgetDetail()?.tab ?? panelTabs(item() as HostItem)[0]!}
            onTabChange={setWidgetDetailTab}
            technical={widgetDetail()?.technical === true}
            onTechnicalChange={setWidgetDetailTechnical}
            priceConvention={priceConventionOverride()}
          />
        )
      }
    </Each>
  );
}

/**
 * The detail panel as a `Sheet`, while the window is narrower than 1100 pt (#2702 D11). The owner mounts it outside the
 * List, which unmounts the row that scrolls away, for as long as the store keeps the item's detail.
 */
export function WidgetDetailSheet(props: { item: PanelItem }) {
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
        <StoredDetails testID="widget-sheet-details" item={props.item} />
      </SheetContent>
    </Sheet>
  );
}

/**
 * The detail panel in the inspector column, at a window width of 1100 pt and more (#2702 D11). It tells the store
 * where the keyboard focus is, so an inspector shortcut that replaces it gives the focus back to its opener (DESIGN.md
 * §12, §22).
 */
export function WidgetDetailPane(props: { item: PanelItem }) {
  // A view removed with the focus inside it hears no `onFocusOut`.
  cleanup(() => noteWidgetDetailFocus(false));
  return (
    <View
      testID="widget-inspector-panel"
      class="flex-1 p-4 gap-3"
      onFocusIn={() => noteWidgetDetailFocus(true)}
      onFocusOut={() => noteWidgetDetailFocus(false)}
    >
      <View class="flex-row items-center justify-between gap-2">
        <Text role="header" accessibilityLevel={2} class="text-xs font-semibold text-muted-foreground">
          {panelTitle(props.item)}
        </Text>
        <Button
          variant="ghost"
          testID="widget-inspector-close"
          size="icon-sm"
          accessibilityLabel={closeLabel(props.item)}
          onPress={closeWidgetDetail}
        >
          <Icon name="x" />
        </Button>
      </View>
      <StoredDetails testID="widget-inspector-details" item={props.item} />
    </View>
  );
}
