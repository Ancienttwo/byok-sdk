import { cleanup, effect, Scroll, Text, untracked, View, type ViewRef } from "nsh";
import type { ArtifactItem, LibraryThread, ThreadView } from "../../../../src/host/conversation/view.ts";
import { formatNumber, t } from "../../i18n.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  botLibrary,
  claimArtifactFocus,
  openArtifact,
  reloadBotLibrary,
  type ArtifactPlace,
  type DetailItem,
} from "../../store.ts";
import { Button, captionTextClass, cx, focusRingClass, Icon, MOTION_CLASSES, Spinner, Surface } from "../../ui/index.ts";
import { reportCard } from "../conversation/reports/model.ts";
import { componentName, frameOf, panelTabs, type PanelTab } from "../conversation/widgets/catalog.ts";
import { threadName } from "./copy.ts";

/** What a tile shows of an artifact, and the detail panel's tab that opens it. */
interface Tile {
  readonly title: string;
  readonly kind: string;
  readonly tab: PanelTab;
  /** A report the Host placed without an envelope cannot be opened (ADR-056 D5). */
  readonly disabled: boolean;
}

function tileOf(item: ArtifactItem | DetailItem): Tile {
  if (item.kind === "report") {
    const card = reportCard(item);
    return { title: card.title, kind: t("artifacts.report"), tab: "report", disabled: card.state === "unavailable" };
  }
  return { title: frameOf(item).title, kind: componentName(item.component), tab: panelTabs(item)[0]!, disabled: false };
}

/**
 * One artifact (DESIGN.md §29): a pressable tile of fixed size with the kind glyph, the title on up to two lines and the
 * kind. Pressing it opens the artifact's detail panel; the tile takes the focus back when that panel closes.
 */
function ArtifactTile(props: { item: ArtifactItem | DetailItem; botId: string; threadId: string; place: ArtifactPlace }) {
  const tile = () => tileOf(props.item);
  let node: ViewRef | undefined;
  cleanup(() => {
    node = undefined;
  });
  const view = (
    <View
      testID={`artifact-${props.place}-${props.item.key}`}
      accessible
      role="button"
      focusable={!tile().disabled}
      accessibilityLabel={t("artifacts.open", { kind: tile().kind, title: tile().title })}
      accessibilityState={{ disabled: tile().disabled }}
      ref={(next) => {
        node = next;
      }}
      onPress={() => {
        if (tile().disabled) return;
        openArtifact({ botId: props.botId, threadId: props.threadId, key: props.item.key, tab: tile().tab }, props.place);
      }}
      class={cx("w-32 shrink-0 active:opacity-80", MOTION_CLASSES.interactiveColor, focusRingClass(), tile().disabled && "opacity-60")}
    >
      <Surface class="h-20 px-2.5 py-2 gap-1 hover:bg-accent">
        <Icon name={props.item.kind === "report" ? "report" : "widget"} size="sm" class="text-muted-foreground" />
        <Text class="text-sm font-medium text-foreground line-clamp-2">
          {tile().title}
        </Text>
        <Text class={cx(captionTextClass(), "text-muted-foreground truncate")}>{tile().kind}</Text>
      </Surface>
    </View>
  );
  effect(() => {
    if (claimArtifactFocus(props.place, props.item.key)) untracked(() => node?.focus());
  });
  return view;
}

function SectionHeader(props: { text: string }) {
  return (
    <Text role="header" accessibilityLevel={3} class={cx(captionTextClass(), "font-semibold text-muted-foreground")}>
      {props.text}
    </Text>
  );
}

/**
 * The Threads tab's carousel (DESIGN.md §29): the shown thread's artifacts, newest first, in one row that scrolls
 * sideways. The Host lists their keys; the items are the thread's own. Not drawn while the thread has none.
 */
export function ArtifactCarousel(props: { thread: ThreadView }) {
  const items = () =>
    props.thread.artifacts.flatMap((key) => {
      const item = props.thread.items.find((candidate): candidate is DetailItem => (candidate.kind === "widget" || candidate.kind === "report") && candidate.key === key);
      return item === undefined ? [] : [item];
    });
  return (
    <If when={items().length > 0}>
      <View testID="artifact-carousel" role="region" accessibilityLabel={t("artifacts.carousel")} class="gap-2">
        <SectionHeader text={t("artifacts.title", { count: formatNumber(items().length) })} />
        <Scroll horizontal>
          <View class="flex-row gap-2">
          <Each of={items()} key={(item) => item.key}>
            {(item) => <ArtifactTile item={item()} botId={props.thread.botId} threadId={props.thread.threadId} place="carousel" />}
          </Each>
          </View>
        </Scroll>
      </View>
    </If>
  );
}

type LibraryRead =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly message: string }
  | { readonly state: "ready"; readonly threads: readonly LibraryThread[] };

/** The store's `bot.library` read as seen by `botId`: another Bot's last value still loads for this one. */
function libraryRead(botId: string): LibraryRead {
  const value = botLibrary();
  const ready: LibraryRead | undefined = value !== undefined && value.botId === botId ? { state: "ready", threads: value.library.threads } : undefined;
  if (botLibrary.loading()) return ready ?? { state: "loading" };
  const error = botLibrary.error();
  if (error !== undefined) return { state: "failed", message: bridgeErrorText(error) };
  return ready ?? { state: "loading" };
}

/**
 * Profile's Library (DESIGN.md §29): the Bot's artifacts by thread, the thread with the newest first, each thread's
 * artifacts newest first. Pressing an artifact of another thread opens that thread, then the artifact.
 */
export function LibrarySection(props: { botId: string }) {
  const read = () => libraryRead(props.botId);
  return (
    <View testID="inspector-library" class="gap-3">
      <SectionHeader text={t("shell.profile.library")} />
      <If when={read().state === "loading"}>
        <Spinner size="sm" label={t("artifacts.loading")} />
      </If>
      <If when={read().state === "failed" ? (read() as Extract<LibraryRead, { state: "failed" }>) : null}>
        {(failed) => (
          <View class="gap-1.5 items-start">
            <Text class={cx(captionTextClass(), "text-muted-foreground")}>{failed().message}</Text>
            <Button testID="inspector-library-retry" variant="outline" size="sm" onPress={reloadBotLibrary}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={read().state === "ready" ? (read() as Extract<LibraryRead, { state: "ready" }>).threads : null}>
        {(threads) => (
          <If
            when={threads().length > 0}
            else={<Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("artifacts.libraryEmpty")}</Text>}
          >
            <Each of={threads()} key={(thread) => thread.threadId}>
              {(thread) => (
                <View testID={`library-thread-${thread().threadId}`} class="gap-1.5">
                  <Text role="header" accessibilityLevel={4} class="text-sm font-medium text-foreground truncate">
                    {threadName(thread())}
                  </Text>
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={thread().artifacts} key={(item) => item.key}>
                      {(item) => <ArtifactTile item={item()} botId={props.botId} threadId={thread().threadId} place="library" />}
                    </Each>
                  </View>
                </View>
              )}
            </Each>
          </If>
        )}
      </If>
    </View>
  );
}
