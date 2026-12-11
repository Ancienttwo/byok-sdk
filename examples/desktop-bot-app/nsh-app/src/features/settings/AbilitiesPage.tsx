import { cleanup, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import type { EffectsBackend, EffectsView } from "../../../../src/host/effects/types.ts";
import type { PermissionRulesView } from "../../../../src/bridge/domains/permissions.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { effectsView, holdComputerAccessPoll, hostReady, permissionsView, reloadPermissionsView } from "../../store.ts";
import { Button, Icon, Spinner } from "../../ui/index.ts";
import { BrowserDataRows } from "./BrowserDataRows.tsx";
import { KindRow, Sessions } from "./EffectsRows.tsx";
import { PageIntro, Section } from "./SettingsLayout.tsx";
import { ProductTools, RulesError, ToolGroups } from "./ToolRules.tsx";

/**
 * Settings › What Bots can do (settings review 2026-12-10: Browser and computer and Permissions as one page). The rules
 * hold for every Bot, whether a request comes from this app or a paired website. Going online and using the computer
 * each have their switch (ADR-058 D7), then one allow / ask / deny per kind of action (#2856); each product toolset
 * follows with its locked tools; the rules nobody changes end the page as plain sentences (ADR-065 D4).
 */
export function AbilitiesPage() {
  cleanup(holdComputerAccessPoll());
  const effectsFailure = () => {
    const error = effectsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const rulesFailure = () => {
    const error = permissionsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const loading = () =>
    hostReady() && ((effectsView() === undefined && effectsFailure() === null) || (permissionsView() === undefined && rulesFailure() === null));
  return (
    <View testID="abilities-page" class="gap-8">
      <PageIntro text={hostReady() ? t("abilities.intro") : t("settings.wait")} />
      <If when={effectsFailure()}>
        {(message) => (
          <View testID="settings-effects-error" role="alert" class="flex-row flex-wrap items-center gap-2">
            <Text class="text-xs flex-1 min-w-48 text-destructive">{t("effects.settings.loadError", { error: message() })}</Text>
            <Button testID="settings-effects-reload" variant="outline" size="sm" onPress={() => effectsView.refetch()}>
              {t("effects.settings.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={rulesFailure()}>
        {(message) => (
          <View role="alert" testID="permissions-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("permissions.unavailable", { error: message() })}</Text>
            <Button testID="permissions-retry" variant="outline" size="sm" loading={permissionsView.loading()} onPress={reloadPermissionsView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={loading()}>
        <Spinner label={t("abilities.loading")} />
      </If>
      <If when={effectsView()}>
        {(effects) => (
          <>
            <KindSection kind="browser" effects={effects()} rules={permissionsView()} />
            <KindSection kind="desktop" effects={effects()} rules={permissionsView()} />
            <Sessions view={effects()} />
          </>
        )}
      </If>
      <If when={permissionsView()}>{(rules) => <ProductTools view={rules()} />}</If>
      <RulesError />
      <Section testID="abilities-always" title={t("abilities.always.title")} kind="bare">
        <View class="gap-2">
          <Each of={["tools", "outside", "own"] as const} key={(line) => line}>
            {(line) => (
              <View class="flex-row items-start gap-2">
                <Icon name="check" class="mt-0.5 size-3.5 text-muted-foreground" />
                <Text class="flex-1 text-sm text-foreground">{t(`abilities.always.${line()}`)}</Text>
              </View>
            )}
          </Each>
        </View>
      </Section>
    </View>
  );
}

/** Going online or using the computer: its switch, then (while on) one choice per kind of action. */
function KindSection(props: { kind: EffectsBackend; effects: EffectsView; rules: PermissionRulesView | undefined }) {
  const rows = () => (props.rules?.tools ?? []).filter((row) => row.family === props.kind);
  return (
    <Section testID={`abilities-${props.kind}`} title={t(`abilities.${props.kind}.title`)} kind="bare">
      <View class="gap-2">
        <KindRow kind={props.kind} view={props.effects} />
        <If when={props.kind === "browser" && props.effects.settings.browser}>
          <BrowserDataRows />
        </If>
        <If when={props.effects.settings[props.kind] && rows().length > 0 ? props.rules : undefined}>
          {(rules) => <ToolGroups view={rules()} testID={`permissions-tools-${props.kind}`} rows={rows()} />}
        </If>
      </View>
    </Section>
  );
}
