import { Text, View } from "nsh";
import type { ThreadSummary } from "../../../../src/host/threads/project.ts";
import { openThread } from "../../store.ts";
import { captionTextClass, cx, focusRingClass, MOTION_CLASSES, Surface } from "../../ui/index.ts";
import { statusLine, threadBotName, threadLabel, threadName } from "./copy.ts";
import { ProgressCount, StatusGlyph } from "./StatusGlyph.tsx";

/**
 * A thread this thread started (DESIGN.md §23, §27): one pressable card of fixed height, the status glyph (moving while
 * it works), the target Bot and the thread title, its todo progress, then its status and reason. Pressing it opens the target Bot's thread. A status
 * change swaps the glyph and the words in place.
 */
export function ThreadCard(props: { thread: ThreadSummary; testID: string }) {
  return (
    <View
      testID={props.testID}
      accessible
      role="button"
      focusable
      accessibilityLabel={threadLabel(props.thread, true)}
      onPress={() => openThread(props.thread.botId, props.thread.id)}
      class={cx("max-w-xl active:opacity-80", MOTION_CLASSES.interactiveColor, focusRingClass())}
    >
      <Surface class="h-14 px-3.5 py-2 justify-center gap-0.5 hover:bg-accent">
        <View class="flex-row items-center gap-2">
          <StatusGlyph status={props.thread.status} testID={`${props.testID}-working`} />
          <Text class="min-w-0 flex-1 text-sm font-medium text-foreground truncate">
            {`${threadBotName(props.thread.botId)} · ${threadName(props.thread)}`}
          </Text>
          <ProgressCount progress={props.thread.progress} testID={`${props.testID}-progress`} />
        </View>
        <Text class={cx(captionTextClass(), "pl-6 text-muted-foreground truncate")}>
          {statusLine(props.thread)}
        </Text>
      </Surface>
    </View>
  );
}
