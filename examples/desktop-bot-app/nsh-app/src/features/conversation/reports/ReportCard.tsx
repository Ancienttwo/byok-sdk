import { cleanup, Text, View, type ViewRef } from "nsh";
import brand from "../../../../../brand.config.ts";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import { t } from "../../../i18n.ts";
import { openSettings } from "../../../store.ts";
import { Button, captionTextClass, Card, CardHeader, cx, Separator } from "../../../ui/index.ts";
import type { RestoreFocus } from "../widgets/WidgetShell.tsx";
import { reportCard } from "./model.ts";

/** Opens the report's full view, with the way to give the focus back to the card's Open report button. */
export type OpenReport = (restoreFocus: RestoreFocus) => void;

/**
 * A report in the transcript (ADR-056 D8, DESIGN.md §22): its envelope as a card of one total height in every state and
 * rev, so a retry never moves the rows below it (ADR-053 D2). No narrative and no chart: Open report shows the report.
 * An envelope this renderer cannot read keeps the frame and says what to do (`upgrade_required`, D10). A report that the
 * Host placed without an envelope (ADR-056 D5) keeps it too, says it can't be shown, and cannot be opened.
 */
export function ReportCard(props: { item: ReportItem; onOpen: OpenReport }) {
  const model = () => reportCard(props.item);
  const key = () => props.item.key;
  let opener: ViewRef | undefined;
  cleanup(() => {
    opener = undefined;
  });
  const restoreFocus: RestoreFocus = () => opener?.focus();
  return (
    <Card testID={`report-${key()}`} class="w-full max-w-xl">
      <CardHeader>
        <View class="h-5">
          <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-card-foreground truncate">
            {model().title}
          </Text>
        </View>
        <View class="h-4">
          <Text class={cx(captionTextClass(), "text-muted-foreground truncate")}>{model().subtitle}</Text>
        </View>
      </CardHeader>
      <View testID={`report-${key()}-body`} class="h-11 gap-1">
        <If
          when={model().state === "ready"}
          else={
            <If
              when={model().state === "upgrade"}
              else={
                <View class="h-4">
                  <Text testID={`report-${key()}-unavailable`} class={cx(captionTextClass(), "text-muted-foreground truncate")}>{t("report.unavailable.body")}</Text>
                </View>
              }
            >
              <View class="h-4">
                <Text class={cx(captionTextClass(), "text-foreground truncate")}>{t("report.upgrade.body", { app: brand.productName })}</Text>
              </View>
              <View class="flex-row">
                <Button testID={`report-${key()}-check-updates`} variant="secondary" size="sm" onPress={() => openSettings("updates")}>
                  {t("widget.upgrade.check")}
                </Button>
              </View>
            </If>
          }
        >
          <View class="h-4">
            <Text testID={`report-${key()}-counts`} accessibilityLabel={model().countsLabel} class={cx(captionTextClass(), "text-muted-foreground truncate")}>
              {model().counts}
            </Text>
          </View>
          <View class="h-4">
            <Text testID={`report-${key()}-as-of`} class={cx(captionTextClass(), "text-muted-foreground truncate")}>{model().asOf}</Text>
          </View>
        </If>
      </View>
      <View testID={`report-${key()}-notice`} accessibilityLiveRegion="polite" class="h-4">
        <Text class={cx(captionTextClass(), "text-muted-foreground truncate")}>{model().hint}</Text>
      </View>
      <View class="gap-1.5">
        <Separator tone="subtle" />
        <View class="h-6 flex-row items-center justify-end">
          <Button
            testID={`report-${key()}-open`}
            variant="ghost"
            size="sm"
            accessibilityLabel={t("report.openNamed", { title: model().title })}
            disabled={model().state === "unavailable"}
            ref={(node) => {
              opener = node;
            }}
            onPress={() => props.onOpen(restoreFocus)}
          >
            {t("report.open")}
          </Button>
        </View>
      </View>
    </Card>
  );
}
