import { cleanup, ErrorBoundary, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import brand from "../../../../../brand.config.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import { t } from "../../../i18n.ts";
import { openSettings } from "../../../store.ts";
import type { SubmissionNotice } from "./actions.ts";
import { bodyHeight, frameOf, isActionComponent, panelTabs, stateNotice, type PanelTab } from "./catalog.ts";
import type { DataTableModel } from "./data.ts";
import { DataView } from "./DataTable.tsx";
import { Button, Card, CardHeader, Empty, EmptyHeader, EmptyTitle, Separator, Sheet, cn } from "../../../ui/index.ts";

/**
 * Gives the focus back to an Expand button while its card frame is mounted; afterwards it does nothing. The owner calls
 * it when it closes the panel, so the focus returns to the opener whatever the `Sheet` does.
 */
export type RestoreFocus = () => void;

/** Opens the Expand panel on one of its tabs, with the way to give the focus back to the card's Expand button. */
export type ExpandPanel = (restoreFocus: RestoreFocus, tab: PanelTab) => void;

/**
 * Header, meta strip and the footer under a hairline, with the data source and Expand (#2694 D12: the widget id and rev
 * are in the detail panel's Technical details). Each takes one line of fixed height, so no rev changes the card's
 * height. The body gets `expand`, so a control inside it opens the panel with the same focus return as the Expand button.
 */
function Frame(props: { item: HostItem; onExpand: ExpandPanel; body: (expand: (tab: PanelTab) => void) => JSX.Element }) {
  const frame = () => frameOf(props.item);
  let opener: ViewRef | undefined;
  cleanup(() => {
    opener = undefined;
  });
  const restoreFocus: RestoreFocus = () => opener?.focus();
  const expand = (tab: PanelTab) => props.onExpand(restoreFocus, tab);
  return (
    <Card size="sm" testID={`widget-${props.item.id}`} class={cn("w-full", frame().width)}>
      <CardHeader>
        <View class="h-5">
          <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-card-foreground truncate">
            {frame().title}
          </Text>
        </View>
        <View class="h-4">
          <Text class={cn("text-xs", "text-muted-foreground truncate")}>{frame().meta}</Text>
        </View>
      </CardHeader>
      {props.body(expand)}
      <View class="gap-1.5">
        <Separator />
        <View class="h-6 flex-row items-center gap-2">
          <Text testID={`widget-${props.item.id}-source`} class={cn("text-xs", "flex-1 text-muted-foreground truncate")}>
            {frame().source}
          </Text>
          <Button
            testID={`widget-${props.item.id}-expand`}
            variant="ghost"
            size="sm"
            accessibilityLabel={t("widget.expandCard", { title: frame().title })}
            ref={(node) => {
              opener = node;
            }}
            onPress={() => expand(panelTabs(props.item)[0]!)}
          >
            {t("widget.expand")}
          </Button>
        </View>
      </View>
    </Card>
  );
}

/**
 * The fixed-height body, the Submit row of an action component, and the notice line. The row and the line keep their
 * height when they are blank.
 */
function Body(props: { item: HostItem; notice: string; failed?: boolean; action?: JSX.Element; children?: JSX.Element }) {
  return (
    <View class="gap-3">
      <Scroll class={bodyHeight(props.item.component)} contentClass="gap-2">
        {props.children}
      </Scroll>
      <If when={isActionComponent(props.item.component)}>
        <View class="h-8 flex-row items-center">{props.action}</View>
      </If>
      <View testID={`widget-${props.item.id}-notice`} accessibilityLiveRegion="polite" class="h-4">
        <Text class={cn("text-xs", "truncate", props.failed ? "text-destructive" : "text-muted-foreground")}>{props.notice}</Text>
      </View>
    </View>
  );
}

export interface WidgetShellProps<T extends HostItem> {
  item: T;
  /** Draws the card's body. `expand` opens the Expand panel on a tab. */
  draw: (item: () => T, expand: (tab: PanelTab) => void) => JSX.Element;
  /** Builds the Data tables without the drawing, so they stay available when the drawing fails (ADR-053 D1). */
  tables: (item: T) => readonly DataTableModel[];
  /** Draws the Submit row of an action component. */
  action?: (item: () => T) => JSX.Element;
  /** The notice of an action component, whose only Host state is `ready`. */
  notice?: (item: T) => SubmissionNotice;
  /**
   * Opens the Expand panel, with the way to give the focus back to its opener. The owner mounts the panel outside the
   * List, which unmounts the row that scrolls away.
   */
  onExpand: ExpandPanel;
}

/** The card of an item that this renderer draws, in the states ready, partial, empty, degraded and failed. */
export function WidgetShell<T extends HostItem>(props: WidgetShellProps<T>) {
  return (
    <Frame
      item={props.item}
      onExpand={props.onExpand}
      body={(expand) => (
        // Another widget or a new rev draws the body again. A boundary that caught an error does not try again by itself.
        <Each of={[props.item]} key={(item) => `${item.id}:${item.rev}`}>
          {(item) => (
            <ErrorBoundary
              fallback={() => (
                <Body item={item()} notice={t("widget.notice.failed")}>
                  <DataView tables={() => props.tables(item())} />
                </Body>
              )}
            >
              <Body
                item={item()}
                notice={props.notice ? props.notice(item()).text : stateNotice(item())}
                failed={props.notice?.(item()).failed}
                action={props.action?.(item)}
              >
                <If when={item().state !== "empty"} else={<Empty>
                  <EmptyHeader>
                    <EmptyTitle>{t("widget.empty")}</EmptyTitle>
                  </EmptyHeader>
                </Empty>}>
                  {props.draw(item, expand)}
                </If>
              </Body>
            </ErrorBoundary>
          )}
        </Each>
      )}
    />
  );
}

/**
 * `upgrade_required`: an unknown component or a newer spec version. It says what to do and opens Settings › Updates
 * (#2694 D12); the component id and spec version are in the detail panel's Technical details, which Expand opens.
 */
export function UnsupportedCard(props: { item: HostItem; onExpand: ExpandPanel }) {
  return (
    <Frame
      item={props.item}
      onExpand={props.onExpand}
      body={() => (
        <Body item={props.item} notice={t("widget.notice.upgradeRequired")}>
          <View class="gap-2 items-start">
            <Text class="text-sm text-foreground">{t("widget.upgrade.body", { app: brand.productName })}</Text>
            <Button
              testID={`widget-${props.item.id}-check-updates`}
              variant="secondary"
              size="sm"
              onPress={() => openSettings("updates")}
            >
              {t("widget.upgrade.check")}
            </Button>
          </View>
        </Body>
      )}
    />
  );
}
