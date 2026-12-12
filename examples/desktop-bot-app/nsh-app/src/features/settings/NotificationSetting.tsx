import { Text, View } from "nsh";
import { asksWithDock } from "../../desktop.ts";
import { formattingLocale, t } from "../../i18n.ts";
import { DEFAULT_QUIET, notifyPrefs, PHONE_CHANNELS, saveNotifyPrefs, type PhoneChannel, type PhonePush } from "../../notifyPrefs.ts";
import { openSettings, phoneChannelConnected } from "../../store.ts";
import { Button, RadioGroup, RadioGroupItem, Select, Switch } from "../../ui/index.ts";
import { ConnectorMark } from "./ConnectorMark.tsx";
import { Row } from "./SettingsLayout.tsx";
import { WechatAction, WechatBadges, WechatSignIn } from "./WechatPush.tsx";

/** Each hour of the day as a clock time ("22:00", "10 PM") in the app's locale. */
const hours = () => Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  title: new Date(2000, 0, 1, hour).toLocaleTimeString(formattingLocale(), { hour: "numeric", minute: "2-digit" }),
}));

/**
 * Settings › General › Notifications (DESIGN.md §32, §36): one switch for system notifications when something needs the
 * owner, its sound, one that keeps the Dock icon (taskbar button) asking until the owner comes back, and quiet hours
 * that hold them all. A notification names the Bot, the thread and what kind of thing it needs,
 * never what the Bot wrote (ADR-0069). Phone push (#3062, §41, ADR-0069 D7) sends the same line to the owner's own chat in
 * 飞书, 钉钉 or WeChat: a switch, one row per service (its mark and name; `Connect` while it cannot send; WeChat signs in
 * right there with a QR code), and "also when a task is done".
 */
export function NotificationSetting() {
  const prefs = () => notifyPrefs();
  const quiet = () => prefs().quiet;
  const phone = () => prefs().phone;
  const savePhone = (next: Partial<PhonePush>) => saveNotifyPrefs({ ...prefs(), phone: { ...phone(), ...next } });
  const connected = () => PHONE_CHANNELS.filter((id) => phoneChannelConnected(id));
  /** The service that phone push uses: the one picked while connected, else the first connected one. */
  const channel = () => {
    const picked = phone().channel;
    return picked !== null && phoneChannelConnected(picked) ? picked : connected()[0] ?? null;
  };
  return (
    <View>
      <Row label={t("notify.label")}>
        <Switch
          testID="settings-notify"
          accessibilityLabel={t("notify.label")}
          checked={prefs().enabled}
          onChange={(enabled) => saveNotifyPrefs({ ...prefs(), enabled })}
        />
      </Row>
      <Row label={t("notify.sound")}>
        <Switch
          testID="settings-notify-sound"
          accessibilityLabel={t("notify.sound")}
          checked={prefs().sound}
          disabled={!prefs().enabled}
          onChange={(sound) => saveNotifyPrefs({ ...prefs(), sound })}
        />
      </Row>
      <Row label={t("notify.insist")}>
        <Switch
          testID="settings-notify-insist"
          accessibilityLabel={t("notify.insist")}
          checked={prefs().insist}
          disabled={!prefs().enabled}
          onChange={(insist) => saveNotifyPrefs({ ...prefs(), insist })}
        />
      </Row>
      <Row label={t("notify.quiet")}>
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
      <Row label={t("notify.phone")}>
        <Switch
          testID="settings-notify-phone"
          accessibilityLabel={t("notify.phone")}
          checked={phone().on && channel() !== null}
          disabled={!prefs().enabled || channel() === null}
          onChange={(on) => savePhone({ on, channel: channel() })}
        />
      </Row>
      <If when={prefs().enabled}>
        <RadioGroup
          testID="settings-notify-phone-channel"
          accessibilityLabel={t("notify.phoneChannels")}
          value={phone().on ? channel() : null}
          onValueChange={(id) => savePhone({ on: true, channel: id as PhoneChannel })}
          class="pb-2 pl-2"
        >
          <Each of={[...PHONE_CHANNELS]} key={(id) => id}>
            {(id) => (
              <View>
                <View class="flex-row items-center gap-2">
                  <View class="min-w-0 flex-1">
                    <RadioGroupItem
                      testID={`settings-notify-phone-${id()}`}
                      value={id()}
                      label={t(`connectors.${id()}Title`)}
                      disabled={!phoneChannelConnected(id())}
                      leading={<ConnectorMark connector={id()} size="sm" />}
                    />
                  </View>
                  <If
                    when={id() === "wechat"}
                    else={
                      <If when={!phoneChannelConnected(id())}>
                        <Button
                          testID={`settings-notify-phone-${id()}-connect`}
                          variant="outline"
                          size="sm"
                          onPress={() => openSettings("connectors")}
                        >
                          {t("notify.phoneConnect")}
                        </Button>
                      </If>
                    }
                  >
                    <WechatBadges />
                    <WechatAction />
                  </If>
                </View>
                <If when={id() === "wechat"}>
                  <WechatSignIn />
                </If>
              </View>
            )}
          </Each>
        </RadioGroup>
      </If>
      <Row label={t("notify.phoneDone")}>
        <Switch
          testID="settings-notify-phone-done"
          accessibilityLabel={t("notify.phoneDone")}
          checked={phone().done}
          disabled={!prefs().enabled || !phone().on || channel() === null}
          onChange={(done) => savePhone({ done })}
        />
      </Row>
    </View>
  );
}
