import { cleanup, effect, Text, untracked, View, type JSX, type ViewRef } from "nsh";
import { AlertDialog, Dialog as BaseDialog, type AlertDialogOptions } from "nsh/base";
import { IconButton } from "./Button.tsx";
import { dialogAnimation } from "./motion.ts";
import { trackOverlay } from "./overlays.ts";
import { captionTextClass, cx, popoverSurfaceClass } from "./tokens.ts";

export interface UiDialogProps {
  open: boolean;
  title: string;
  description?: string;
  role?: "dialog" | "alertdialog";
  testID?: string;
  onOpenChange: (open: boolean) => void;
  /** Returns the dialog control to focus once the modal opens (falls back to the close button). */
  initialFocusRef?: () => ViewRef | undefined;
  /** Restores focus to the opener when the dialog closes. */
  onReturnFocus?: () => void;
  footer?: JSX.Element;
  children?: JSX.Element;
}

/** Modal dialog / alert dialog supporting Escape dismissal and screen-reader focus management. */
export function Dialog(props: UiDialogProps) {
  let closeButton: ViewRef | undefined;
  let wasOpen = false;
  trackOverlay(() => props.open);
  cleanup(() => {
    closeButton = undefined;
  });
  effect(() => {
    const open = props.open;
    if (wasOpen && !open) {
      untracked(() => props.onReturnFocus?.());
    }
    wasOpen = open;
  });

  return (
    <BaseDialog
      testID={props.testID}
      open={props.open}
      role={props.role ?? "dialog"}
      animation={dialogAnimation()}
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      backdropClass="bg-foreground/30"
      class={cx(popoverSurfaceClass(), "m-auto w-full max-w-md p-5 gap-4")}
      onOpen={() => {
        // Also blurs any previously focused background input on Windows so Escape dismisses the modal.
        (props.initialFocusRef?.() ?? closeButton)?.focus();
      }}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      onCancel={() => props.onOpenChange(false)}
    >
      <View class="gap-1">
        <View class="flex-row items-center justify-between gap-2">
          <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-popover-foreground">
            {props.title}
          </Text>
          <IconButton
            icon="close"
            size="sm"
            accessibilityLabel={`Close ${props.title}`}
            ref={(node) => {
              closeButton = node;
            }}
            onPress={() => props.onOpenChange(false)}
          />
        </View>
        <If when={Boolean(props.description)}>
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.description}</Text>
        </If>
      </View>
      <View class="gap-3">{props.children}</View>
      <If when={Boolean(props.footer)}>
        <View class="flex-row items-center justify-end gap-2 pt-2 border-t border-border">
          {props.footer}
        </View>
      </If>
    </BaseDialog>
  );
}

/** Displays a native OS alert confirmation dialog (`AlertDialog.show`). */
export function confirmAlert(options: AlertDialogOptions) {
  return AlertDialog.show(options);
}
