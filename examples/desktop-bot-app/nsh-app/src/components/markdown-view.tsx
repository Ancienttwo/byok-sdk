import { Text } from "nsh";
import { TextView } from "nsh/base";
import { openAllowedExternalUrl } from "../links.ts";
import { cn, SERIF, SERIF_READING, textFont } from "../ui/index.ts";
import { AiNarrative } from "../components/index.ts";

export interface MarkdownViewProps {
  markdown: string;
  /** The text is still arriving: syntax its end leaves open shows as if closed. */
  streaming?: boolean;
  selectable?: boolean;
  /** Model-written widget text (ADR-053 D8): HTML shows as text, an image as its alt text, and a link as its text. */
  inert?: boolean;
  /** Shows a static caret after the last block (a streaming reply's). */
  streamingCaret?: boolean;
  testID?: string;
  /** Receives every pressed link; defaults to the `links.ts` allowlist gate. Injectable for tests. */
  onLinkPress?: (url: string) => void;
  /** Text classes for every part, such as the narrative color of `AiNarrative`. */
  class?: string;
  /**
   * Sets the text in the serif reading face (DESIGN.md § Type): the Bot's own replies. The serif family carries its own
   * CJK face, so it replaces `textFont()` on Windows too.
   */
  serif?: boolean;
}

/**
 * Markdown through `nsh/base` `TextView`. Links are always `"report"`, never `"open"` (ADR-052 D2): a press reaches
 * `onLinkPress` only, so the `links.ts` allowlist stays the single gate before `openUrl`. No prop changes that.
 */
export function MarkdownView(props: MarkdownViewProps) {
  return (
    <TextView
      testID={props.testID}
      markdown={props.markdown}
      options={{
        streaming: Boolean(props.streaming),
        ...(props.inert ? { html: false, images: false, links: false } : {}),
      }}
      selectable={Boolean(props.selectable)}
      links="report"
      streamingCaret={props.streamingCaret ? <Text class="text-muted-foreground">▍</Text> : undefined}
      onLinkPress={(event) => {
        if (props.onLinkPress) {
          props.onLinkPress(event.url);
        } else {
          void openAllowedExternalUrl(event.url);
        }
      }}
      class={cn(props.serif ? (SERIF ? SERIF_READING : cn(SERIF_READING, textFont())) : textFont(), props.class)}
    />
  );
}
