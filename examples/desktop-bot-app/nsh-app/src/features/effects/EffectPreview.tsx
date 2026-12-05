import { Scroll, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import type { CardItem } from "../../../../src/host/conversation/view.ts";
import type { EffectsSessionView } from "../../../../src/host/effects/types.ts";
import { closeEffectsSession, effectsView, hostReady, selectedThread } from "../../store.ts";
import { Button, captionTextClass, cx, Surface } from "../../ui/index.ts";
import { createCommand } from "../conversation/command.ts";
import { cardTitle, failureCodeText, PHASE_GLYPHS, phaseText, stepText } from "./copy.ts";
import { EffectShot } from "./EffectShot.tsx";

type EffectCard = CardItem & { readonly subject: Extract<CardItem["subject"], { kind: "browser" | "desktop" }> };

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
      <If when={!nothing()} else={<Text testID="inspector-preview-empty" class={cx(captionTextClass(), "text-muted-foreground")}>{props.emptyText}</Text>}>
        <View class="gap-4">
          <If when={browser() !== undefined || desktop() !== undefined}>
            <View testID="effects-preview-sessions" class="gap-2">
              <If when={browser()}>
                {(session) => (
                  <SessionRow
                    testID="effects-preview-browser"
                    label={t("effects.session.browser")}
                    session={session()}
                    close={() => closeEffectsSession({ botId: thread()!.botId })}
                  />
                )}
              </If>
              <If when={desktop()}>
                {(session) => (
                  <SessionRow testID="effects-preview-desktop" label={t("effects.session.desktop")} session={session()} close={() => closeEffectsSession({ desktop: true })} />
                )}
              </If>
            </View>
          </If>
          <Each of={runs()} key={(run) => run.id}>
            {(run) => <RunPanel card={run()} />}
          </Each>
        </View>
      </If>
    </Scroll>
  );
}

/** One open session: what it does now, and Close (its next card starts fresh, ADR-058 D5). */
export function SessionRow(props: { testID: string; label: string; session: EffectsSessionView; close: () => Promise<void> }) {
  const command = createCommand();
  const state = () =>
    props.session.state === "opening"
      ? t("effects.session.opening")
      : props.session.running !== null
        ? props.session.queued.length > 0
          ? t("effects.session.runningQueued", { count: String(props.session.queued.length) })
          : t("effects.session.running")
        : t("effects.session.idle");
  return (
    <View testID={props.testID} class="gap-1">
      <View class="flex-row items-center gap-2">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm text-foreground">{props.label}</Text>
          <Text testID={`${props.testID}-state`} class={cx(captionTextClass(), "text-muted-foreground")}>{state()}</Text>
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
            <Text class={cx(captionTextClass(), "text-destructive")}>{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** One run: its title and phase, then each step with its glyph, words and screenshot. */
function RunPanel(props: { card: EffectCard }) {
  const testID = () => `effects-preview-${props.card.id}`;
  const total = () => props.card.subject.draft.steps.length;
  const steps = () =>
    Array.from({ length: total() }, (_, index) => {
      const logged = props.card.run?.steps.find((step) => step.index === index);
      return {
        index,
        glyph: logged === undefined ? "○" : logged.ok ? "✓" : "✕",
        text: `${stepText(props.card.subject, index, logged?.op ?? "")}${logged?.code === undefined ? "" : ` · ${failureCodeText(logged.code)}`}`,
        shot: logged?.shot,
        ran: logged !== undefined,
      };
    });
  return (
    <Surface testID={testID()} class="p-3 gap-2">
      <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">{cardTitle(props.card.subject)}</Text>
      <Text accessibilityLiveRegion="polite" class={cx(captionTextClass(), "text-muted-foreground")}>
        {`${PHASE_GLYPHS[props.card.phase]} ${phaseText(props.card)}`}
      </Text>
      <View role="list" accessibilityLabel={t("effects.card.steps")} class="gap-3">
        <Each of={steps()} key={(step) => step.index}>
          {(step) => (
            <View class="gap-1.5">
              <View class="flex-row gap-2">
                <Text accessibilityElementsHidden class={cx(captionTextClass(), "w-4 text-muted-foreground")}>{step().glyph}</Text>
                <Text class={cx(captionTextClass(), "flex-1 min-w-0 text-foreground")}>{step().text}</Text>
              </View>
              <If when={step().shot}>
                {(id) => <EffectShot id={id()} step={step().index} testID={`${testID()}-shot-${step().index}`} />}
              </If>
              <If when={step().ran && step().shot === undefined}>
                <Text class={cx(captionTextClass(), "pl-6 text-muted-foreground")}>{t("effects.preview.noShot")}</Text>
              </If>
            </View>
          )}
        </Each>
      </View>
    </Surface>
  );
}
