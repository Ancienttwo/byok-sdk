import { Text, View } from "nsh";
import type { ToolsetRegistryView } from "../../../../src/bridge/domains/settings.ts";
import { t } from "../../i18n.ts";
import { Button, Checkbox, Spinner } from "../../ui/index.ts";

export function BotToolsPanel(props: {
  registry: ToolsetRegistryView | undefined;
  selected: readonly string[];
  collision: string | undefined;
  error: string | null;
  loading: boolean;
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
  onRefresh: () => void;
  onConfigure: () => void;
}) {
  return (
    <View testID="conv-profile-tools" class="gap-3">
      <Text class="text-xs text-muted-foreground">{t("mcp.admissionNote")}</Text>
      <View class="flex-row flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" testID="conv-tools-settings" onPress={props.onConfigure} disabled={props.disabled}>
          {t("profile.toolsSettings")}
        </Button>
        <Button size="sm" variant="ghost" testID="conv-tools-refresh" onPress={props.onRefresh} disabled={props.disabled || props.loading}>
          {t("common.refresh")}
        </Button>
      </View>
      <If when={props.loading}><Spinner label={t("mcp.loading")} /></If>
      <If when={props.error}>
        {(error) => <View role="alert"><Text class="text-xs text-destructive">{error()}</Text></View>}
      </If>
      <If when={props.registry?.toolsets.length === 0 && !props.loading}>
        <Text class="text-sm text-muted-foreground">{t("mcp.empty")}</Text>
      </If>
      <Each of={props.registry?.toolsets ?? []} key={(toolset) => toolset.id}>
        {(toolset) => (
          <View class="gap-1">
            <Checkbox
              testID={`conv-toolset-${toolset().id}`}
              label={toolset().id}
              checked={props.selected.includes(toolset().id)}
              disabled={!toolset().botAdmitted || props.disabled || props.loading}
              onChange={(checked) => props.onToggle(toolset().id, checked)}
            />
            <If when={!toolset().botAdmitted}>
              <Text class="text-xs text-muted-foreground">{t("mcp.notAdmitted")}</Text>
            </If>
          </View>
        )}
      </Each>
      <If when={props.collision}>
        {(server) => (
          <View role="alert" testID="conv-tools-collision">
            <Text class="text-xs text-destructive">{t("profile.toolsCollision", { server: server() })}</Text>
          </View>
        )}
      </If>
    </View>
  );
}
