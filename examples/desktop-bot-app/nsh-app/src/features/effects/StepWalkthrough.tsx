import { computed, Scroll, signal, Text, View } from "nsh";
import type { RunFailureCode } from "../../../../src/effects/protocol.ts";
import { formatNumber, t } from "../../i18n.ts";
import { Badge, Button, Card, cn, Icon, Tabs, TabsList, TabsTrigger, type BadgeVariant } from "../../ui/index.ts";
import { deviceDenied, failureCodeText } from "./copy.ts";
import { EffectShot } from "./EffectShot.tsx";
import { computerAccess, requestComputerAccess } from "../../store.ts";
import {
  buildWalkthrough,
  canStepNext,
  canStepPrev,
  clampWalkthroughIndex,
  stepWalkthroughIndex,
  walkthroughTrail,
  type EffectCard,
  type WalkthroughStepNode,
  type WalkthroughStepStatus,
  type WalkthroughTrailNode,
} from "./walkthrough.ts";
import { loadWalkthroughTranslations } from "./walkthroughCopy.ts";

loadWalkthroughTranslations();

function statusLabel(status: WalkthroughStepStatus): string {
  return t(`effects.walkthrough.status.${status}`);
}

function statusBadgeVariant(status: WalkthroughStepStatus): BadgeVariant {
  switch (status) {
    case "done":
      return "success";
    case "failed":
      return "destructive";
    case "unrun":
      return "outline";
  }
}

function statusGlyphClass(status: WalkthroughStepStatus): string {
  switch (status) {
    case "done":
      return "text-success";
    case "failed":
      return "text-destructive";
    case "unrun":
      return "text-muted-foreground";
  }
}

function stepSemanticBadge(node: WalkthroughStepNode): string {
  return t("effects.walkthrough.badge", {
    domain: t(`effects.walkthrough.domain.${node.kind}`),
    action: t(`effects.walkthrough.op.${node.op}`),
  });
}

function stepTabLabel(node: WalkthroughStepNode): string {
  return t("effects.walkthrough.stepTabLabel", {
    step: formatNumber(node.index + 1),
    status: statusLabel(node.status),
    text: node.text,
  });
}

function trailTriggerClass(entry: WalkthroughTrailNode): string {
  if (entry.isActive) {
    if (entry.node.status === "failed") return "h-7 px-2 border border-destructive bg-destructive/10";
    if (entry.node.status === "unrun") return "h-7 px-2 border border-border bg-muted/60";
    return "h-7 px-2 border border-primary bg-primary/10";
  }
  if (entry.inTrail) {
    if (entry.node.status === "failed") return "h-7 px-2 border border-destructive/50 bg-destructive/10";
    if (entry.node.status === "unrun") return "h-7 px-2 border border-border bg-muted/40";
    return "h-7 px-2 border border-primary/40 bg-primary/5";
  }
  if (entry.node.status === "failed") return "h-7 px-2 border border-destructive/30";
  if (entry.node.status === "unrun") return "h-7 px-2 border border-border/60 opacity-70";
  return "h-7 px-2 border border-border";
}

function trailNumberClass(entry: WalkthroughTrailNode): string {
  if (entry.isActive) return "text-xs font-semibold tabular-nums text-foreground";
  if (entry.inTrail) return "text-xs font-medium tabular-nums text-foreground";
  return "text-xs font-medium tabular-nums text-muted-foreground";
}

/**
 * Native NSH step walkthrough player for one browser or desktop operation in Preview (ADR-052 D2, ADR-058 D8):
 * run header, visited path trail with WAI-ARIA arrow-key stepping, anchored current-step summary with Previous/Next
 * controls, and the active step's canonical PNG screenshot via `EffectShot`.
 */
export function StepWalkthrough(props: { card: EffectCard }) {
  const model = computed(() => buildWalkthrough(props.card));
  const selection = signal<{ cardId: string | null; index: number }>({ cardId: null, index: 0 });
  const activeIndex = () => {
    const current = selection();
    const raw = current.cardId === props.card.id ? current.index : 0;
    return clampWalkthroughIndex(raw, model().steps.length);
  };
  const trail = computed(() => walkthroughTrail(model().steps, activeIndex()));
  const active = () => model().steps[activeIndex()]!;
  const testID = () => `effects-preview-${props.card.id}`;
  /** A computer run on macOS without Screen Recording keeps no screenshots: the Preview says why and offers the pane. */
  const noScreenRecording = () => props.card.subject.kind === "desktop" && computerAccess()?.screenRecording === false;

  const selectStep = (next: number) => {
    selection.set({ cardId: props.card.id, index: clampWalkthroughIndex(next, model().steps.length) });
  };
  const stepBy = (direction: "prev" | "next") => {
    selection.set({
      cardId: props.card.id,
      index: stepWalkthroughIndex(activeIndex(), direction, model().steps.length),
    });
  };
  const runFailedBeforeSteps = () => {
    const outcome = model().outcome;
    return outcome !== undefined && outcome !== "completed" && model().steps.every((step) => step.status === "unrun");
  };

  return (
    <Card size="xs" testID={testID()} class="gap-3">
      <View class="gap-0.5">
        <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">
          {model().title}
        </Text>
        <Text accessibilityLiveRegion="polite" class="text-xs text-muted-foreground">
          {`${model().phaseGlyph} ${model().phaseText}`}
        </Text>
        <If when={deviceDenied(props.card)}>
          <Text testID={`${testID()}-device-denied`} class="text-xs text-warning font-medium">
            {t("effects.card.deviceDenied")}
          </Text>
        </If>
        <If when={runFailedBeforeSteps()}>
          <Text testID={`${testID()}-outcome`} class="text-xs text-destructive">
            {failureCodeText(model().outcome as RunFailureCode)}
          </Text>
        </If>
      </View>

      <Tabs
        value={String(activeIndex())}
        onValueChange={(value) => selectStep(Number(value))}
        class="gap-2.5"
      >
        <Scroll horizontal class="w-full" contentClass="items-center py-0.5">
          <TabsList
            variant="chips"
            testID={`${testID()}-trail`}
            accessibilityLabel={t("effects.walkthrough.trailLabel")}
            class="items-center gap-0"
          >
            <Each of={trail()} key={(entry) => entry.index}>
              {(entry) => (
                <View class="flex-row items-center">
                  <If when={entry().index > 0}>
                    <View
                      testID={`${testID()}-edge-${entry().index - 1}-${entry().index}`}
                      accessibilityElementsHidden
                      class={cn(
                        "h-0.5 w-3",
                        entry().inTrail
                          ? entry().node.status === "failed"
                            ? "bg-destructive"
                            : "bg-primary"
                          : "bg-border",
                      )}
                    />
                  </If>
                  <TabsTrigger
                    value={String(entry().index)}
                    testID={`${testID()}-step-${entry().index}`}
                    accessibilityLabel={stepTabLabel(entry().node)}
                    class={trailTriggerClass(entry())}
                  >
                    <Text accessibilityElementsHidden class={cn("text-xs font-semibold", statusGlyphClass(entry().node.status))}>
                      {entry().node.glyph}
                    </Text>
                    <Text class={trailNumberClass(entry())}>
                      {formatNumber(entry().index + 1)}
                    </Text>
                  </TabsTrigger>
                </View>
              )}
            </Each>
          </TabsList>
        </Scroll>

        <View testID={`${testID()}-anchor`} class="gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
          {/* The counter and the step buttons share the first row; the badges get a row of their own, so at the
              inspector's narrowest width they wrap there and never run under the buttons (#2839). */}
          <View testID={`${testID()}-step-header`} class="gap-1.5">
            <View class="flex-row items-center gap-2">
              <Text testID={`${testID()}-counter`} class="flex-1 min-w-0 text-xs font-medium text-muted-foreground tabular-nums">
                {t("effects.walkthrough.stepOf", {
                  current: formatNumber(active().index + 1),
                  total: formatNumber(model().steps.length),
                })}
              </Text>
              <View class="flex-row items-center gap-1 shrink-0">
                <Button
                  testID={`${testID()}-prev`}
                  variant="outline"
                  size="xs"
                  disabled={!canStepPrev(activeIndex(), model().steps.length)}
                  accessibilityLabel={t("effects.walkthrough.prevStep")}
                  onPress={() => stepBy("prev")}
                >
                  <Icon name="chevron-left" class="size-3.5" />
                  {t("effects.walkthrough.prev")}
                </Button>
                <Button
                  testID={`${testID()}-next`}
                  variant="outline"
                  size="xs"
                  disabled={!canStepNext(activeIndex(), model().steps.length)}
                  accessibilityLabel={t("effects.walkthrough.nextStep")}
                  onPress={() => stepBy("next")}
                >
                  {t("effects.walkthrough.next")}
                  <Icon name="chevron-right" class="size-3.5" />
                </Button>
              </View>
            </View>
            <Each of={[active()]} key={(step) => `${step.index}:${step.status}:${step.kind}:${step.op}`}>
              {(step) => (
                <View testID={`${testID()}-badges`} class="flex-row flex-wrap items-center gap-1.5">
                  <Badge testID={`${testID()}-semantic`} variant="secondary">
                    {() => stepSemanticBadge(step())}
                  </Badge>
                  <Badge
                    testID={`${testID()}-status`}
                    variant={statusBadgeVariant(step().status)}
                    accessibilityLabel={statusLabel(step().status)}
                  >
                    {() => `${step().glyph} ${statusLabel(step().status)}`}
                  </Badge>
                </View>
              )}
            </Each>
          </View>

          <View testID={`${testID()}-summary`} accessibilityLiveRegion="polite" class="gap-1">
            <View class="flex-row items-start gap-2">
              <Text accessibilityElementsHidden class={cn("text-xs w-4 font-semibold", statusGlyphClass(active().status))}>
                {active().glyph}
              </Text>
              <Text testID={`${testID()}-step-text`} class="text-xs flex-1 min-w-0 text-foreground">
                {active().text}
              </Text>
            </View>
            <If when={active().failureText}>
              {(reason) => (
                <Text testID={`${testID()}-failure`} class="text-xs pl-6 text-destructive">
                  {reason()}
                </Text>
              )}
            </If>
          </View>
        </View>
      </Tabs>

      <Each of={model().steps} key={(step) => step.index}>
        {(step) => (
          <If when={activeIndex() === step().index}>
            <View testID={`${testID()}-stage`} class="w-full">
              <If when={step().shot}>
                {(shotId) => (
                  <EffectShot
                    id={shotId()}
                    step={step().index}
                    testID={`${testID()}-shot-${step().index}`}
                  />
                )}
              </If>
              <If when={step().status !== "unrun" && step().shot === undefined}>
                <View testID={`${testID()}-no-shot`} class="flex-row flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
                  <If when={noScreenRecording()} else={<Text class="text-xs text-muted-foreground">{t("effects.preview.noShot")}</Text>}>
                    <Text class="text-xs flex-1 min-w-40 text-muted-foreground">{t("effects.preview.noShotScreenRecording")}</Text>
                    <Button
                      testID={`${testID()}-allow-screen`}
                      variant="outline"
                      size="sm"
                      onPress={() => void requestComputerAccess("screenRecording").catch(() => {})}
                    >
                      {t("effects.settings.access.open")}
                    </Button>
                  </If>
                </View>
              </If>
              <If when={step().status === "unrun"}>
                <View testID={`${testID()}-unrun`} class="rounded-md border border-border bg-muted/20 px-3 py-2">
                  <Text class="text-xs text-muted-foreground">{t("effects.walkthrough.unrunNotice")}</Text>
                </View>
              </If>
            </View>
          </If>
        )}
      </Each>
    </Card>
  );
}
