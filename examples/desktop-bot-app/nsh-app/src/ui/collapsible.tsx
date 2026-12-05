import { reduceMotion, type JSX } from "nsh";
import { Collapsible as BaseCollapsible } from "nsh/base";
import { Button } from "./button.tsx";
import { Icon } from "./icon.tsx";
import { cn } from "./utils.tsx";

export interface CollapsibleProps {
  open: boolean;
  /** Always shown: what opens it (a `CollapsibleTrigger`) and a summary beside it. */
  trigger: JSX.Element;
  testID?: string;
  class?: string;
  /** Shown while open, revealed with a height animation (none under reduced motion). */
  children?: JSX.Element;
}

/** shadcn/ui's Collapsible on `nsh/base`'s: unstyled, a trigger and the content it shows. */
export function Collapsible(props: CollapsibleProps) {
  return (
    <BaseCollapsible testID={props.testID} open={props.open} reveal={!reduceMotion()} class={props.class} content={props.children}>
      {props.trigger}
    </BaseCollapsible>
  );
}

export interface CollapsibleTriggerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  testID?: string;
  children: string;
}

/** A ghost button with a chevron that turns as the content opens, exposing `expanded` to screen readers. */
export function CollapsibleTrigger(props: CollapsibleTriggerProps) {
  return (
    <Button
      testID={props.testID}
      variant="ghost"
      size="sm"
      class="self-start -ml-2"
      accessibilityLabel={props.children}
      expanded={props.open}
      onPress={() => props.onOpenChange(!props.open)}
    >
      <Icon name="chevron-right" class={cn("text-muted-foreground transition-transform duration-200", props.open && "rotate-90")} />
      {props.children}
    </Button>
  );
}
