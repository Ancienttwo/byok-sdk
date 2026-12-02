import { Scroll, Text } from "nsh";
import brand from "../../../../../brand.config.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import { t } from "../../../i18n.ts";
import { Sheet, Tab, Tabs } from "../../../ui/index.ts";
import { ActionCard, actionItem, type ActionProps } from "./ActionCard.tsx";
import { isAction, isDrawn } from "./catalog.ts";
import { dataTables } from "./data.ts";
import { DataView } from "./DataTable.tsx";
import { WidgetBody } from "./WidgetBody.tsx";
import { UnsupportedCard, WidgetShell, type RestoreFocus } from "./WidgetShell.tsx";

const drawnItem = (item: HostItem) => (isDrawn(item) ? item : null);
const readOnlyItem = (item: HostItem) => (isDrawn(item) && !isAction(item) ? item : null);

/** The action props have no effect on a read-only widget. */
export interface WidgetCardProps extends ActionProps {
  item: HostItem;
  /** The selected tab of a `tabs` widget. The owner keeps it by widget id: a recycled List cell loses its signals. */
  tab: number;
  onTabChange: (tab: number) => void;
  onExpand: (restoreFocus: RestoreFocus) => void;
  /** Defaults to `brand.externalOrigins`. Injectable for tests. */
  allowedOrigins?: readonly string[];
}

/** One widget item as a card, or as the `upgrade_required` card when this renderer cannot draw it. */
export function WidgetCard(props: WidgetCardProps) {
  return (
    <If
      when={readOnlyItem(props.item)}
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
          tables={dataTables}
          onExpand={props.onExpand}
          draw={(current) => (
            <WidgetBody
              content={current()}
              tab={props.tab}
              onTabChange={props.onTabChange}
              allowedOrigins={props.allowedOrigins ?? brand.externalOrigins}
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
  onOpenChange: (open: boolean) => void;
}

/** The Expand panel of one widget: its content as real tables. The base components have no chart. */
export function WidgetPanel(props: WidgetPanelProps) {
  return (
    <Sheet testID="widget-panel" open={props.open} title={t("widget.panel")} onOpenChange={props.onOpenChange}>
      <Tabs accessibilityLabel={t("widget.panel")}>
        <Tab selected>{t("widget.data")}</Tab>
      </Tabs>
      <Scroll class="flex-1" contentClass="gap-4">
        <If when={drawnItem(props.item)} else={<Text class="text-sm text-muted-foreground">{t("widget.noData")}</Text>}>
          {(item) => (
            <Each of={[item()]} key={(current) => `${current.id}:${current.rev}`}>
              {(current) => <DataView tables={() => dataTables(current())} />}
            </Each>
          )}
        </If>
      </Scroll>
    </Sheet>
  );
}
