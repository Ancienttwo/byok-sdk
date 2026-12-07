import { t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { connectView, hostReady, permissionsView, reloadPermissionsView } from "../../store.ts";
import type {
  HostToolView, LockedToolsetView, PermissionMutationResult, PermissionRulesView, ToolDecision,
} from "../../../../src/bridge/domains/permissions.ts";
import type { UpdateOriginPermissionsParams } from "../../../../src/host/permissions/types.ts";
import { Badge, Button, Checkbox, Icon, RadioGroup, RadioGroupItem, Select, Spinner } from "../../ui/index.ts";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";

type CloudRules = PermissionRulesView["rules"]["cloud"];

/** One rules change at a time; a refusal shows under the cloud section, and a stale revision rereads the view. */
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

const update = (view: PermissionRulesView, change: Omit<UpdateOriginPermissionsParams, "origin" | "expectedRevision">) =>
  void mutate(() => bridge.call("permissions.updateOrigin", { origin: "cloud", expectedRevision: view.revision, ...change }));

/**
 * Settings › Permissions (ADR-065 D4): what a Bot may do, by where the request came from. The product's own tools are
 * locked; requests from this computer follow each Bot's settings; requests from the paired web account (only when the
 * build has one) are read-only by default and never get external operations or confirmation cards. Under them, each
 * browser, computer and product tool's allow / ask / deny for requests from this computer (#2856).
 */
export function PermissionsPage() {
  const loadFailure = () => {
    const error = permissionsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const account = () => connectView()?.account ?? null;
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
                  {(toolset) => <ProductToolsetRow toolset={toolset()} cloud={account() !== null} />}
                </Each>
              </Section>
            </If>
            <LocalSection />
            <ToolRulesSection view={view()} />
            <If when={account()}>
              {(paired) => <CloudSection view={view()} product={paired().label} />}
            </If>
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

function ProductToolsetRow(props: { toolset: LockedToolsetView; cloud: boolean }) {
  const tools = () => {
    const names = props.toolset.servers.flatMap((server) => server.approveTools);
    return names.length === 0 ? t("permissions.product.noTools") : names.join(", ");
  };
  const origins = () => {
    const local = props.toolset.allowedOrigins.includes("local");
    const cloud = props.toolset.allowedOrigins.includes("cloud");
    return t(`permissions.product.origins.${local && cloud ? "both" : cloud ? "cloud" : "local"}`);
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
          {props.cloud ? ` · ${origins()}` : ""}
        </Text>
        <Text class="text-xs font-mono text-muted-foreground">{tools()}</Text>
      </View>
    </Row>
  );
}

/** Requests made in this app follow each Bot's own settings; nothing to change here. */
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

function CloudSection(props: { view: PermissionRulesView; product: string }) {
  const cloud = (): CloudRules => props.view.rules.cloud;
  const toggleToolset = (id: string, on: boolean) => {
    const next = new Set(cloud().userToolsets);
    if (on) next.add(id);
    else next.delete(id);
    update(props.view, { userToolsets: [...next].sort() });
  };
  const reset = () =>
    void mutate(() => bridge.call("permissions.resetOrigin", { origin: "cloud", expectedRevision: props.view.revision }));
  return (
    <Section
      testID="permissions-cloud"
      title={t("permissions.cloud.title", { product: props.product })}
      help={[t("permissions.cloud.help", { product: props.product })]}
      trailing={
        <Button testID="permissions-cloud-reset" variant="ghost" size="sm" disabled={busy()} onPress={reset}>
          {t("permissions.cloud.reset")}
        </Button>
      }
    >
      <Row label={t("permissions.rule.toolsets")} description={t("permissions.cloud.toolsetsDetail")} start>
        <View class="gap-2">
          <If when={props.view.userToolsets.length === 0}>
            <Text class="text-xs text-muted-foreground">{t("permissions.cloud.noToolsets")}</Text>
          </If>
          <Each of={props.view.userToolsets} key={(toolset) => toolset.id}>
            {(toolset) => (
              <Checkbox
                testID={`permissions-cloud-toolset-${toolset().id}`}
                label={toolset().botAdmitted ? toolset().id : t("permissions.cloud.notAdmitted", { name: toolset().id })}
                checked={cloud().userToolsets.includes(toolset().id)}
                disabled={busy() || !toolset().botAdmitted}
                onChange={(on) => toggleToolset(toolset().id, on)}
              />
            )}
          </Each>
        </View>
      </Row>
      <Row label={t("permissions.rule.files")} description={t("permissions.cloud.filesDetail")} start>
        <RadioGroup
          testID="permissions-cloud-files"
          value={cloud().workspaceAccess}
          accessibilityLabel={t("permissions.rule.files")}
          onValueChange={(value) => update(props.view, { workspaceAccess: value as CloudRules["workspaceAccess"] })}
        >
          <RadioGroupItem testID="permissions-cloud-files-read_only" value="read_only" label={t("permissions.cloud.files.read_only")} disabled={busy()} />
          <RadioGroupItem testID="permissions-cloud-files-disabled" value="disabled" label={t("permissions.cloud.files.disabled")} disabled={busy()} />
        </RadioGroup>
      </Row>
      <LockedRow testID="permissions-cloud-effects" label={t("permissions.rule.effects")} value={t("permissions.cloud.effects")} />
      <LockedRow testID="permissions-cloud-confirmations" label={t("permissions.rule.confirmations")} value={t("permissions.cloud.confirmations", { product: props.product })} />
      <LockedRow testID="permissions-cloud-routines" label={t("permissions.rule.routines")} value={t("permissions.cloud.routines")} />
      <LockedRow testID="permissions-cloud-memory" label={t("permissions.rule.memory")} value={t("permissions.cloud.memory")} />
      <If when={failure()}>
        {(message) => (
          <Row>
            <Text role="alert" testID="permissions-cloud-error" class="flex-1 text-xs text-destructive">{message()}</Text>
          </Row>
        )}
      </If>
    </Section>
  );
}

/** A rule the cloud origin cannot change (ADR-065 O2): it says so, with the lock, and has no control. */
function LockedRow(props: { testID: string; label: string; value: string }) {
  return (
    <Row testID={props.testID} label={props.label} description={props.value}>
      <LockedBadge />
    </Row>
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
 * tool with Allow / Ask me each time / Don't allow. Picking the default clears the override. Requests from the web stay
 * read-only whatever is chosen (the Host's offer flag, not this page).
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
      </View>
    </If>
  );
}
