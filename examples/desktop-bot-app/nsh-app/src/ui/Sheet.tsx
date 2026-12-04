import { t } from "../i18n.ts";
import { cleanup, Scroll, Text, View, type JSX, type ViewRef } from "nsh";
import { Dialog as BaseDialog, Sheet as BaseSheet } from "nsh/base";
import { IconButton } from "./Button.tsx";
import { dialogAnimation } from "./motion.ts";
import { trackOverlay } from "./overlays.ts";
import { cx, radiusClass } from "./tokens.ts";

export interface UiSheetProps {
  open: boolean;
  title: string;
  side?: "right" | "bottom" | "left";
  testID?: string;
  onOpenChange: (open: boolean) => void;
  footer?: JSX.Element;
  children?: JSX.Element;
}

/** Edge-anchored auxiliary drawer / inspector panel. */
export function Sheet(props: UiSheetProps) {
  trackOverlay(() => props.open);
  return (
    <BaseSheet
      testID={props.testID}
      open={props.open}
      side={props.side ?? "right"}
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={props.title}
      backdropClass="bg-foreground/30"
      popupClass={cx(
        props.side === "bottom" ? "w-full p-5" : "w-80 h-full p-5",
        "border-l border-border bg-popover text-popover-foreground gap-4",
      )}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      onCancel={() => props.onOpenChange(false)}
    >
      <View class="flex-row items-center justify-between gap-2 pb-2 border-b border-border">
        <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-popover-foreground">
          {props.title}
        </Text>
        <IconButton
          icon="close"
          size="sm"
          accessibilityLabel={`Close ${props.title}`}
          onPress={() => props.onOpenChange(false)}
        />
      </View>
      <View class="flex-1 gap-3">{props.children}</View>
      <If when={Boolean(props.footer)}>
        <View class="flex-row items-center justify-end gap-2 pt-3 border-t border-border">
          {props.footer}
        </View>
      </If>
    </BaseSheet>
  );
}

export interface UiModalSheetProps {
  title: string;
  testID?: string;
  /** Escape and the close button close the sheet only while true (false while a command runs). */
  dismissible?: boolean;
  /** Called when Escape or the close button closes the sheet; the owner then unmounts it. */
  onClose: () => void;
  /** Returns the control to focus once the sheet opens (falls back to the close button). */
  initialFocusRef?: () => ViewRef | undefined;
  /** Under the title, outside the scrolling body: the sheet's tabs. */
  header?: JSX.Element;
  /** The fixed footer, visible whatever the body's length. */
  footer: JSX.Element;
  children?: JSX.Element;
}

/**
 * Window-modal form sheet (the Bot sheet): a fixed-size centered panel. Its title, tabs and footer stay put and only
 * the body scrolls, so the footer's actions are never cut off. It shows while mounted. The backdrop does not dismiss it
 * (a form keeps its edits); Escape and the close button do, while `dismissible`. It counts as an open overlay while
 * mounted, so Escape closes it (or a popup over it) before Stop turn sees the key.
 */
export function ModalSheet(props: UiModalSheetProps) {
  trackOverlay(() => true);
  let closeButton: ViewRef | undefined;
  cleanup(() => {
    closeButton = undefined;
  });
  const dismissible = () => props.dismissible ?? true;
  const part = (suffix: string) => (props.testID === undefined ? undefined : `${props.testID}-${suffix}`);
  return (
    <BaseDialog
      testID={props.testID}
      open
      role="dialog"
      animation={dialogAnimation()}
      closeOnEscape={dismissible()}
      closeOnBackdropPress={false}
      accessibilityLabel={props.title}
      backdropClass="bg-foreground/30"
      class={cx("m-auto w-140 h-170 max-w-full max-h-full overflow-hidden border border-border bg-background", radiusClass("card"))}
      onOpen={() => {
        // Also blurs any previously focused background input on Windows so Escape reaches the sheet.
        (props.initialFocusRef?.() ?? closeButton)?.focus();
      }}
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
      onCancel={() => props.onClose()}
    >
      <View class="gap-3 px-5 pt-4 pb-3">
        <View class="flex-row items-center justify-between gap-2">
          <Text role="header" accessibilityLevel={2} class="flex-1 min-w-0 text-base font-semibold text-foreground">
            {props.title}
          </Text>
          <IconButton
            testID={part("close")}
            icon="close"
            size="sm"
            accessibilityLabel={t("common.close")}
            disabled={!dismissible()}
            ref={(node) => {
              closeButton = node;
            }}
            onPress={() => props.onClose()}
          />
        </View>
        {props.header}
      </View>
      <Scroll testID={part("body")} class="flex-1" contentClass="gap-4 px-5 pt-1 pb-4">
        {props.children}
      </Scroll>
      <View testID={part("footer")} class="gap-2 px-5 py-3 border-t border-border bg-background">
        {props.footer}
      </View>
    </BaseDialog>
  );
}
