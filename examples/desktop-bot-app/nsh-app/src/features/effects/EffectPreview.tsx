import { Scroll, Text, View } from "nsh";
import { formatDate, t } from "../../i18n.ts";
import type { EffectPreviewRecord, EffectsSessionView } from "../../../../src/host/effects/types.ts";
import { closeEffectsSession, computerAccess, effectsView, hostReady, requestComputerAccess, focusThread } from "../../store.ts";
import { createCommand } from "../conversation/command.ts";
import { Button } from "../../ui/index.ts";
import { EffectShot } from "./EffectShot.tsx";

/**
 * Preview with no widget or report open (DESIGN.md §26, ADR-058 D6): what the thread in focus (the right panel's
 * thread, else the Bot's `main`) did in the browser or on the
 * computer, newest first, each with its screenshot, and the sessions that serve this Bot with Close. Nothing is embedded
 * or streamed: the screenshots are the runner's canonical PNGs.
 */
export function EffectPreview(props: { emptyText: string }) {
  const thread = () => focusThread();
  const records = () => {
    const id = thread()?.threadId;
    return id === undefined ? [] : [...(effectsView()?.threadPreviews[id] ?? [])].reverse();
  };
  const browser = () => {
    const botId = thread()?.botId;
    return botId === undefined ? undefined : effectsView()?.browserSessions[botId];
  };
  const desktop = () => effectsView()?.desktopSession ?? undefined;
  const nothing = () => records().length === 0 && browser() === undefined && desktop() === undefined;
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
          <Each of={records()} key={(record) => record.id}>
            {(record) => <PreviewRecord record={record()} />}
          </Each>
        </View>
      </If>
    </Scroll>
  );
}

/** One browser or computer action of the thread: where, whether it worked, when, and its screenshot. */
function PreviewRecord(props: { record: EffectPreviewRecord }) {
  const testID = () => `effects-preview-${props.record.id}`;
  const title = () =>
    props.record.target === undefined
      ? t(`effects.preview.kind.${props.record.kind}`)
      : t(`effects.preview.on.${props.record.kind}`, { target: props.record.target });
  return (
    <View testID={testID()} class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <Text accessibilityElementsHidden class={`text-xs font-bold ${props.record.ok ? "text-success" : "text-destructive"}`}>
          {props.record.ok ? "✓" : "✕"}
        </Text>
        <Text class="flex-1 min-w-0 text-sm text-foreground">{title()}</Text>
        <Text class="text-xs text-muted-foreground">{formatDate(props.record.at)}</Text>
      </View>
      <If when={!props.record.ok}>
        <Text testID={`${testID()}-failed`} class="text-xs text-muted-foreground">{t("effects.preview.failed")}</Text>
      </If>
      <If when={props.record.shot}>
        {(shot) => <EffectShot id={shot()} label={t("effects.preview.shotOf", { what: title() })} testID={`${testID()}-shot`} />}
      </If>
      <If when={props.record.shot === undefined && props.record.kind === "desktop" && computerAccess()?.screenRecording === false}>
        <View testID={`${testID()}-no-shot`} class="flex-row flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
          <Text class="text-xs flex-1 min-w-40 text-muted-foreground">{t("effects.preview.noShotScreenRecording")}</Text>
          <Button
            testID={`${testID()}-allow-screen`}
            variant="outline"
            size="sm"
            onPress={() => void requestComputerAccess("screenRecording").catch(() => {})}
          >
            {t("effects.settings.access.open")}
          </Button>
        </View>
      </If>
    </View>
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
