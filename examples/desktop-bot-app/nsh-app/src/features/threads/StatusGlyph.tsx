import { reduceMotion, Text, View } from "nsh";
import type { ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { progressText, STATUS_ICONS } from "./copy.ts";
import { Icon } from "../../ui/index.ts";

/**
 * A thread status's icon in its fixed 16 pt slot (DESIGN.md §23, §27), in the status color: working turns (Lucide's
 * spinner, still under reduced motion); every other status is its static icon. Decorative: the row's accessible label
 * says the status in words. `testID` marks the turning spinner only.
 */
export function StatusGlyph(props: { status: ThreadStatus; testID?: string }) {
  const look = () => STATUS_ICONS[props.status];
  const turning = () => props.status === "working" && !reduceMotion();
  return (
    <View accessibilityElementsHidden class="size-4 items-center justify-center">
      <If when={turning()} else={<Icon name={look().icon} class={look().tone} />}>
        <View testID={props.testID} class="animate-spin">
          <Icon name={look().icon} class={look().tone} />
        </View>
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
      <Text testID={props.testID} accessibilityElementsHidden class="text-xs shrink-0 tabular-nums text-muted-foreground">
        {progressText(props.progress!)}
      </Text>
    </If>
  );
}
