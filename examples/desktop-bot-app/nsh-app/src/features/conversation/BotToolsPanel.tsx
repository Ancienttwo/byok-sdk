import { Text, View } from "nsh";
import type { ToolsetRegistryView, ToolsetView } from "../../../../src/bridge/domains/settings.ts";
import { formatNumber, t } from "../../i18n.ts";
import { Badge, Button, captionTextClass, Checkbox, cx, Spinner, Surface, type BadgeVariant } from "../../ui/index.ts";
import { SheetSection } from "./SheetSection.tsx";

/** Only the states that need the user get a tinted pill (status glyph rule); the rest stay muted text. */
const ATTENTION: Partial<Record<ToolsetView["lifecycle"], { variant: BadgeVariant; symbol: string }>> = {
  unauthorized: { variant: "warning", symbol: "▲" },
  degraded: { variant: "warning", symbol: "!" },
  crashed: { variant: "danger", symbol: "✕" },
  incompatible: { variant: "danger", symbol: "⊘" },
};

/** The Toolsets section of the Bot sheet's Tools tab: each admitted toolset as a checkbox with its state. */
export function BotToolsPanel(props: {
  registry: ToolsetRegistryView | undefined;
  selected: readonly string[];
  /** Whether the Bot's agent takes toolsets; without it the section only says so. */
  supported: boolean;
  collision: string | undefined;
  error: string | null;
  loading: boolean;
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onRetry: () => void;
  onManage: () => void;
}) {
  return (
    <SheetSection
      testID="conv-profile-tools"
      title={t("profile.toolsets")}
      action={
        <Button size="sm" variant="link" testID="conv-tools-settings" onPress={props.onManage} disabled={props.disabled}>
          {t("profile.manageMcp")}
        </Button>
      }
    >
      <If
        when={props.supported}
        else={
          <Text testID="conv-profile-toolsets-unsupported" class={cx(captionTextClass(), "px-1 text-muted-foreground")}>
            {t("mcp.refusal.mcp_toolset_model_unsupported")}
          </Text>
        }
      >
        <View class="gap-1.5">
          <If when={props.loading}><Spinner label={t("mcp.loading")} /></If>
          <If when={props.error}>
            {(error) => (
              <View role="alert" class="flex-row items-center gap-3">
                <Text class={cx(captionTextClass(), "flex-1 text-destructive")}>{error()}</Text>
                <Button size="sm" variant="outline" testID="conv-tools-retry" onPress={props.onRetry} disabled={props.disabled || props.loading}>
                  {t("common.retry")}
                </Button>
              </View>
            )}
          </If>
          <If when={props.registry?.toolsets.length === 0 && !props.loading}>
            <Text class="px-1 text-sm text-muted-foreground">{t("mcp.empty")}</Text>
          </If>
          <If when={(props.registry?.toolsets.length ?? 0) > 0}>
            <Surface class="py-1">
              <Each of={props.registry?.toolsets ?? []} key={(toolset) => toolset.id}>
                {(toolset) => {
                  const attention = () => ATTENTION[toolset().lifecycle];
                  const detail = () => toolset().botAdmitted
                    ? t("profile.toolsetDetail", {
                        exposure: t(`mcp.exposure.${toolset().exposure}`),
                        count: formatNumber(toolset().servers.length),
                      })
                    : t("mcp.notAdmitted");
                  return (
                    <View class="min-h-11 px-3 py-1.5 flex-row items-center gap-3">
                      <View class="flex-1 min-w-0 gap-0.5">
                        <Checkbox
                          testID={`conv-toolset-${toolset().id}`}
                          label={toolset().id}
                          checked={props.selected.includes(toolset().id)}
                          disabled={!toolset().botAdmitted || props.disabled || props.loading}
                          onChange={(checked) => props.onToggle(toolset().id, checked)}
                        />
                        <Text class={cx(captionTextClass(), "pl-6 text-muted-foreground")}>{detail()}</Text>
                      </View>
                      <If
                        when={attention()}
                        else={<Text class={cx(captionTextClass(), "text-muted-foreground")}>{t(`mcp.lifecycle.${toolset().lifecycle}`)}</Text>}
                      >
                        {(meta) => (
                          <Badge variant={meta().variant} symbol={meta().symbol} label={t(`mcp.lifecycle.${toolset().lifecycle}`)} />
                        )}
                      </If>
                    </View>
                  );
                }}
              </Each>
            </Surface>
          </If>
          <If when={props.collision}>
            {(server) => (
              <View role="alert" testID="conv-tools-collision">
                <Text class={cx(captionTextClass(), "px-1 text-destructive")}>{t("profile.toolsCollision", { server: server() })}</Text>
              </View>
            )}
          </If>
          <Text class={cx(captionTextClass(), "px-1 text-muted-foreground")}>{t("profile.toolsetsHint")}</Text>
        </View>
      </If>
    </SheetSection>
  );
}
