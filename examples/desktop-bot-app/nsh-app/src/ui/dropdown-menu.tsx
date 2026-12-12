import { signal, Text, View, type JSX } from "nsh";
import {
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
  Submenu as BaseSubmenu,
} from "nsh/base";
import { Icon, type IconName } from "./icon.tsx";
import { trackOverlay } from "./overlay.ts";
import { popupItem, popupSurface } from "./popup.ts";
import { cn, focusRing, Foreground, motion } from "./utils.tsx";

export interface DropdownMenuProps {
  /** What opens it: a `Button` (shadcn/ui's `DropdownMenuTrigger asChild`). `nsh/base` anchors the menu to it. */
  trigger: JSX.Element;
  open?: boolean | null;
  onOpenChange?: (open: boolean) => void;
  align?: "start" | "center" | "end";
  /** The side of the trigger it opens on (default below; the chat composer's + opens above). */
  placement?: "top" | "bottom";
  testID?: string;
  /** `DropdownMenuItem`s, labels, groups and separators (shadcn/ui's `DropdownMenuContent`). */
  children?: JSX.Element;
}

/**
 * shadcn/ui's DropdownMenu on `nsh/base`'s `Menu`, which owns placement, focus, typeahead, submenus and dismissal. The
 * trigger is a prop rather than a child part: `nsh/base` anchors the popup to the element it is given. It comes in with
 * the kit's popup motion and leaves at once, as a platform menu does: `nsh/base`'s menu keeps its Escape while an exit
 * transition runs, so a dialog an item opened would lose its first Escape (PR #2827 review).
 */
export function DropdownMenu(props: DropdownMenuProps) {
  const shown = signal(false);
  trackOverlay(() => props.open ?? shown());
  return (
    <BaseMenu
      testID={props.testID}
      open={props.open}
      align={props.align}
      placement={props.placement}
      offset={4}
      trigger={props.trigger}
      popupClass={cn(popupSurface, "min-w-32 p-1")}
      popupStartingClass={motion.popupHidden}
      onOpenChange={(e) => {
        shown.set(e.open);
        props.onOpenChange?.(e.open);
      }}
    >
      {props.children}
    </BaseMenu>
  );
}

export interface DropdownMenuItemProps {
  /** A leading Lucide icon, muted as shadcn/ui's. */
  icon?: IconName;
  /** A leading picture in place of `icon`, such as a connector's mark. */
  leading?: JSX.Element;
  /** A Lucide icon at the end, such as a check for a state the item names. */
  trailingIcon?: IconName;
  /** `destructive`: the item deletes or ends something (shadcn/ui's `variant="destructive"`). */
  variant?: "default" | "destructive";
  disabled?: boolean;
  /** Keeps the menu open after the item runs. */
  closeOnSelect?: boolean;
  /** Its shortcut's label, at the end (`DropdownMenuShortcut`). */
  shortcut?: string;
  /** What a screen reader says, where the text alone is not enough. */
  accessibilityLabel?: string;
  /** A muted second line under the text (the chat composer's + menu). */
  description?: string;
  testID?: string;
  onSelect?: () => void;
  children: string;
}

/** One command of a menu: an optional icon, its text and its shortcut. */
export function DropdownMenuItem(props: DropdownMenuItemProps) {
  const destructive = () => props.variant === "destructive";
  return (
    <BaseMenuItem
      testID={props.testID}
      disabled={Boolean(props.disabled)}
      destructive={destructive()}
      closeOnSelect={props.closeOnSelect}
      accessibilityLabel={props.accessibilityLabel ?? (props.description === undefined ? props.children : `${props.children}, ${props.description}`)}
      onSelect={props.onSelect}
      class={cn(popupItem, destructive() && "hover:bg-destructive/10 focus:bg-destructive/10 dark:hover:bg-destructive/20 dark:focus:bg-destructive/20")}
    >
      <ItemContent
        icon={props.icon}
        leading={props.leading}
        trailingIcon={props.trailingIcon}
        shortcut={props.shortcut}
        destructive={destructive()}
        text={props.children}
        description={props.description}
      />
    </BaseMenuItem>
  );
}

function ItemContent(props: {
  icon?: IconName | undefined;
  leading?: JSX.Element | undefined;
  trailingIcon?: IconName | undefined;
  shortcut?: string | undefined;
  destructive?: boolean;
  text: string;
  description?: string | undefined;
}) {
  return (
    <View class={cn("min-w-0 flex-1 flex-row gap-2", props.description === undefined ? "items-center" : "items-start py-0.5")}>
      <If when={props.leading !== undefined} else={
        <If when={props.icon !== undefined}>
          <Icon name={props.icon!} class={props.destructive ? "text-destructive" : "text-muted-foreground"} />
        </If>
      }>
        {props.leading}
      </If>
      <If
        when={props.description}
        else={<Text class={cn("flex-1 text-sm", props.destructive ? "text-destructive" : "text-popover-foreground")}>{props.text}</Text>}
      >
        {(description) => (
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class={cn("text-sm", props.destructive ? "text-destructive" : "text-popover-foreground")}>{props.text}</Text>
            <Text class="text-xs text-muted-foreground">{description()}</Text>
          </View>
        )}
      </If>
      <If when={props.trailingIcon !== undefined}>
        <Icon name={props.trailingIcon!} class="text-muted-foreground" />
      </If>
      <If when={Boolean(props.shortcut)}>
        <DropdownMenuShortcut>{props.shortcut!}</DropdownMenuShortcut>
      </If>
    </View>
  );
}

export interface DropdownMenuCheckboxItemProps {
  checked: boolean;
  disabled?: boolean;
  closeOnSelect?: boolean;
  shortcut?: string;
  testID?: string;
  /** `radio`: one of a set (shadcn/ui's `DropdownMenuRadioItem`): a dot instead of a check. */
  indicator?: "check" | "radio";
  onSelect?: () => void;
  children: string;
}

/** A menu item with a check (or a radio dot) in its leading slot (shadcn/ui's `pl-8` indicator column). */
export function DropdownMenuCheckboxItem(props: DropdownMenuCheckboxItemProps) {
  return (
    <BaseMenuItem
      testID={props.testID}
      checked={props.checked}
      disabled={Boolean(props.disabled)}
      closeOnSelect={props.closeOnSelect}
      accessibilityLabel={props.children}
      onSelect={props.onSelect}
      class={popupItem}
      indicatorClass="w-4 items-center justify-center"
      indicator={
        <If when={props.checked}>
          <If when={props.indicator === "radio"} else={<Icon name="check" class="text-popover-foreground" />}>
            <View class="size-2 rounded-full bg-popover-foreground" />
          </If>
        </If>
      }
    >
      <ItemContent shortcut={props.shortcut} text={props.children} />
    </BaseMenuItem>
  );
}

/** A section's title in a menu: not an item, never focused. */
export function DropdownMenuLabel(props: { children: string }) {
  return (
    <View class="px-2 py-1.5">
      <Text role="header" class="text-sm font-medium text-popover-foreground">{props.children}</Text>
    </View>
  );
}

export function DropdownMenuSeparator() {
  return <BaseMenuSeparator class="-mx-1 my-1 h-px bg-border" />;
}

/** A shortcut's label at the end of an item (`⌘K`, `Ctrl+K`). */
export function DropdownMenuShortcut(props: { children: string }) {
  return <Text class="ml-auto text-xs tracking-widest text-muted-foreground">{props.children}</Text>;
}

export interface DropdownMenuSubProps {
  label: string;
  /** A muted second line under the label. */
  description?: string;
  icon?: IconName;
  disabled?: boolean;
  testID?: string;
  children?: JSX.Element;
}

/** A nested menu (shadcn/ui's `DropdownMenuSub`): a row ending in a chevron, cascading beside it (`nsh/base` `Submenu`). */
export function DropdownMenuSub(props: DropdownMenuSubProps) {
  return (
    <BaseSubmenu
      disabled={Boolean(props.disabled)}
      offset={4}
      trigger={
        // The row is the menu item UI Automation reads (`nsh/base` gives it the role), so it carries the name and the
        // `testID` (its AutomationId on Windows), as `Select`'s trigger does.
        <View testID={props.testID} accessibilityLabel={props.label} class={cn(popupItem, focusRing)}>
          <Foreground.Provider value={() => "text-muted-foreground"}>
            <ItemContent icon={props.icon} text={props.label} description={props.description} />
            <Icon name="chevron-right" class="text-muted-foreground" />
          </Foreground.Provider>
        </View>
      }
    >
      {props.children}
    </BaseSubmenu>
  );
}
