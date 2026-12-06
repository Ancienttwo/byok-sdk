import { formatDate, formatNumber, t } from "../../i18n.ts";
import { cleanup, platform, signal, Text, View } from "nsh";
import type { BotMemory } from "../../../../src/host/conversation/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { botMemory, openBotMemory, reloadBotMemory } from "../../store.ts";
import { SheetSection } from "./SheetSection.tsx";
import { Button, Card, Icon, Progress, Spinner, Switch } from "../../ui/index.ts";

type MemoryRead =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "ready"; readonly memory: BotMemory };

/** The store's `bot.memory` read as seen by `botId`: another Bot's last value still loads for this one. */
function memoryRead(botId: string): MemoryRead {
  const value = botMemory();
  const ready: MemoryRead | undefined = value !== undefined && value.botId === botId ? { state: "ready", memory: value.memory } : undefined;
  if (botMemory.loading()) {
    return ready ?? { state: "loading" };
  }
  const error = botMemory.error();
  if (error !== undefined) {
    return { state: "failed", message: bridgeErrorText(error) };
  }
  return ready ?? { state: "loading" };
}

/** Bytes as B below one KiB, else KiB with at most one decimal. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return t("memory.bytes", { size: formatNumber(bytes) });
  return t("memory.kib", { size: formatNumber(bytes / 1024, { maximumFractionDigits: 1 }) });
}

const overLimitText = (resident: NonNullable<BotMemory["resident"]>) =>
  t("memory.overLimit", { limit: formatBytes(resident.limitBytes), used: t("memory.bytes", { size: formatNumber(resident.byteCount) }) });

function residentText(resident: BotMemory["resident"]): string {
  return resident === null
    ? t("common.unavailable")
    : t("memory.position", { used: formatBytes(resident.byteCount), limit: formatBytes(resident.limitBytes) });
}

function notesText(notes: BotMemory["notes"]): string {
  return notes === null
    ? t("common.unavailable")
    : t("memory.fileCount", { count: formatNumber(notes.count), size: formatBytes(notes.bytes) });
}

function lastDreamText(dream: BotMemory["lastDream"]): string {
  if (dream === null) return t("memory.noDream");
  const outcome = t(`memory.outcome.${dream.outcome}`);
  const status = dream.reason === undefined
    ? outcome
    : t("memory.dreamReason", { status: outcome, reason: t(`memory.reason.${dream.reason}`) });
  const summary = t("memory.dream", { status, at: formatDate(dream.at) });
  return dream.template === undefined
    ? summary
    : t(dream.fallback ? "memory.dreamFallback" : "memory.dreamModel", { dream: summary, model: dream.template });
}

/** The file manager's own name for "show it there": Finder on macOS, File Explorer on Windows. */
function revealLabel(): string {
  if (platform.os === "macos") return t("memory.showInFinder");
  return t(platform.os === "windows" ? "memory.showInExplorer" : "memory.showInFolder");
}

/**
 * Open MEMORY.md and Show in Finder (#2704). The shell asks the Host for the path, so the app names only the Bot; the
 * system opens the file in the owner's own editor, where they change it.
 */
function MemoryFileActions(props: { botId: string }) {
  const failure = signal<{ readonly error: unknown } | null>(null);
  const running = signal(false);
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });
  const run = async (reveal: boolean) => {
    if (running()) return;
    failure.set(null);
    running.set(true);
    try {
      await openBotMemory(props.botId, reveal);
    } catch (error) {
      if (mounted) failure.set({ error });
    } finally {
      if (mounted) running.set(false);
    }
  };
  return (
    <View class="gap-2 px-3 pb-3">
      <View class="flex-row flex-wrap items-center gap-2">
        <Button testID="conv-memory-open" variant="outline" size="sm" disabled={running()} onPress={() => void run(false)}>
          <Icon name="file-text" />
          {t("memory.open")}
        </Button>
        <Button testID="conv-memory-reveal" variant="ghost" size="sm" disabled={running()} onPress={() => void run(true)}>
          <Icon name="folder-open" />
          {revealLabel()}
        </Button>
      </View>
      <If when={failure()}>
        {(current) => (
          <View role="alert" testID="conv-memory-open-error">
            <Text class="text-xs text-destructive">{t("memory.openFailed", { error: bridgeErrorText(current().error) })}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** One label and value row of a grouped section. */
function Row(props: { label: string; value: string; testID: string }) {
  return (
    <View class="min-h-11 px-3 py-1.5 flex-row items-center gap-3">
      <Text class="text-sm text-muted-foreground basis-1/3 min-w-0">{props.label}</Text>
      <Text testID={props.testID} class="text-sm text-foreground flex-1 min-w-0">
        {props.value}
      </Text>
    </View>
  );
}

/** `MEMORY.md` against its limit: the bar, the sizes in words, and what crossing the limit does. */
function Resident(props: { resident: NonNullable<BotMemory["resident"]> }) {
  const percent = () => {
    const { byteCount, limitBytes } = props.resident;
    return limitBytes > 0 ? Math.min(100, (byteCount / limitBytes) * 100) : 100;
  };
  return (
    <View class="gap-2 p-3">
      <Progress testID="conv-memory-resident" label={t("memory.file")} value={percent()} valueText={residentText(props.resident)} />
      <If when={props.resident.overLimit}>
        <View role="alert" testID="conv-memory-over-limit">
          <Text class="text-xs text-destructive">{overLimitText(props.resident)}</Text>
        </View>
      </If>
      <Text class="text-xs text-muted-foreground">{t("memory.residentHint", { limit: formatBytes(props.resident.limitBytes) })}</Text>
    </View>
  );
}

/**
 * The Memory tab of the Bot sheet: `MEMORY.md` against its limit with Open and Show in Finder, the notes, the last and
 * next dream, and the dreaming switch, which the sheet saves with the profile. A Bot being created has no home yet, so it shows only the switch.
 */
export function BotMemoryPanel(props: {
  botId: string;
  creating: boolean;
  dreaming: boolean;
  disabled: boolean;
  onDreamingChange: (dreaming: boolean) => void;
  onDreamingSettings: () => void;
}) {
  const read = (): MemoryRead | undefined => (props.creating ? undefined : memoryRead(props.botId));
  const ready = () => {
    const current = read();
    return current?.state === "ready" ? current.memory : undefined;
  };
  const failure = () => {
    const current = read();
    return current?.state === "failed" ? current.message : null;
  };
  return (
    <View testID="conv-memory" class="gap-4">
      <If when={failure()}>
        <View role="alert" testID="conv-memory-error" class="flex-row items-center gap-3">
          <Text class="text-sm text-destructive flex-1">{t("memory.error", { error: failure() ?? "" })}</Text>
          <Button testID="conv-memory-retry" variant="outline" size="sm" onPress={reloadBotMemory}>
            {t("common.retry")}
          </Button>
        </View>
      </If>
      <If when={read()?.state === "loading"}>
        <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
          <Spinner />
          <Text class="text-sm text-muted-foreground">{t("memory.loading")}</Text>
        </View>
      </If>
      <If when={props.creating}>
        <SheetSection title={t("memory.alwaysRemembered")}>
          <Card size="xs">
            <Text testID="conv-memory-new" class="text-sm text-muted-foreground">{t("memory.newBot")}</Text>
          </Card>
        </SheetSection>
      </If>
      <If when={ready()}>
        {(memory) => (
          <View class="gap-4">
            <SheetSection title={t("memory.alwaysRemembered")}>
              <Card size="xs" class="p-0">
                <If
                  when={memory().resident}
                  else={<Row testID="conv-memory-resident" label={t("memory.file")} value={t("common.unavailable")} />}
                >
                  {(resident) => (
                    <View>
                      <Resident resident={resident()} />
                      <MemoryFileActions botId={props.botId} />
                    </View>
                  )}
                </If>
              </Card>
            </SheetSection>
            <SheetSection title={t("memory.notes")}>
              <Card size="xs" class="p-0">
                <Row testID="conv-memory-notes" label={t("memory.notesFolder")} value={notesText(memory().notes)} />
              </Card>
              <Text class="text-xs px-1 text-muted-foreground">{t("memory.notesHint")}</Text>
            </SheetSection>
          </View>
        )}
      </If>
      <SheetSection title={t("memory.dreamingSection")}>
        <Card size="xs" class="p-0">
          <If when={ready()}>
            {(memory) => (
              <View>
                <Row testID="conv-memory-last-dream" label={t("memory.lastDream")} value={lastDreamText(memory().lastDream)} />
                <Row
                  testID="conv-memory-next-dream"
                  label={t("memory.nextDream")}
                  value={memory().nextDream === null ? t("memory.noDreamSlot") : formatDate(memory().nextDream ?? 0)}
                />
                <If when={memory().nextDream !== null}>
                  <Text testID="conv-memory-next-dream-hint" class="px-3 pb-1.5 text-xs text-muted-foreground">
                    {t("memory.nextDreamHint")}
                  </Text>
                </If>
              </View>
            )}
          </If>
          <View class="gap-1 px-3 py-2.5">
            <Switch
              testID="conv-memory-dreaming"
              label={t("memory.dreaming")}
              checked={props.dreaming}
              disabled={props.disabled}
              onChange={props.onDreamingChange}
            />
            <Text class="text-xs text-muted-foreground">{t("memory.dreamingHint")}</Text>
          </View>
        </Card>
        <View class="px-1 flex-row flex-wrap items-center gap-1">
          <Text class="text-xs text-muted-foreground">{t("memory.dreamingAbout")}</Text>
          <Button testID="conv-memory-dreaming-settings" variant="link" size="sm" onPress={props.onDreamingSettings}>
            {t("memory.dreamingSettings")}
          </Button>
        </View>
      </SheetSection>
    </View>
  );
}

/**
 * The Threads tab's memory line (DESIGN.md §23): shown only while the Bot's MEMORY.md is over its limit, since its
 * tasks then fail before they start. The rest of the memory is Edit Bot › Memory's.
 */
export function MemoryOverLimitAlert(props: { botId: string }) {
  const over = () => {
    const current = memoryRead(props.botId);
    return current.state === "ready" && current.memory.resident?.overLimit === true ? current.memory.resident : null;
  };
  return (
    <If when={over()}>
      {(resident) => (
        <View testID="threads-memory-over-limit" role="alert">
          <Text class="text-xs text-destructive">{t("memory.summaryOverLimit", { resident: residentText(resident()) })}</Text>
        </View>
      )}
    </If>
  );
}
