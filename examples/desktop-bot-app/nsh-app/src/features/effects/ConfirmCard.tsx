import { cleanup, effect, signal, Text, untracked, View, type ViewRef } from "nsh";
import { formatDate, formatNumber, t, tCount } from "../../i18n.ts";
import type { CardItem, CardSubject, EffectRunView, WatchSubject } from "../../../../src/host/conversation/view.ts";
import {
  cancelCard, claimApprovalFocus, decideCard, detailsShown, hostReady, requestComputerAccess, setDetailsShown, showEffectsPreview,
} from "../../store.ts";
import { createCommand } from "../conversation/command.ts";
import {
  browserStepText, cardErrorText, cardTitle, conditionText, desktopStepText, deviceDenied, everyText, expiresText,
  failureCodeText, needsPermission, phaseGlyph, phaseText, sourceText, startText, stepText, windowText,
} from "./copy.ts";
import { Button, Card, Collapsible, CollapsibleTrigger } from "../../ui/index.ts";

/**
 * A confirmation card in the transcript (DESIGN.md §26, ADR-058 D1, D2): everything the card would run, in words, then
 * the Bot's own note, the card's phase, and Decline / Confirm while it waits, Stop while it runs, the steps once it ran.
 * K8's `confirmed` is the one authority of the owner's yes: these buttons are the only way to give it.
 */
export function ConfirmCard(props: { item: () => CardItem }) {
  const item = props.item;
  const testID = () => `conv-card-${item().id}`;
  const command = createCommand(cardErrorText);
  const pressed = signal<"confirm" | "reject" | "stop" | "access" | null>(null);
  const run = (which: "confirm" | "reject" | "stop" | "access", work: () => Promise<unknown>) => {
    pressed.set(which);
    void command.run(work).finally(() => pressed.set(null));
  };
  const pending = () => item().phase === "pending";
  const stoppable = () => item().phase === "starting" || item().phase === "queued" || item().phase === "running";

  let declineButton: ViewRef | undefined;
  cleanup(() => {
    declineButton = undefined;
  });
  // Decline takes the focus once per card, so a held Return can only decline (DESIGN.md §19).
  effect(() => {
    const id = item().id;
    if (!pending()) return;
    untracked(() => {
      if (claimApprovalFocus(`card:${id}`)) declineButton?.focus();
    });
  });

  return (
    <Card size="sm" testID={testID()} class="max-w-xl gap-2.5">
      <View role="group" accessibilityLabel={cardTitle(item().subject)} class="gap-2.5">
        <View class="flex-row items-center gap-2">
          <View accessibilityElementsHidden class="w-4 items-center">
            <Text class={`text-sm font-bold ${pending() ? "text-warning" : "text-muted-foreground"}`}>{phaseGlyph(item())}</Text>
          </View>
          <Text testID={`${testID()}-title`} role="header" accessibilityLevel={2} class="flex-1 min-w-0 text-sm font-semibold text-foreground">
            {cardTitle(item().subject)}
          </Text>
        </View>
        <Subject subject={item().subject} testID={testID()} />
        <If when={item().summary.trim() !== ""}>
          <View testID={`${testID()}-note`} class="gap-0.5 border-l-2 border-border pl-3">
            <Text class="text-xs text-muted-foreground">{t("effects.card.botNote")}</Text>
            <Text class="text-sm text-foreground">{item().summary}</Text>
          </View>
        </If>
        <If when={item().run}>{(result) => <RunSteps run={result()} subject={item().subject} testID={testID()} />}</If>
        <View accessibilityLiveRegion="polite" class="gap-0.5">
          <Text testID={`${testID()}-phase`} class="text-xs text-muted-foreground">
            {`${phaseGlyph(item())} ${phaseText(item())}`}
          </Text>
          <If when={pending()}>
            <Text testID={`${testID()}-expires`} class="text-xs text-muted-foreground">{expiresText(item().expiresAt)}</Text>
          </If>
          <If when={item().phase === "unknown" || (item().phase === "running" && item().subject.kind !== "watch")}>
            <Text class="text-xs text-muted-foreground">{t("effects.card.mayHaveRun")}</Text>
          </If>
          <If when={deviceDenied(item())}>
            <Text testID={`${testID()}-device-denied`} class="text-xs text-warning font-medium">{t("effects.card.deviceDenied")}</Text>
          </If>
          <If when={needsPermission(item())}>
            <View testID={`${testID()}-needs-permission`} class="mt-1 flex-row flex-wrap items-center gap-2">
              <Text class="text-xs flex-1 min-w-40 text-warning font-medium">{t("effects.card.needsPermission")}</Text>
              <Button
                testID={`${testID()}-open-access`}
                variant="outline"
                size="sm"
                loading={pressed() === "access"}
                disabled={pressed() !== null}
                onPress={() => run("access", () => requestComputerAccess("accessibility"))}
              >
                {t("effects.card.openSystemSettings")}
              </Button>
            </View>
          </If>
          <If when={item().run?.previewUnavailable}>
            <Text class="text-xs text-muted-foreground">{t("effects.card.previewUnavailable")}</Text>
          </If>
        </View>
        <If when={item().error}>
          {(error) => (
            <Collapsible
              open={detailsShown(`card:${item().id}`)}
              class="gap-1"
              trigger={<CollapsibleTrigger testID={`${testID()}-details`} open={detailsShown(`card:${item().id}`)} onOpenChange={(open) => setDetailsShown(`card:${item().id}`, open)}>{t("conversation.technicalDetails")}</CollapsibleTrigger>}
            >
              <View class="gap-1 pl-6">
              <View selectable>
                <Text class="text-xs font-mono text-foreground">{error()}</Text>
              </View>
              </View>
            </Collapsible>
          )}
        </If>
        <If when={command.error()}>
          {(message) => (
            <View testID={`${testID()}-error`} role="alert">
              <Text class="text-xs text-destructive">{message()}</Text>
            </View>
          )}
        </If>
        <If when={pending()}>
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Button
              testID={`${testID()}-reject`}
              variant="secondary"
              loading={pressed() === "reject"}
              disabled={pressed() !== null || !hostReady()}
              ref={(node) => {
                declineButton = node;
              }}
              onPress={() => run("reject", () => decideCard(item().id, "rejected"))}
            >
              {t("effects.card.decline")}
            </Button>
            <Button
              testID={`${testID()}-confirm`}
              loading={pressed() === "confirm"}
              disabled={pressed() !== null || !hostReady()}
              onPress={() => run("confirm", () => decideCard(item().id, "confirmed"))}
            >
              {t("effects.card.confirm")}
            </Button>
          </View>
        </If>
        <If when={stoppable()}>
          <View class="flex-row flex-wrap items-center justify-end gap-2">
            <Button
              testID={`${testID()}-stop`}
              variant="outline"
              size="sm"
              accessibilityHint={t("effects.card.stopHint")}
              loading={pressed() === "stop"}
              disabled={pressed() !== null || !hostReady()}
              onPress={() => run("stop", () => cancelCard(item().id))}
            >
              {t("effects.card.stop")}
            </Button>
          </View>
        </If>
        <If when={item().run !== undefined && (item().subject.kind === "browser" || item().subject.kind === "desktop")}>
          <View class="flex-row">
            <Button testID={`${testID()}-preview`} variant="link" size="sm" onPress={showEffectsPreview}>
              {t("effects.card.showPreview")}
            </Button>
          </View>
        </If>
      </View>
    </Card>
  );
}

/** The subject in words: what the card would do, from the Host's parsed draft. */
function Subject(props: { subject: CardSubject; testID: string }) {
  return (
    <View testID={`${props.testID}-subject`} class="gap-2">
      <If when={props.subject.kind === "browser" ? props.subject : undefined}>
        {(subject) => (
          <View class="gap-2">
            <View class="gap-0.5">
              <Text class="text-xs text-muted-foreground">{t("effects.card.sites")}</Text>
              <Each of={subject().draft.origins} key={(origin) => origin}>
                {(origin) => (
                  <View selectable>
                    <Text class="text-sm font-semibold text-foreground">{origin()}</Text>
                  </View>
                )}
              </Each>
              <Text class="text-xs text-muted-foreground">{t("effects.card.sitesOnly")}</Text>
            </View>
            <Text class="text-xs text-muted-foreground">{startText("browser", subject().draft.basedOn)}</Text>
            <Steps lines={subject().draft.steps.map((step) => browserStepText(step, subject().targets))} testID={props.testID} />
            <Text class="text-xs text-muted-foreground">{t("effects.card.sharedSignIn")}</Text>
          </View>
        )}
      </If>
      <If when={props.subject.kind === "desktop" ? props.subject : undefined}>
        {(subject) => (
          <View class="gap-2">
            <Text testID={`${props.testID}-as-you`} class="text-sm text-warning font-medium">
              {t("effects.card.asYou", { app: subject().draft.app })}
            </Text>
            <Text class="text-xs text-muted-foreground">{startText("desktop", subject().draft.basedOn)}</Text>
            <Steps lines={subject().draft.steps.map((step) => desktopStepText(step, subject().draft.app, subject().targets))} testID={props.testID} />
          </View>
        )}
      </If>
      <If when={props.subject.kind === "watch" ? props.subject : undefined}>
        {(subject) => <WatchFacts subject={subject()} testID={props.testID} />}
      </If>
      <If when={props.subject.kind === "secret" ? props.subject : undefined}>
        {(subject) => <Text class="text-sm text-foreground">{t("effects.card.secret", { name: subject().name })}</Text>}
      </If>
      <If when={props.subject.kind === "other" ? props.subject : undefined}>
        {(subject) => (
          <View selectable>
            <Text class="text-xs font-mono text-foreground">{JSON.stringify(subject().draft, null, 2)}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** The draft's steps, numbered. Typed text and element refs stay selectable. */
function Steps(props: { lines: readonly string[]; testID: string }) {
  return (
    <View testID={`${props.testID}-steps`} role="list" accessibilityLabel={t("effects.card.steps")} class="gap-1" selectable>
      <Each of={props.lines} key="index">
        {(line, index) => (
          <View class="flex-row gap-2">
            <Text class="text-xs w-5 text-right text-muted-foreground tabular-nums">{`${formatNumber(index() + 1)}.`}</Text>
            <Text class="flex-1 min-w-0 text-sm text-foreground">{line()}</Text>
          </View>
        )}
      </Each>
    </View>
  );
}

/** A watch change (ADR-059 D9): its configuration, and for a create or update the dry run, the usage and D10's words. */
function WatchFacts(props: { subject: WatchSubject; testID: string }) {
  const facts = () => ([
    [t("effects.watch.label.title"), props.subject.config.title],
    [t("effects.watch.label.source"), sourceText(props.subject)],
    [t("effects.watch.label.condition"), conditionText(props.subject)],
    [t("effects.watch.label.checks"), everyText(props.subject)],
    [t("effects.watch.label.when"), windowText(props.subject)],
    [t("effects.watch.label.sustain"), formatNumber(props.subject.config.sustain)],
    [t("effects.watch.label.cooldown"), props.subject.config.cooldown],
  ] as const).filter((fact): fact is readonly [string, string] => fact[1] !== undefined);
  const percent = (share: number) => formatNumber(share, { style: "percent", maximumFractionDigits: 1 });
  return (
    <View testID={`${props.testID}-watch`} class="gap-2">
      <View class="gap-1">
        <Each of={facts()} key="index">
          {(fact) => (
            <View class="flex-row gap-3" accessible accessibilityLabel={t("common.fact", { label: fact()[0], value: fact()[1] })}>
              <Text class="text-xs basis-1/3 min-w-0 text-muted-foreground">{fact()[0]}</Text>
              <Text class="text-xs flex-1 min-w-0 text-foreground">{fact()[1]}</Text>
            </View>
          )}
        </Each>
      </View>
      <If when={props.subject.preview && "value" in props.subject.preview ? props.subject.preview : undefined}>
        {(preview) => (
          <View class="gap-1">
            <Text class="text-xs text-foreground">
              {t("effects.watch.now", { value: formatNumber(preview().value), at: formatDate(preview().asOf) })}
            </Text>
            <Text class="text-xs text-foreground">{t(preview().satisfied ? "effects.watch.holdsNow" : "effects.watch.notNow")}</Text>
            <If when={preview().nextCheckAt}>
              {(next) => <Text class="text-xs text-muted-foreground">{t("watch.nextCheck", { at: formatDate(next()) })}</Text>}
            </If>
            <Text class="text-xs text-muted-foreground">
              {t("watch.usage.projected", {
                checks: formatNumber(preview().usage.checksPerDay),
                writes: formatNumber(preview().usage.rowWritesPerDay),
                share: percent(Math.max(preview().usage.share.durableObjectRowWrites, preview().usage.share.durableObjectRequests)),
              })}
            </Text>
            <If when={preview().usage.warn}>
              <Text class="text-xs text-warning">{t("watch.usage.warn")}</Text>
            </If>
            <Text class="text-xs text-muted-foreground">{t("watch.disclaimer")}</Text>
          </View>
        )}
      </If>
      <If when={props.subject.preview && "pushPath" in props.subject.preview ? props.subject.preview : undefined}>
        {(preview) => (
          <View class="gap-1">
            <Text class="text-xs text-foreground">
              {t("effects.watch.pushEndpoint", { vendor: preview().vendor, path: preview().pushPath })}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {tCount("watch.usage.pushWatches", preview().usage.pushWatchCount)}
            </Text>
            <Text class="text-xs text-muted-foreground">{t("watch.pushDisclaimer")}</Text>
            <Text class="text-xs text-muted-foreground">{t("watch.disclaimer")}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** A settled run's steps: `✓` done, `✕` stopped here with the reason, `○` not run. */
function RunSteps(props: { run: EffectRunView; subject: CardSubject; testID: string }) {
  const total = () => (props.subject.kind === "browser" || props.subject.kind === "desktop" ? props.subject.draft.steps.length : props.run.steps.length);
  const rows = () =>
    Array.from({ length: total() }, (_, index) => {
      const logged = props.run.steps.find((step) => step.index === index);
      const glyph = logged === undefined ? "○" : logged.ok ? "✓" : "✕";
      const words = stepText(props.subject, index, logged?.op ?? "");
      const why = logged?.code === undefined ? "" : ` · ${failureCodeText(logged.code)}`;
      return { glyph, text: `${words}${why}`, label: t(logged === undefined ? "effects.run.notRun" : logged.ok ? "effects.run.done" : "effects.run.failed", { step: words }) };
    });
  return (
    <View testID={`${props.testID}-run`} role="list" accessibilityLabel={t("effects.card.steps")} class="gap-1">
      <Each of={rows()} key="index">
        {(row) => (
          <View accessible accessibilityLabel={row().label} class="flex-row gap-2">
            <Text accessibilityElementsHidden class="text-xs w-5 text-right text-muted-foreground">{row().glyph}</Text>
            <Text class="text-xs flex-1 min-w-0 text-foreground">{row().text}</Text>
          </View>
        )}
      </Each>
      <If when={props.run.outcome !== "completed" && props.run.steps.length === 0}>
        <Text class="text-xs text-muted-foreground">{failureCodeText(props.run.outcome as Exclude<EffectRunView["outcome"], "completed">)}</Text>
      </If>
    </View>
  );
}
