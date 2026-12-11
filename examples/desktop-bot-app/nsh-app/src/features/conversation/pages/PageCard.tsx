import { Text, View } from "nsh";
import type { PageItem } from "../../../../../src/host/conversation/view.ts";
import { t } from "../../../i18n.ts";
import { openPage, pageNotice, savePage } from "../../../store.ts";
import { Button, Card, CardHeader, DropdownMenu, DropdownMenuItem, Icon, Separator } from "../../../ui/index.ts";
import { pageSubtitle, versionLine, versionsNewestFirst } from "./model.ts";

/**
 * A web page artifact in the transcript (ADR-0070 D4, DESIGN.md §38): a card of fixed height with the title, "Web page ·
 * Version n · when", the AI-made notice (or why the last open or save failed), then Versions, Save as file… and Open in
 * browser. The page itself only ever opens in the default browser.
 */
export function PageCard(props: { botId: string; item: PageItem }) {
  const key = () => props.item.key;
  const ref = (version?: number) => ({ botId: props.botId, pageId: props.item.pageId, ...(version === undefined ? {} : { version }) });
  const notice = () => pageNotice(key());
  return (
    <Card size="sm" testID={`page-${key()}`} class="w-full max-w-xl">
      <CardHeader>
        <View class="h-5 flex-row items-center gap-2">
          <Icon name="globe" class="text-muted-foreground" />
          <Text role="header" accessibilityLevel={2} class="min-w-0 flex-1 text-sm font-semibold text-card-foreground truncate">
            {props.item.title}
          </Text>
        </View>
        <View class="h-4">
          <Text testID={`page-${key()}-subtitle`} class="text-xs text-muted-foreground truncate">{pageSubtitle(props.item)}</Text>
        </View>
      </CardHeader>
      <View testID={`page-${key()}-notice`} accessibilityLiveRegion="polite" class="h-4">
        <Text class={notice() === undefined ? "text-xs text-muted-foreground truncate" : "text-xs text-destructive truncate"}>
          {notice() ?? t("page.unverified")}
        </Text>
      </View>
      <View class="gap-1.5">
        <Separator />
        <View class="h-6 flex-row items-center gap-1">
          <DropdownMenu
            testID={`page-${key()}-versions-menu`}
            align="start"
            trigger={
              <Button testID={`page-${key()}-versions`} variant="ghost" size="sm" hasPopup accessibilityLabel={t("page.versionsNamed", { title: props.item.title })}>
                <Icon name="history" />
                {t("page.versions")}
              </Button>
            }
          >
            <Each of={versionsNewestFirst(props.item)} key={(summary) => String(summary.version)}>
              {(summary) => (
                <DropdownMenuItem
                  testID={`page-${key()}-version-${summary().version}`}
                  icon="external-link"
                  description={versionLine(summary()).description}
                  onSelect={() => openPage(key(), ref(summary().version))}
                >
                  {versionLine(summary()).title}
                </DropdownMenuItem>
              )}
            </Each>
          </DropdownMenu>
          <View class="flex-1" />
          <Button testID={`page-${key()}-save`} variant="ghost" size="sm" onPress={() => savePage(key(), ref())}>
            {t("page.save")}
          </Button>
          <Button
            testID={`page-${key()}-open`}
            variant="secondary"
            size="sm"
            accessibilityLabel={t("page.openNamed", { title: props.item.title })}
            onPress={() => openPage(key(), ref())}
          >
            <Icon name="external-link" />
            {t("page.open")}
          </Button>
        </View>
      </View>
    </Card>
  );
}
