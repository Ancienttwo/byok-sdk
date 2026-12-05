import { Text, View, type JSX } from "nsh";
import { Sheet as BaseSheet } from "nsh/base";
import { Button } from "./button.tsx";
import { Icon } from "./icon.tsx";
import { trackOverlay } from "./overlay.ts";
import { cn, uiStrings } from "./utils.tsx";

export interface SheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side?: "right" | "left" | "bottom" | "top";
  /** What screen readers call it: its title. */
  accessibilityLabel: string;
  testID?: string;
  /** Width (`w-80` on the sides by default). */
  class?: string;
  /** A `SheetHeader`, the body, a `SheetFooter`. */
  children?: JSX.Element;
}

/** shadcn/ui's Sheet on `nsh/base`'s: a `background` panel at an edge, `shadow-lg`, a ✕ at the top right. */
export function Sheet(props: SheetProps) {
  trackOverlay(() => props.open);
  const vertical = () => props.side === "bottom" || props.side === "top";
  return (
    <BaseSheet
      testID={props.testID}
      open={props.open}
      side={props.side ?? "right"}
      closeOnEscape
      closeOnBackdropPress
      accessibilityLabel={props.accessibilityLabel}
      backdropClass="bg-black/50"
      popupClass={cn(
        "gap-4 border-border bg-background shadow-lg",
        vertical() ? "w-full border-t" : "h-full w-80 border-l",
        props.class,
      )}
      onOpenChange={(e) => props.onOpenChange(e.open)}
      onCancel={() => props.onOpenChange(false)}
    >
      {/* The ✕ comes first in the focus order, before the content, and sits over its top right corner. */}
      <View class="absolute right-3 top-3 z-10">
        <Button
          testID={props.testID === undefined ? undefined : `${props.testID}-close`}
          variant="ghost"
          size="icon-sm"
          accessibilityLabel={uiStrings().close}
          onPress={() => props.onOpenChange(false)}
        >
          <Icon name="x" class="text-muted-foreground" />
        </Button>
      </View>
      {props.children}
    </BaseSheet>
  );
}

export function SheetHeader(props: { children?: JSX.Element }) {
  return <View class="gap-1.5 p-4 pr-12">{props.children}</View>;
}

export function SheetTitle(props: { children: string }) {
  return (
    <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
      {props.children}
    </Text>
  );
}

export function SheetDescription(props: { children: string }) {
  return <Text class="text-sm text-muted-foreground">{props.children}</Text>;
}

/** The body between header and footer, filling the panel. */
export function SheetContent(props: { class?: string; children?: JSX.Element }) {
  return <View class={cn("flex-1 gap-3 px-4", props.class)}>{props.children}</View>;
}

export function SheetFooter(props: { children?: JSX.Element }) {
  return <View class="gap-2 p-4">{props.children}</View>;
}
