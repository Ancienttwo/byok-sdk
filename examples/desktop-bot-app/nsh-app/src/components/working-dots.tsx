import { cleanup, reduceMotion, signal, Text, View } from "nsh";
import { cn, motion } from "../ui/index.ts";

/** How long each dot of {@link WorkingDots} stays lit, in ms. */
export const WORKING_DOT_MS = 400;

const dotPhase = signal(0);
let dotHolders = 0;
let dotTimer: ReturnType<typeof setInterval> | undefined;

/** Keeps the dots' shared phase moving while some {@link WorkingDots} is mounted; the last release stops the timer. */
function holdDots(): () => void {
  dotHolders += 1;
  if (dotTimer === undefined) dotTimer = setInterval(() => dotPhase.update((phase) => (phase + 1) % 3), WORKING_DOT_MS);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    dotHolders -= 1;
    if (dotHolders === 0) {
      clearInterval(dotTimer);
      dotTimer = undefined;
    }
  };
}

/**
 * Work in progress as three dots lit in turn (DESIGN.md §27). Every mounted set shares one timer, so they move together.
 * Decorative: the caller's accessible label says the status in words. Under reduced motion it is the static `fallback`
 * glyph and no timer runs.
 */
export function WorkingDots(props: { fallback: string; testID?: string }) {
  return (
    <If when={!reduceMotion()} else={<Text class="text-sm font-semibold text-muted-foreground">{props.fallback}</Text>}>
      <MovingDots testID={props.testID} />
    </If>
  );
}

function MovingDots(props: { testID?: string }) {
  cleanup(holdDots());
  return (
    <View testID={props.testID} accessibilityElementsHidden class="h-4 flex-row items-center gap-0.5">
      <Each of={[0, 1, 2]} key={(index) => String(index)}>
        {(index) => (
          <View
            class={cn(
              "size-1 rounded-full bg-muted-foreground transition-opacity duration-300 ease-out motion-reduce:transition-none",
              dotPhase() === index() ? "opacity-100" : "opacity-30",
            )}
          />
        )}
      </Each>
    </View>
  );
}
