import { Text, View } from "nsh";
import { cx, HAIRLINE_CLASS, noticeLook, type NoticeTone } from "./tokens.ts";

export interface NoticeProps {
  tone: NoticeTone;
  title: string;
  description?: string;
  testID?: string;
}

/** Non-color tone glyphs (StatusGlyphs board); `i` marks a plain note. */
const TONE_GLYPHS: Readonly<Record<NoticeTone, string>> = {
  info: "i",
  success: "✓",
  warning: "!",
  danger: "✕",
};

/**
 * An inline note with a tone glyph, a title and an optional description, read as one `role="text"` element. Its look is
 * the platform's (`noticeLook`, DESIGN.md §20): a plain card on macOS and Linux, a Fluent InfoBar (the tone's tint, the
 * glyph in a filled circle) on Windows. The title carries the meaning; the glyph is hidden from screen readers.
 */
export function Notice(props: NoticeProps) {
  const look = () => noticeLook(props.tone);
  return (
    <View
      testID={props.testID}
      accessible
      role="text"
      accessibilityLabel={props.description ? `${props.title}. ${props.description}` : props.title}
      class={cx("flex-row items-start gap-3 px-4 py-3", HAIRLINE_CLASS, look().frame)}
    >
      <View accessibilityElementsHidden class={cx("mt-0.5 shrink-0", look().glyphBox)}>
        <Text class={look().glyph}>{TONE_GLYPHS[props.tone]}</Text>
      </View>
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm font-semibold text-foreground">{props.title}</Text>
        <If when={Boolean(props.description)}>
          <Text class={cx("text-sm", look().description)}>{props.description}</Text>
        </If>
      </View>
    </View>
  );
}
