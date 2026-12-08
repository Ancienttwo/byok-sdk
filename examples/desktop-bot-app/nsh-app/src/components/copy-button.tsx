import { cleanup, Clipboard, signal, Text, View } from "nsh";
import { t } from "../i18n.ts";
import { Button, Icon } from "../ui/index.ts";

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
 * The app's one clipboard write (ADR-055 D3), for the Copy button and a chat bubble's Copy items: `writeText` on the
 * user's press or menu choice, never a read. `written` when the system took the text, `requested` when the platform does
 * not say (Linux), `failed` when it refused or the capability is missing.
 */
export async function copyText(text: string): Promise<"written" | "requested" | "failed"> {
  try {
    const result = await Clipboard.writeText(text);
    return result === "written" || result === "requested" ? result : "failed";
  } catch {
    return "failed";
  }
}

/**
 * The Copy button: `copyText` on the user's press. NSH never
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
    const result = await copyText(props.text);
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
          <If when={status() === "copied"} else={<Icon name="copy" />}>
            <Icon name="check" class="text-success" />
          </If>
          {status() === "copied" ? t("ui.copy.copied") : t("ui.copy.copy")}
        </Button>
      </View>
      <If when={status() === "failed"}>
        <View testID={props.testID === undefined ? undefined : `${props.testID}-error`} role="alert">
          <Text class="text-xs text-destructive">{t("ui.copy.failed")}</Text>
        </View>
      </If>
    </View>
  );
}
