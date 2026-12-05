import { Text, View } from "nsh";
import type { ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { progressText, STATUS_GLYPHS } from "./copy.ts";
import { cn } from "../../ui/index.ts";
import { WorkingDots } from "../../components/index.ts";

/**
 * A thread status's glyph in its fixed 16 pt slot (DESIGN.md §23, §27). Working moves (three dots lit in turn); every
 * other status is its static glyph. Decorative: the row's accessible label says the status in words.
 */
export function StatusGlyph(props: { status: ThreadStatus; testID?: string }) {
  const glyph = () => STATUS_GLYPHS[props.status];
  return (
    <View accessibilityElementsHidden class="w-4 h-4 items-center justify-center">
      <If when={props.status === "working"} else={<Text class={`text-sm font-semibold ${glyph().tone}`}>{glyph().symbol}</Text>}>
        <WorkingDots testID={props.testID} fallback={glyph().symbol} />
      </If>
    </View>
  );
}

/**
 * The Bot's own todo list of the thread's newest work, as "done/total" (#2751). Decorative: `threadLabel` says it in
 * words. Nothing shows without one.
 */
export function ProgressCount(props: { progress: ThreadSummary["progress"]; testID?: string }) {
  return (
    <If when={props.progress !== undefined}>
      <Text testID={props.testID} accessibilityElementsHidden class={cn("text-xs", "shrink-0 tabular-nums text-muted-foreground")}>
        {progressText(props.progress!)}
      </Text>
    </If>
  );
}
