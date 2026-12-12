import { signal, Text, View } from "nsh";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { t } from "../../i18n.ts";
import { clearWechatAuth, reloadWechatView, wechatAuth, wechatView } from "../../store.ts";
import { Badge, Button, DropdownMenu, DropdownMenuItem, Icon, QrCode, Spinner } from "../../ui/index.ts";
import { ErrorText } from "./SettingsLayout.tsx";

const busy = signal(false);
const failure = signal<string | null>(null);

async function run(work: () => Promise<unknown>): Promise<void> {
  if (busy()) return;
  busy.set(true);
  failure.set(null);
  try {
    await work();
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  } finally {
    busy.set(false);
    reloadWechatView();
  }
}

const connect = () => {
  clearWechatAuth();
  void run(() => bridge.call("wechat.connect", undefined));
};
const cancel = () => void run(() => bridge.call("wechat.cancel", undefined));
const disconnect = () => void run(() => bridge.call("wechat.disconnect", undefined));

const state = () => wechatView()?.state ?? "none";

/** The WeChat row's badges: Trial always, and "send it a message" until the owner's first message arrives (ADR-0069 D7). */
export function WechatBadges() {
  return (
    <View class="flex-row items-center gap-2">
      <Badge testID="wechat-trial" variant="secondary">{t("wechat.trial")}</Badge>
      <If when={state() === "waiting_hello"}>
        <Badge testID="wechat-waiting-hello" variant="warning">{t("wechat.sayHello")}</Badge>
      </If>
    </View>
  );
}

/** The WeChat row's action: Connect (Reconnect when the sign-in expired), or ⋯ › Disconnect once signed in. */
export function WechatAction() {
  return (
    <View>
      <If when={state() === "none" || state() === "expired"}>
        <Button testID="wechat-connect" variant="outline" size="sm" loading={busy()} onPress={connect}>
          {t(state() === "expired" ? "wechat.reconnect" : "notify.phoneConnect")}
        </Button>
      </If>
      <If when={state() === "waiting_hello" || state() === "connected"}>
        <DropdownMenu
          testID="wechat-more-menu"
          align="end"
          trigger={
            <Button variant="ghost" testID="wechat-more" size="icon-sm" loading={busy()} accessibilityLabel={t("watch.more")}>
              <Icon name="ellipsis" />
            </Button>
          }
        >
          <DropdownMenuItem testID="wechat-disconnect" onSelect={disconnect}>
            {t("drive.disconnect")}
          </DropdownMenuItem>
        </DropdownMenu>
      </If>
    </View>
  );
}

/**
 * The WeChat sign-in under its row: the QR code to scan with WeChat and Cancel, then "confirm on your phone" once it is
 * scanned; a failed sign-in or call says why in one line.
 */
export function WechatSignIn() {
  const auth = () => wechatView()?.auth;
  const failed = () => {
    const last = wechatAuth();
    if (failure() !== null) return failure();
    return state() !== "signing_in" && last?.state === "failed" ? t(`wechat.failed.${last.code}`) : null;
  };
  return (
    <View>
      <If when={state() === "signing_in"}>
        <View testID="wechat-signin" class="ml-14 flex-row flex-wrap items-center gap-4 rounded-lg bg-muted p-4">
          <If
            when={auth()?.state === "challenge" ? (auth() as { qrUrl: string }).qrUrl : null}
            else={<Spinner />}
          >
            {(url) => <QrCode testID="wechat-signin-qr" text={url()} moduleSize={3} accessibilityLabel={t("wechat.scan")} />}
          </If>
          <View class="flex-1 min-w-48 gap-2">
            <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">
              {t(auth()?.state === "scanned" ? "wechat.scanned" : "wechat.scan")}
            </Text>
            <View class="flex-row">
              <Button testID="wechat-signin-cancel" variant="ghost" size="sm" onPress={cancel}>
                {t("common.cancel")}
              </Button>
            </View>
          </View>
        </View>
      </If>
      <If when={failed()}>
        {(message) => <ErrorText testID="wechat-error" class="pl-14 pt-1" message={message()} />}
      </If>
    </View>
  );
}
