import { Text, View } from "nsh";
import { asksWithDock } from "../../desktop.ts";
import { formattingLocale, t } from "../../i18n.ts";
import { DEFAULT_QUIET, notifyPrefs, saveNotifyPrefs } from "../../notifyPrefs.ts";
import { Select, Switch } from "../../ui/index.ts";
import { Row } from "./SettingsLayout.tsx";

/** Each hour of the day as a clock time ("22:00", "10 PM") in the app's locale. */
const hours = () => Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  title: new Date(2000, 0, 1, hour).toLocaleTimeString(formattingLocale(), { hour: "numeric", minute: "2-digit" }),
}));

/**
 * Settings › General › Notifications (DESIGN.md §32, §35): one switch for system notifications when something needs the
 * owner, its sound, one that keeps the Dock icon (taskbar button) asking until the owner comes back, and quiet hours
 * that hold them all. A notification names the Bot, the thread and what kind of thing it needs,
 * never what the Bot wrote (ADR-0069).
 */
export function NotificationSetting() {
  const prefs = () => notifyPrefs();
  const quiet = () => prefs().quiet;
  return (
    <View>
      <Row label={t("notify.label")} description={t("notify.description")}>
        <Switch
          testID="settings-notify"
          accessibilityLabel={t("notify.label")}
          checked={prefs().enabled}
          onChange={(enabled) => saveNotifyPrefs({ ...prefs(), enabled })}
        />
      </Row>
      <Row label={t("notify.sound")} description={t("notify.soundDescription")}>
        <Switch
          testID="settings-notify-sound"
          accessibilityLabel={t("notify.sound")}
          checked={prefs().sound}
          disabled={!prefs().enabled}
          onChange={(sound) => saveNotifyPrefs({ ...prefs(), sound })}
        />
      </Row>
      <Row label={t("notify.insist")} description={t(asksWithDock() ? "notify.insistDescriptionMac" : "notify.insistDescription")}>
        <Switch
          testID="settings-notify-insist"
          accessibilityLabel={t("notify.insist")}
          checked={prefs().insist}
          disabled={!prefs().enabled}
          onChange={(insist) => saveNotifyPrefs({ ...prefs(), insist })}
        />
      </Row>
      <Row label={t("notify.quiet")} description={t("notify.quietDescription")}>
        <Switch
          testID="settings-notify-quiet"
          accessibilityLabel={t("notify.quiet")}
          checked={quiet() !== null}
          disabled={!prefs().enabled}
          onChange={(on) => saveNotifyPrefs({ ...prefs(), quiet: on ? { ...DEFAULT_QUIET } : null })}
        />
      </Row>
      <If when={prefs().enabled ? quiet() : null}>
        {(span) => (
          <Row label={t("notify.quietSpan")}>
            <View class="flex-row items-center gap-2">
              <Select
                testID="settings-notify-from"
                accessibilityLabel={t("notify.quietFrom")}
                items={hours()}
                value={String(span().from)}
                onValueChange={(value) => saveNotifyPrefs({ ...prefs(), quiet: { ...span(), from: Number(value) } })}
              />
              <Text class="text-sm text-muted-foreground">{t("notify.quietTo")}</Text>
              <Select
                testID="settings-notify-to"
                accessibilityLabel={t("notify.quietToLabel")}
                items={hours()}
                value={String(span().to)}
                onValueChange={(value) => saveNotifyPrefs({ ...prefs(), quiet: { ...span(), to: Number(value) } })}
              />
            </View>
          </Row>
        )}
      </If>
    </View>
  );
}
