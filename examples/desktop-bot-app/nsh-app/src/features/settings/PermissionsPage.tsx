import { t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { hostReady, permissionsView, reloadPermissionsView } from "../../store.ts";
import type {
  HostToolView, LockedToolsetView, PermissionMutationResult, PermissionRulesView, ToolDecision,
} from "../../../../src/bridge/domains/permissions.ts";
import { Badge, Button, Icon, Select, Spinner } from "../../ui/index.ts";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";

/** One rules change at a time; a refusal shows under the tool rules, and a stale revision rereads the view. */
const busy = signal(false);
const failure = signal<string | null>(null);

async function mutate(work: () => Promise<PermissionMutationResult>): Promise<void> {
  if (busy()) return;
  busy.set(true);
  failure.set(null);
  try {
    const result = await work();
    if (result.ok) permissionsView.mutate(result.view);
    else failure.set(t(`permissions.refusal.${result.code}`));
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  } finally {
    busy.set(false);
    reloadPermissionsView();
  }
}

/**
 * Settings › Permissions (ADR-065 D4): the product's own tools are locked; every request, from this app or a paired
 * website, follows each Bot's settings; under them, each browser, computer and product tool's allow / ask / deny (#2856).
 */
export function PermissionsPage() {
  const loadFailure = () => {
    const error = permissionsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="permissions-page" class="gap-6">
      <PageIntro text={hostReady() ? t("permissions.intro") : t("settings.wait")} />
      <If when={loadFailure()}>
        {(message) => (
          <View role="alert" testID="permissions-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("permissions.unavailable", { error: message() })}</Text>
            <Button testID="permissions-retry" variant="outline" size="sm" loading={permissionsView.loading()} onPress={reloadPermissionsView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && loadFailure() === null && permissionsView() === undefined}>
        <Spinner label={t("permissions.loading")} />
      </If>
      <If when={permissionsView()}>
        {(view) => (
          <>
            <If when={view().productToolsets.length > 0}>
              <Section testID="permissions-product" title={t("permissions.product.title")} help={[t("permissions.product.help")]}>
                <Each of={view().productToolsets} key={(toolset) => toolset.id}>
                  {(toolset) => <ProductToolsetRow toolset={toolset()} />}
                </Each>
              </Section>
            </If>
            <LocalSection />
            <ToolRulesSection view={view()} />
          </>
        )}
      </If>
    </View>
  );
}

function LockedBadge() {
  return (
    <Badge variant="outline" accessibilityLabel={t("permissions.locked")}>
      <Icon name="lock" />
      {t("permissions.locked")}
    </Badge>
  );
}

function ProductToolsetRow(props: { toolset: LockedToolsetView }) {
  const tools = () => {
    const names = props.toolset.servers.flatMap((server) => server.approveTools);
    return names.length === 0 ? t("permissions.product.noTools") : names.join(", ");
  };
  return (
    <Row testID={`permissions-product-${props.toolset.id}`} start>
      <View class="flex-1 min-w-40 gap-1">
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="text-sm text-foreground">{props.toolset.label}</Text>
          <LockedBadge />
        </View>
        <If when={props.toolset.description}>
          {(description) => <Text class="text-xs text-muted-foreground">{description()}</Text>}
        </If>
        <Text class="text-xs text-muted-foreground">
          {t(`permissions.product.attachment.${props.toolset.attachment}`)}
        </Text>
        <Text class="text-xs font-mono text-muted-foreground">{tools()}</Text>
      </View>
    </Row>
  );
}

/** Every request follows each Bot's own settings; nothing to change here. */
function LocalSection() {
  const rows = ["toolsets", "files", "effects", "confirmations", "routines", "memory"] as const;
  return (
    <Section testID="permissions-local" title={t("permissions.local.title")} help={[t("permissions.local.help")]}>
      <Each of={rows} key={(row) => row}>
        {(row) => (
          <Row label={t(`permissions.rule.${row()}`)}>
            <Text class="text-xs text-muted-foreground">{t(`permissions.local.${row()}`)}</Text>
          </Row>
        )}
      </Each>
    </Section>
  );
}

const DECISIONS: readonly ToolDecision[] = ["allow", "ask", "deny"];

/** A tool's plain name: the app's own words for browser and computer tools, "<toolset> · <tool>" for a product tool. */
function toolName(row: HostToolView, view: PermissionRulesView): string {
  if (row.family !== "product") return t(`permissions.tool.${row.server}/${row.tool}`);
  const toolset = view.productToolsets.find((entry) => entry.id === row.toolsetId);
  return `${toolset?.label ?? row.toolsetId} · ${row.tool}`;
}

/**
 * Settings › Permissions › "What each tool may do" (#2856, ADR-058 D1 revised): one row per browser, computer and product
 * tool with Allow / Ask me each time / Don't allow. Picking the default clears the override.
 */
function ToolRulesSection(props: { view: PermissionRulesView }) {
  const groups = () => {
    const tools = props.view.tools ?? [];
    const product = props.view.productToolsets
      .map((toolset) => ({ id: `product-${toolset.id}`, title: toolset.label, rows: tools.filter((row) => row.family === "product" && row.toolsetId === toolset.id) }))
      .filter((group) => group.rows.length > 0);
    return [
      { id: "browser", title: t("permissions.tools.browser"), rows: tools.filter((row) => row.family === "browser") },
      { id: "desktop", title: t("permissions.tools.desktop"), rows: tools.filter((row) => row.family === "desktop") },
      ...product,
    ].filter((group) => group.rows.length > 0);
  };
  const choose = (row: HostToolView, decision: ToolDecision) =>
    void mutate(() =>
      bridge.call("permissions.setToolDecision", {
        expectedRevision: props.view.revision,
        server: row.server,
        tool: row.tool,
        decision: decision === row.defaultDecision ? null : decision,
      }),
    );
  return (
    <If when={groups().length > 0}>
      <View testID="permissions-tools" class="gap-4">
        <View class="gap-1">
          <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">{t("permissions.tools.title")}</Text>
          <Text class="text-xs text-muted-foreground">{t("permissions.tools.help")}</Text>
        </View>
        <Each of={groups()} key={(group) => group.id}>
          {(group) => (
            <Section testID={`permissions-tools-${group().id}`} title={group().title}>
              <Each of={group().rows} key={(row) => `${row.server}/${row.tool}`}>
                {(row) => (
                  <Row
                    testID={`permissions-tool-${row().server}-${row().tool}`}
                    label={toolName(row(), props.view)}
                    description={
                      row().decision === row().defaultDecision
                        ? t(`permissions.tools.access.${row().access}`)
                        : `${t(`permissions.tools.access.${row().access}`)} · ${t("permissions.tools.changed", { decision: t(`permissions.tools.decision.${row().defaultDecision}`) })}`
                    }
                  >
                    <Select
                      testID={`permissions-tool-${row().server}-${row().tool}-decision`}
                      items={DECISIONS.map((decision) => ({ value: decision, title: t(`permissions.tools.decision.${decision}`) }))}
                      value={row().decision}
                      disabled={busy()}
                      accessibilityLabel={t("permissions.tools.choiceLabel", { tool: toolName(row(), props.view) })}
                      onValueChange={(value) => {
                        if (value !== null && value !== row().decision) choose(row(), value as ToolDecision);
                      }}
                    />
                  </Row>
                )}
              </Each>
            </Section>
          )}
        </Each>
        <If when={failure()}>
          {(message) => <Text role="alert" testID="permissions-error-save" class="text-xs text-destructive">{message()}</Text>}
        </If>
      </View>
    </If>
  );
}
