import { ErrorBoundary, Scroll, Text } from "nsh";
import brand from "../../../../../brand.config.ts";
import type { FinanceItem, HostItem } from "../../../../../src/widgets/types.ts";
import { appLocale, t } from "../../../i18n.ts";
import { Sheet, Tab, Tabs } from "../../../ui/index.ts";
import type { PriceConvention } from "../../../ui/price.ts";
import { financeTables } from "../finance/data.ts";
import { FinanceBody } from "../finance/FinanceBody.tsx";
import { ActionCard, actionItem, type ActionProps } from "./ActionCard.tsx";
import { isAction, isDrawn, isFinance, panelTabs, type DrawnItem, type PanelTab } from "./catalog.ts";
import { dataTables, type DataTableModel } from "./data.ts";
import { DataView } from "./DataTable.tsx";
import { WidgetBody } from "./WidgetBody.tsx";
import { UnsupportedCard, WidgetShell, type ExpandPanel } from "./WidgetShell.tsx";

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
            <If when={actionItem(props.item)} else={<UnsupportedCard item={props.item} />}>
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

export interface WidgetPanelProps {
  item: HostItem;
  open: boolean;
  /** One of `panelTabs(item)`. The owner keeps it, so "+N more" on a card can open the Data tab (ADR-053 Q18). */
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  onOpenChange: (open: boolean) => void;
  priceConvention?: PriceConvention;
}

const TAB_LABELS: Readonly<Record<PanelTab, string>> = { chart: "widget.chart", data: "widget.data" };

/**
 * The Expand panel of one widget: a finance chart, and the content as real tables. A chart that fails to draw falls
 * back to the same tables, as on the card (ADR-053 D7.8 `failed`).
 */
export function WidgetPanel(props: WidgetPanelProps) {
  return (
    <Sheet testID="widget-panel" open={props.open} title={t("widget.panel")} onOpenChange={props.onOpenChange}>
      <Tabs accessibilityLabel={t("widget.panel")}>
        <Each of={panelTabs(props.item)} key={(tab) => tab}>
          {(tab) => (
            <Tab selected={props.tab === tab()} onPress={() => props.onTabChange(tab())}>
              {t(TAB_LABELS[tab()])}
            </Tab>
          )}
        </Each>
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
    </Sheet>
  );
}
