import { Text, View } from "nsh";
import type { LinkValue } from "../../../../../src/widgets/spec.ts";
import { openAllowedExternalUrl, parseAllowedExternalUrl } from "../../../links.ts";
import { cn } from "../../../ui/index.ts";
import { LinkText } from "../../../components/index.ts";

/** A link control only for a URL that `links.ts` allows. A refused URL is plain text (ADR-053 D8). */
export function LinkRow(props: { link: LinkValue; allowedOrigins: readonly string[] }) {
  return (
    <If
      when={parseAllowedExternalUrl(props.link.url, props.allowedOrigins)}
      else={
        <View>
          <Text class="text-sm text-foreground">{props.link.label}</Text>
          <Text class={cn("text-xs", "text-muted-foreground truncate")}>{props.link.url}</Text>
        </View>
      }
    >
      {(href) => (
        <View class="items-start">
          <LinkText
            label={props.link.label}
            href={href()}
            onOpen={(target) => void openAllowedExternalUrl(target, props.allowedOrigins)}
          />
        </View>
      )}
    </If>
  );
}
