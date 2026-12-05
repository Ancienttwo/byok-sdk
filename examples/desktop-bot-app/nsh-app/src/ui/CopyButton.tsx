import { cleanup, Clipboard, signal, Text, View } from "nsh";
import { t } from "../i18n.ts";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import { captionTextClass, cx } from "./tokens.ts";

/** How long the button says Copied before it reads Copy again. */
const COPIED_MS = 2000;

export interface CopyButtonProps {
  /** The text the press puts on the clipboard: non-secret text the page also shows, selectable, next to the button. */
  text: string;
  /** What the button copies, for screen readers ("Copy sign-in command"). */
  accessibilityLabel: string;
  testID?: string;
}

/**
 * The app's one clipboard write (ADR-055 D3): `Clipboard.writeText(text)` on the user's press, never a read. NSH never
 * reads the clipboard back, so the button says Copied only when the system took the text (`written`); a refusal
 * (`failed`, or the capability missing) asks the user to select the text and copy it, and `requested` (the platform
 * does not say: Linux) leaves the button as it was. The page keeps the text itself selectable next to the button.
 */
export function CopyButton(props: CopyButtonProps) {
  const status = signal<"idle" | "copied" | "failed">("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  cleanup(stopTimer);

  const copy = async () => {
    stopTimer();
    status.set("idle");
    let result: string;
    try {
      result = await Clipboard.writeText(props.text);
    } catch {
      result = "failed";
    }
    if (result === "written") {
      status.set("copied");
      timer = setTimeout(() => {
        timer = undefined;
        status.set("idle");
      }, COPIED_MS);
    } else if (result === "failed") {
      status.set("failed");
    }
  };

  return (
    <View class="items-start gap-1">
      <View accessibilityLiveRegion="polite">
        <Button
          testID={props.testID}
          variant="outline"
          size="sm"
          accessibilityLabel={status() === "copied" ? t("ui.copy.copied") : props.accessibilityLabel}
          onPress={() => void copy()}
        >
          <If when={status() === "copied"} else={<Text class={cx(captionTextClass(), "font-medium text-foreground")}>{t("ui.copy.copy")}</Text>}>
            <View class="flex-row items-center gap-1">
              <Icon name="check" size="sm" class="text-success" />
              <Text class={cx(captionTextClass(), "font-medium text-foreground")}>{t("ui.copy.copied")}</Text>
            </View>
          </If>
        </Button>
      </View>
      <If when={status() === "failed"}>
        <View testID={props.testID === undefined ? undefined : `${props.testID}-error`} role="alert">
          <Text class={cx(captionTextClass(), "text-destructive")}>{t("ui.copy.failed")}</Text>
        </View>
      </If>
    </View>
  );
}
