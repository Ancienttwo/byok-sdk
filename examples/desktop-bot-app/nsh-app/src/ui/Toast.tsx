import { t } from "../i18n.ts";
import { Overlay, Text, View } from "nsh";
import { Toast as BaseToast, ToastStack as BaseToastStack, type ToastTransitionStatus } from "nsh/base";
import { IconButton } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import { MOTION_CLASSES } from "./motion.ts";
import { accentClass, captionTextClass, cx, popoverSurfaceClass } from "./tokens.ts";

export interface ToastNotice {
  id: string;
  tone: "info" | "success" | "warning" | "danger";
  title: string | (() => string);
  description?: string | (() => string);
  status?: ToastTransitionStatus;
}

export interface UiToastProps {
  notice: ToastNotice;
  onDismiss: (id: string) => void;
}

const TONE_ICON = {
  info: "info",
  success: "check",
  warning: "alert",
  danger: "alert",
} as const;

// `info` takes the platform accent (`accentClass`).
const TONE_COLOR = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
} as const;

const resolveText = (copy: ToastNotice["description"]) => typeof copy === "function" ? copy() : copy;

/** Individual status toast notification pairing color with status icon and text. */
export function Toast(props: UiToastProps) {
  const title = () => resolveText(props.notice.title)!;
  const description = () => resolveText(props.notice.description);
  return (
    <BaseToast
      accessibilityLabel={title()}
      transitionStatus={props.notice.status ?? "present"}
      class={cx(
        popoverSurfaceClass(),
        "w-80 px-4 py-3 flex-row items-start justify-between gap-3",
        MOTION_CLASSES.popupTransition,
      )}
      startingClass={MOTION_CLASSES.popupStarting}
      endingClass={MOTION_CLASSES.popupEnding}
      swipingClass="transition-none"
      onDismissRequest={() => props.onDismiss(props.notice.id)}
    >
      <View class="flex-row items-start gap-2.5 flex-1">
        <Icon
          name={TONE_ICON[props.notice.tone]}
          size="md"
          class={props.notice.tone === "info" ? accentClass("text") : TONE_COLOR[props.notice.tone]}
        />
        <View class="gap-0.5 flex-1">
          <Text class="text-sm font-medium text-popover-foreground">{title()}</Text>
          <If when={Boolean(description())}>
            <Text class={cx(captionTextClass(), "text-muted-foreground")}>{description()}</Text>
          </If>
        </View>
      </View>
      <IconButton
        icon="close"
        size="sm"
        accessibilityLabel={t("toast.dismiss", { title: title() })}
        onPress={() => props.onDismiss(props.notice.id)}
      />
    </BaseToast>
  );
}

/** Corner-anchored toast region displaying active notices. */
export function ToastRegion(props: {
  notices: ToastNotice[];
  onDismiss: (id: string) => void;
  onClearAll: () => void;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  return (
    <If when={props.notices.length > 0}>
      <Overlay
        testID="toast-overlay"
        class="left-0 right-0 bottom-0 p-4 items-end"
        style={{ pointerEvents: "box-none" }}
      >
        <BaseToastStack
          testID="toast-stack"
          placement="bottomRight"
          closeOnEscape={false}
          class="w-80 gap-2"
          style={{ pointerEvents: "auto" }}
          onCancel={props.onClearAll}
          onExpandedChange={(e) => props.onExpandedChange?.(e.expanded)}
        >
          <Each of={props.notices} key={(item) => item.id}>
            {(item) => <Toast notice={item()} onDismiss={props.onDismiss} />}
          </Each>
        </BaseToastStack>
      </Overlay>
    </If>
  );
}
