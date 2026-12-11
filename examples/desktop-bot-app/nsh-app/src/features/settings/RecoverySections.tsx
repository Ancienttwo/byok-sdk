import { resource, Text, View } from "nsh";
import { toBridgeCallError } from "../../bridge.ts";
import { formatDate, t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { readShellView, stateHintCount } from "../../store.ts";
import { Row, Section } from "./SettingsLayout.tsx";
import { Spinner } from "../../ui/index.ts";

/**
 * What the app keeps so it can recover (settings review 2026-12-10: the Recovery page split up), read while it runs, on
 * entry and again on each Host state hint so a copy an update saved shows without a reload. Going back and starting over
 * act only while the app cannot start, on the whole-window startup screen (#2701), so these sections say what that
 * screen will offer and act on nothing.
 */
function shellRead() {
  const view = resource(() => stateHintCount() + 1, async () => await readShellView());
  const failure = () => {
    const error = view.error();
    return error === undefined ? null : toBridgeCallError(error).code;
  };
  return { view, failure };
}

/** Settings › Updates: the copy kept before the last update, which the startup screen can bring back. */
export function UpdateSnapshot() {
  const { view, failure } = shellRead();
  const text = () => {
    const current = view();
    if (current === undefined) return null;
    const kept = current?.restore ?? null;
    if (kept !== null) return t("recovery.snapshotKept", { date: formatDate(kept.at), version: kept.version });
    return current?.restoreError != null ? t("recovery.snapshotError") : t("recovery.noSnapshot");
  };
  return (
    <Section testID="update-snapshot" title={t("recovery.snapshotTitle")}>
      <Row testID="update-snapshot-row" label={t("recovery.restore")} description={t("recovery.restoreHelp")}>
        <If when={failure() === null && text() === null}>
          <Spinner label={t("recovery.snapshotLoading")} />
        </If>
      </Row>
      <If when={failure()} else={<If when={text()}>{(line) => <Text testID="update-snapshot-text" class="py-3 text-xs text-muted-foreground">{line()}</Text>}</If>}>
        {(code) => (
          <View testID="update-snapshot-error" role="alert" class="py-3">
            <Text class="text-xs text-destructive">{t("recovery.shellError", { error: errorText(code()) })}</Text>
          </View>
        )}
      </If>
    </Section>
  );
}

/**
 * Settings › Advanced › Device and diagnostics: what Start over does, and the folders earlier restores and start-overs
 * moved aside, by when, with their paths selectable (`ShellView.aside`, #2704): only this advanced page shows paths.
 */
export function StartOverSection() {
  const { view, failure } = shellRead();
  const aside = () => view()?.aside ?? [];
  return (
    <Section testID="settings-recovery" title={t("recovery.freshTitle")}>
      <Row label={t("recovery.freshWhen")} description={t("recovery.freshHelp")} />
      <If when={failure()}>
        {(code) => (
          <View testID="settings-recovery-error" role="alert" class="py-3">
            <Text class="text-xs text-destructive">{t("recovery.shellError", { error: errorText(code()) })}</Text>
          </View>
        )}
      </If>
      <If when={view() !== undefined} else={<If when={failure() === null}><Spinner label={t("recovery.snapshotLoading")} /></If>}>
        <If when={aside().length > 0} else={<Row testID="settings-recovery-aside-none" label={t("recovery.asideNone")} />}>
          <Each of={aside()} key={(set) => set.at}>
            {(set) => (
              <Row testID={`settings-recovery-aside-${set().at.replaceAll(":", "-")}`} label={t("recovery.asideMoved", { date: formatDate(set().at) })} start>
                <View selectable class="flex-1 min-w-40 gap-0.5">
                  <Each of={set().paths} key={(folder) => folder}>
                    {(folder) => <Text class="text-xs text-muted-foreground">{folder()}</Text>}
                  </Each>
                </View>
              </Row>
            )}
          </Each>
        </If>
      </If>
    </Section>
  );
}
