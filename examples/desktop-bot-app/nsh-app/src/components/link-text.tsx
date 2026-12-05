import { Text, View } from "nsh";
import { Icon, cn, focusRing } from "../ui/index.ts";

export interface LinkTextProps {
  label: string;
  href: string;
  testID?: string;
  onOpen: (href: string) => void;
}

/** An external URL (the only control with `cursor-pointer`, NSH Design Guides): underlined `primary` text and its icon. */
export function LinkText(props: LinkTextProps) {
  return (
    <View
      testID={props.testID}
      accessible
      role="link"
      focusable
      accessibilityLabel={props.label}
      accessibilityHint={`Opens ${props.href}`}
      onPress={() => props.onOpen(props.href)}
      class={cn("flex-row items-center gap-1 self-start rounded-sm cursor-pointer hover:opacity-80", focusRing)}
    >
      <Text class="text-sm font-medium text-primary underline">{props.label}</Text>
      <Icon name="external-link" class="size-3.5 text-primary" />
    </View>
  );
}
