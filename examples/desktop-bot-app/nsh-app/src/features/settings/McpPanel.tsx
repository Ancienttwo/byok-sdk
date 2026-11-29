import { cleanup, computed, resource, signal, Text, View } from "nsh";
import type {
  DesktopMcpToolsetRefusalCode, ToolsetMutationResult, ToolsetView,
} from "../../../../src/bridge/domains/settings.ts";
import { t } from "../../i18n.ts";
import { bridgeErrorText, toolsetRefusalText } from "../../statusCopy.ts";
import { hostReady, isQuitting, pickExecutable, readToolsets, reloadToolsets, removeToolset, revealMcpSettings, saveToolset } from "../../store.ts";
import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select,
  Separator, Spinner, Switch, Textarea, type BadgeVariant,
} from "../../ui/index.ts";

const LIFECYCLE_BADGE = {
  installed: "neutral",
  unauthorized: "warning",
  starting: "primary",
  ready: "success",
  degraded: "warning",
  crashed: "danger",
  incompatible: "danger",
  unobserved: "neutral",
} as const satisfies Record<ToolsetView["lifecycle"], BadgeVariant>;

interface ServerDraft {
  readonly key: number;
  readonly name: string;
  readonly command: string;
  readonly args: string;
  readonly approveTools: string;
}

interface ToolsetDraft {
  readonly editing: boolean;
  readonly expectedRevision: string;
  readonly id: string;
  readonly exposure: ToolsetView["exposure"];
  readonly botAdmitted: boolean;
  readonly servers: readonly ServerDraft[];
}

const lines = (value: string): string[] => value === "" ? [] : value.split(/\r?\n/);

function ServerEditor(props: {
  server: ServerDraft;
  disabled: boolean;
  picking: boolean;
  removable: boolean;
  onChange: (patch: Partial<ServerDraft>) => void;
  onPick: () => void;
  onRemove: () => void;
}) {
  return (
    <View class="gap-3">
      <Field label={t("mcp.serverName")}>
        <Input testID={`mcp-server-name-${props.server.key}`} value={props.server.name} disabled={props.disabled} accessibilityLabel={t("mcp.serverName")}
          onChange={({ value }) => props.onChange({ name: value })} />
      </Field>
      <Field label={t("mcp.executable")}>
        <Input testID={`mcp-server-command-${props.server.key}`} value={props.server.command} readonly accessibilityLabel={t("mcp.executable")} />
        <View class="flex-row items-center gap-2">
          <Button testID={`mcp-pick-executable-${props.server.key}`} size="sm" variant="outline" loading={props.picking} disabled={props.disabled} onPress={props.onPick}>
            {t("mcp.pickExecutable")}
          </Button>
          <If when={props.removable}>
            <Button size="sm" variant="ghost" disabled={props.disabled} onPress={props.onRemove}>
              {t("mcp.removeServer")}
            </Button>
          </If>
        </View>
      </Field>
      <Field label={t("mcp.args")} description={t("mcp.oneArgumentPerLine")}>
        <Textarea value={props.server.args} disabled={props.disabled} accessibilityLabel={t("mcp.args")}
          onChange={({ value }) => props.onChange({ args: value })} />
      </Field>
      <Field label={t("mcp.approveTools")} description={t("mcp.oneToolPerLine")}>
        <Textarea value={props.server.approveTools} disabled={props.disabled} accessibilityLabel={t("mcp.approveTools")}
          onChange={({ value }) => props.onChange({ approveTools: value })} />
      </Field>
    </View>
  );
}

function ToolsetRow(props: { toolset: ToolsetView; disabled: boolean; onEdit: () => void; onRemove: () => void }) {
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground">{props.toolset.id}</Text>
        <Badge variant={LIFECYCLE_BADGE[props.toolset.lifecycle]} label={t(`mcp.lifecycle.${props.toolset.lifecycle}`)} />
      </View>
      <View class="flex-row items-center gap-2">
        <Badge label={t(`mcp.exposure.${props.toolset.exposure}`)} />
        <Badge label={t(props.toolset.botAdmitted ? "mcp.admitted" : "mcp.notAdmitted")} />
      </View>
      <If when={props.toolset.usedByBots.length > 0}>
        <Text class="text-xs text-muted-foreground">{t("mcp.usedByBots", { bots: props.toolset.usedByBots.map(({ name }) => name).join(", ") })}</Text>
      </If>
      <Each of={props.toolset.servers} key={(server) => server.name}>
        {(server) => (
          <View class="gap-1 pl-3 border-l border-border">
            <Text class="text-sm font-medium text-foreground">{server().name}</Text>
            <Text class="text-xs text-muted-foreground">{server().command}</Text>
            <If when={server().args.length > 0}>
              <Text class="text-xs text-muted-foreground">{t("mcp.argsValue", { value: JSON.stringify(server().args) })}</Text>
            </If>
            <If when={server().approveTools.length > 0}>
              <Text class="text-xs text-muted-foreground">{t("mcp.approveToolsValue", { value: server().approveTools.join(", ") })}</Text>
            </If>
          </View>
        )}
      </Each>
      <View class="flex-row items-center gap-2">
        <Button size="sm" variant="outline" disabled={props.disabled}
          accessibilityLabel={t("mcp.editNamed", { id: props.toolset.id })} onPress={props.onEdit}>
          {t("mcp.edit")}
        </Button>
        <Button size="sm" variant="ghost" disabled={props.disabled}
          accessibilityLabel={t("mcp.removeNamed", { id: props.toolset.id })} onPress={props.onRemove}>
          {t("mcp.remove")}
        </Button>
      </View>
    </View>
  );
}

function McpRegistry() {
  const reloads = signal(0);
  const registry = resource(reloads, (count) => count === 0 ? readToolsets() : reloadToolsets());
  const draft = signal<ToolsetDraft | null>(null);
  const pending = signal<"save" | "remove" | number | null>(null);
  const failure = signal<DesktopMcpToolsetRefusalCode | (() => string) | null>(null);
  const disabled = computed(() => registry.loading() || pending() !== null || isQuitting());
  const listDisabled = computed(() => disabled() || draft() !== null);
  const reloadDisabled = computed(() => disabled() || (draft() !== null
    && failure() !== "mcp_toolset_revision_conflict" && failure() !== "mcp_toolset_definition_revision_conflict"));
  let nextServerKey = 0;
  let mounted = true;
  cleanup(() => { mounted = false; });

  const errorCopy = () => {
    const error = registry.error();
    const current = failure();
    if (typeof current === "function") return current();
    if (current !== null) return toolsetRefusalText(current);
    return error === undefined ? null : bridgeErrorText(error);
  };
  const startEdit = (toolset?: ToolsetView) => {
    const snapshot = registry();
    if (!snapshot || listDisabled()) return;
    failure.set(null);
    draft.set({
      editing: toolset !== undefined,
      expectedRevision: snapshot.revision,
      id: toolset?.id ?? "",
      exposure: toolset?.exposure ?? "direct",
      botAdmitted: toolset?.botAdmitted ?? false,
      servers: toolset?.servers.map((server) => ({
        key: nextServerKey++, name: server.name, command: server.command,
        args: server.args.join("\n"), approveTools: server.approveTools.join("\n"),
      })) ?? [{ key: nextServerKey++, name: "", command: "", args: "", approveTools: "" }],
    });
  };
  const updateDraft = (patch: Partial<ToolsetDraft>) => {
    draft.update((current) => current && { ...current, ...patch });
  };
  const updateServer = (key: number, patch: Partial<ServerDraft>) => {
    const current = draft();
    if (current) updateDraft({ servers: current.servers.map((server) => server.key === key ? { ...server, ...patch } : server) });
  };
  const run = async (action: NonNullable<ReturnType<typeof pending>>, operation: () => Promise<void>) => {
    if (disabled()) return;
    failure.set(null);
    pending.set(action);
    try {
      await operation();
    } catch (error) {
      if (mounted) failure.set(() => bridgeErrorText(error));
    } finally {
      if (mounted) pending.set(null);
    }
  };
  const apply = (result: ToolsetMutationResult) => {
    if (!mounted) return;
    if (result.ok) {
      registry.mutate(result.registry);
      draft.set(null);
    } else if ("bots" in result) {
      const key = result.code === "mcp_toolset_in_use" ? "mcp.inUseByBots" : "mcp.collisionForBots";
      failure.set(() => t(key, { bots: result.bots.map(({ name }) => name).join(", ") }));
    } else {
      failure.set(result.code);
    }
  };
  const save = async () => {
    const current = draft();
    if (!current) return;
    await run("save", async () => {
      const saved = registry()?.toolsets.find(({ id }) => id === current.id);
      if (!current.editing && saved) {
        failure.set(() => t("mcp.idExists"));
        return;
      }
      if (new Set(current.servers.map(({ name }) => name)).size !== current.servers.length) {
        failure.set(() => t("mcp.duplicateServer"));
        return;
      }
      const mcpServers = Object.fromEntries(current.servers.map((server) => [server.name, {
        command: server.command, args: lines(server.args), approveTools: lines(server.approveTools),
      }]));
      apply(await saveToolset({
        id: current.id,
        expectedRevision: current.expectedRevision,
        config: { exposure: current.exposure, mcpServers },
        ...(current.botAdmitted === (saved?.botAdmitted ?? false) ? {} : { botAdmitted: current.botAdmitted }),
      }));
    });
  };
  const remove = (id: string) => {
    const snapshot = registry();
    if (!snapshot || listDisabled()) return;
    void run("remove", async () => apply(await removeToolset({ id, expectedRevision: snapshot.revision })));
  };

  return (
    <View class="gap-4">
      <View class="flex-row items-center gap-2">
        <Button size="sm" variant="outline" testID="mcp-reload" disabled={reloadDisabled()} onPress={() => {
          if (reloadDisabled()) return;
          draft.set(null);
          failure.set(null);
          reloads.update((n) => n + 1);
        }}>{t("mcp.reload")}</Button>
        <Button size="sm" testID="mcp-add" disabled={listDisabled() || !registry()} onPress={() => startEdit()}>
          {t("mcp.add")}
        </Button>
      </View>
      <If when={registry()}>
        {(snapshot) => (
          <View class="gap-3">
            <Text class="text-xs text-muted-foreground">{t("mcp.revision", { revision: snapshot().revision })}</Text>
            <If when={snapshot().toolsets.length === 0 && !draft()}>
              <Text class="text-sm text-muted-foreground">{t("mcp.empty")}</Text>
            </If>
          </View>
        )}
      </If>
      <If when={registry.loading()}><Spinner label={t("mcp.loading")} /></If>
      <If when={errorCopy()}>
        {(message) => <View testID="mcp-error" role="alert"><Text class="text-sm text-destructive">{message()}</Text></View>}
      </If>
      <If when={draft()}>
        {(current) => (
          <View class="gap-4">
            <Separator />
            <Text role="header" class="text-sm font-semibold text-foreground">{t(current().editing ? "mcp.edit" : "mcp.add")}</Text>
            <Field label={t("mcp.id")}>
              <Input testID="mcp-id" value={current().id} readonly={current().editing} disabled={disabled()}
                accessibilityLabel={t("mcp.id")} onChange={({ value }) => updateDraft({ id: value })} />
            </Field>
            <Field label={t("mcp.exposure")}>
              <Select items={[
                { value: "direct", title: t("mcp.exposure.direct") },
                { value: "search", title: t("mcp.exposure.search") },
              ]} value={current().exposure} disabled={disabled()} accessibilityLabel={t("mcp.exposure")}
                onChange={(value) => { if (value === "direct" || value === "search") updateDraft({ exposure: value }); }} />
            </Field>
            <Switch testID="mcp-bot-admitted" label={t("mcp.admitBots")} checked={current().botAdmitted} disabled={disabled()}
              accessibilityHint={t("mcp.admissionNote")} onChange={(botAdmitted) => updateDraft({ botAdmitted })} />
            <Each of={current().servers} key={(server) => server.key}>
              {(server) => (
                <View class="gap-3">
                  <Separator />
                  <ServerEditor server={server()} disabled={disabled()} picking={pending() === server().key}
                    removable={current().servers.length > 1} onChange={(patch) => updateServer(server().key, patch)}
                    onPick={() => {
                      const { key } = server();
                      void run(key, async () => {
                        const selected = await pickExecutable();
                        if (mounted && selected) updateServer(key, { command: selected.path });
                      });
                    }}
                    onRemove={() => updateDraft({ servers: current().servers.filter(({ key }) => key !== server().key) })} />
                </View>
              )}
            </Each>
            <View class="flex-row items-center gap-2">
              <Button size="sm" variant="outline" disabled={disabled()} onPress={() => updateDraft({
                servers: [...current().servers, { key: nextServerKey++, name: "", command: "", args: "", approveTools: "" }],
              })}>{t("mcp.addServer")}</Button>
            </View>
            <View class="flex-row items-center gap-2">
              <Button size="sm" testID="mcp-save" loading={pending() === "save"} disabled={disabled()}
                onPress={() => void save()}>{t("common.save")}</Button>
              <Button size="sm" variant="ghost" disabled={disabled()} onPress={() => { draft.set(null); failure.set(null); }}>
                {t("common.cancel")}
              </Button>
            </View>
          </View>
        )}
      </If>
      <Each of={registry()?.toolsets ?? []} key={(toolset) => toolset.id}>
        {(toolset) => (
          <View class="gap-3">
            <Separator />
            <ToolsetRow toolset={toolset()} disabled={listDisabled()} onEdit={() => startEdit(toolset())} onRemove={() => remove(toolset().id)} />
          </View>
        )}
      </Each>
    </View>
  );
}

export function McpPanel() {
  return (
    <View ref={revealMcpSettings}>
      <Card testID="settings-mcp-card">
        <CardHeader>
          <CardTitle>{t("mcp.title")}</CardTitle>
          <CardDescription>{t("mcp.nativeSettingsNote")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Text class="text-xs text-muted-foreground">{t("mcp.admissionNote")}</Text>
          <If when={hostReady()} else={<Text class="text-xs text-muted-foreground">{t("settings.wait")}</Text>}>
            <McpRegistry />
          </If>
        </CardContent>
      </Card>
    </View>
  );
}
