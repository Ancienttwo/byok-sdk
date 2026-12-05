import { cleanup, reduceMotion, signal, Text, View, type JSX } from "nsh";
import { Icon } from "./Icon.tsx";
import { accentClass, captionTextClass, cx, radiusClass } from "./tokens.ts";

export interface EmptyProps {
  title: string;
  description?: string;
  action?: JSX.Element;
}

/** Empty state region with clear next-action slot. */
export function Empty(props: EmptyProps) {
  return (
    <View class={cx(radiusClass("card"), "p-6 bg-muted items-center justify-center gap-2")}>
      <Icon name="info" size="lg" class="text-muted-foreground" />
      <Text class="text-sm font-medium text-foreground">{props.title}</Text>
      <If when={Boolean(props.description)}>
        <Text class={cx(captionTextClass(), "text-muted-foreground text-center")}>{props.description}</Text>
      </If>
      <If when={Boolean(props.action)}>
        <View class="pt-1">{props.action}</View>
      </If>
    </View>
  );
}

/** Quiet placeholder block matching the design system radius scale. */
export function Skeleton(props: { class?: string }) {
  return (
    <View
      accessibilityElementsHidden
      class={cx("h-4 rounded-sm bg-muted", props.class)}
    />
  );
}

/** Accessible loading indicator that pauses rotation under reduced motion. */
export function Spinner(props: { label?: string; size?: "sm" | "md" }) {
  return (
    <View
      accessible
      accessibilityLabel={props.label ?? "Loading"}
      accessibilityState={{ busy: true }}
      class="flex-row items-center gap-1.5"
    >
      <View class={reduceMotion() ? "" : "opacity-80"}>
        <Icon name="spinner" size={props.size ?? "sm"} class={accentClass("text")} />
      </View>
      <If when={Boolean(props.label)}>
        <Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.label}</Text>
      </If>
    </View>
  );
}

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
            class={cx(
              "size-1 rounded-full bg-muted-foreground transition-opacity duration-300 ease-out motion-reduce:transition-none",
              dotPhase() === index() ? "opacity-100" : "opacity-30",
            )}
          />
        )}
      </Each>
    </View>
  );
}
