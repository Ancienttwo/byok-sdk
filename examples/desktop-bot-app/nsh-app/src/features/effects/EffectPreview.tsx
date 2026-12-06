import { Scroll, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import type { CardItem } from "../../../../src/host/conversation/view.ts";
import type { EffectsSessionView } from "../../../../src/host/effects/types.ts";
import { closeEffectsSession, effectsView, hostReady, selectedThread } from "../../store.ts";
import { createCommand } from "../conversation/command.ts";
import { Button } from "../../ui/index.ts";
import { StepWalkthrough } from "./StepWalkthrough.tsx";
import type { EffectCard } from "./walkthrough.ts";

const isEffectRun = (item: { readonly kind: string }): item is EffectCard =>
  item.kind === "card" &&
  ((item as CardItem).subject.kind === "browser" || (item as CardItem).subject.kind === "desktop") &&
  (item as CardItem).phase !== "pending" && (item as CardItem).phase !== "rejected" && (item as CardItem).phase !== "expired";

/**
 * Preview with no widget or report open (DESIGN.md §26, ADR-058 D8): the shown thread's external operations, newest
 * first, each with its steps and their screenshots, and the sessions that serve this Bot with Close. Nothing is embedded
 * or streamed: the screenshots are the runner's canonical PNGs.
 */
export function EffectPreview(props: { emptyText: string }) {
  const thread = () => selectedThread();
  const runs = () => [...(thread()?.items ?? [])].filter(isEffectRun).reverse();
  const browser = () => {
    const botId = thread()?.botId;
    return botId === undefined ? undefined : effectsView()?.browserSessions[botId];
  };
  const desktop = () => effectsView()?.desktopSession ?? undefined;
  const nothing = () => runs().length === 0 && browser() === undefined && desktop() === undefined;
  return (
    <Scroll testID="effects-preview" class="flex-1" contentClass="p-4 gap-4">
      <If when={!nothing()} else={<Text testID="inspector-preview-empty" class="text-xs text-muted-foreground">{props.emptyText}</Text>}>
        <View class="gap-4">
          <If when={browser() !== undefined || desktop() !== undefined}>
            <View testID="effects-preview-sessions" class="gap-2">
              <If when={browser()}>
                {(session) => (
                  <SessionRow
                    testID="effects-preview-browser"
                    kind="browser"
                    label={t("effects.session.browser")}
                    session={session()}
                    close={() => closeEffectsSession({ botId: thread()!.botId })}
                  />
                )}
              </If>
              <If when={desktop()}>
                {(session) => (
                  <SessionRow testID="effects-preview-desktop" kind="desktop" label={t("effects.session.desktop")} session={session()} close={() => closeEffectsSession({ desktop: true })} />
                )}
              </If>
            </View>
          </If>
          <Each of={runs()} key={(run) => run.id}>
            {(run) => <StepWalkthrough card={run()} />}
          </Each>
        </View>
      </If>
    </Scroll>
  );
}

/** One open session: what it does now, and Close (its next card starts fresh, ADR-058 D5). An idle browser keeps its page, a desktop session its last look at the window. */
export function SessionRow(props: {
  testID: string;
  kind: "browser" | "desktop";
  label: string;
  session: EffectsSessionView;
  close: () => Promise<void>;
}) {
  const command = createCommand();
  const state = () =>
    props.session.state === "opening"
      ? t("effects.session.opening")
      : props.session.running !== null
        ? props.session.queued.length > 0
          ? t("effects.session.runningQueued", { count: String(props.session.queued.length) })
          : t("effects.session.running")
        : t(`effects.session.idle.${props.kind}`);
  return (
    <View testID={props.testID} class="gap-1">
      <View class="flex-row items-center gap-2">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm text-foreground">{props.label}</Text>
          <Text testID={`${props.testID}-state`} class="text-xs text-muted-foreground">{state()}</Text>
        </View>
        <Button
          testID={`${props.testID}-close`}
          variant="outline"
          size="sm"
          accessibilityHint={t("effects.session.closeHint")}
          loading={command.busy()}
          disabled={!hostReady()}
          onPress={() => void command.run(props.close)}
        >
          {t("effects.session.close")}
        </Button>
      </View>
      <If when={command.error()}>
        {(message) => (
          <View role="alert">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}
