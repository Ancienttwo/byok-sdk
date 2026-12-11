import { formatListTime, formatNumber, t, tCount } from "../../i18n.ts";
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  archiveRoom,
  botById,
  botName,
  hostReady,
  openRoomSheet,
  postToRoom,
  reloadRooms,
  roomRead,
  selectedRoomId,
  selectedRoomView,
} from "../../store.ts";
import type { RoomMessageView, RoomView } from "../../../../src/host/rooms/view.ts";
import { createCommand } from "../conversation/command.ts";
import { roomMentions, withMention, type RoomMember } from "./mentions.ts";
import { ColumnHeader } from "../shell/ColumnHeader.tsx";
import { SidebarToggle } from "../shell/SidebarToggle.tsx";
import { Badge, Button, DropdownMenu, DropdownMenuItem, Icon, InputGroup, InputGroupAddon, InputGroupTextarea, Spinner, showAlertDialog } from "../../ui/index.ts";
import { BotAvatar, Bubble, MarkdownView } from "../../components/index.ts";

const nameOf = (id: string) => botName(id) ?? id;

/**
 * One room in the centre (#2713): its header, announcement, messages and composer. The owner addresses members with
 * `@name` or `@all`; each addressed member gets a seat and may reply or pass. A post that names nobody is background.
 * Room posts are not thread messages (ADR-057 D1), so the Bots' threads and the inspector are not involved.
 */
export function RoomScreen() {
  const failure = () => {
    const error = roomRead.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="room-section" class="flex-1">
      <If when={selectedRoomView()}>{(view) => <RoomHeader view={view()} />}</If>
      <Scroll testID="room-scroll" class="flex-1" contentClass="p-6 gap-4 max-w-4xl w-full self-center">
        <If when={failure()}>
          <View role="alert" testID="room-view-error" class="flex-row items-center gap-3">
            <Text class="text-sm text-destructive flex-1">{t("rooms.unavailable", { error: failure() ?? "" })}</Text>
            <Button testID="room-view-retry" variant="outline" size="sm" onPress={reloadRooms}>
              {t("common.retry")}
            </Button>
          </View>
        </If>
        <If
          when={selectedRoomView()}
          else={
            <If when={failure() === null}>
              <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
                <Spinner />
                <Text class="text-sm text-muted-foreground">{hostReady() ? t("rooms.loading") : t("conversation.offline")}</Text>
              </View>
            </If>
          }
        >
          {(view) => (
            // Keyed by room: each room gets a fresh composer, so a draft never carries over.
            <Each of={[view().room.id]} key={(id) => id}>
              {() => (
                <View class="gap-4">
                  <RoomTranscript view={view()} />
                  <RoomComposer roomId={view().room.id} members={view().room.members} />
                </View>
              )}
            </Each>
          )}
        </If>
      </Scroll>
    </View>
  );
}

function RoomHeader(props: { view: RoomView }) {
  const archiving = createCommand();
  const archive = async () => {
    const answer = await showAlertDialog({
      title: t("rooms.confirmArchive"),
      description: t("rooms.confirmArchiveDetail", { name: props.view.room.name }),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("rooms.archive"), role: "destructive", id: "archive" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "archive") await archiving.run(() => archiveRoom(props.view.room.id));
  };
  return (
    <View class="shrink-0">
      <ColumnHeader testID="room-header" column="page" class="h-13 flex-row items-center justify-between gap-3 pl-2.5 pr-2.5">
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <SidebarToggle />
          <Text role="header" accessibilityLevel={1} class="min-w-0 shrink line-clamp-1 text-sm font-medium text-foreground">
            {props.view.room.name}
          </Text>
          <Badge
            variant="secondary"
            testID="room-header-members"
            accessibilityLabel={tCount("rooms.members", props.view.room.members.length)}
          >
            {formatNumber(props.view.room.members.length)}
          </Badge>
        </View>
        <DropdownMenu
          testID="room-more-menu"
          trigger={<Button variant="ghost" testID="room-more" size="icon-sm" accessibilityLabel={t("shell.moreActions")}><Icon name="ellipsis" /></Button>}
        >
          <DropdownMenuItem testID="room-edit" icon="pencil" onSelect={() => openRoomSheet({ mode: "edit", roomId: props.view.room.id })}>{t("rooms.edit")}</DropdownMenuItem>
          <DropdownMenuItem testID="room-archive" icon="archive" disabled={archiving.busy()} onSelect={() => void archive()} variant="destructive">{t("rooms.archive")}</DropdownMenuItem>
        </DropdownMenu>
      </ColumnHeader>
      <If when={archiving.error()}>
        <View role="alert" testID="room-archive-error" class="px-5 pb-2">
          <Text class="text-xs text-destructive">{archiving.error()}</Text>
        </View>
      </If>
    </View>
  );
}

function RoomTranscript(props: { view: RoomView }) {
  const replying = () => props.view.replying.map(nameOf);
  return (
    <View testID="room-transcript" class="gap-3">
      <If when={props.view.room.announcement}>
        {(text) => (
          <View testID="room-announcement" class="gap-0.5 px-1">
            <Text class="text-xs font-semibold text-muted-foreground">{t("rooms.announcement")}</Text>
            <Text class="text-sm text-foreground">{text()}</Text>
          </View>
        )}
      </If>
      <If when={props.view.earlier > 0}>
        <Text testID="room-earlier" class="text-xs px-1 text-muted-foreground">
          {tCount("rooms.earlier", props.view.earlier)}
        </Text>
      </If>
      <If when={props.view.messages.length > 0} else={<Text class="px-1 text-sm text-muted-foreground">{t("rooms.noMessages")}</Text>}>
        <View role="list" accessibilityLabel={t("rooms.messages")} class="gap-3">
          <Each of={props.view.messages} key={(message) => message.id}>
            {(message) => <RoomMessage message={message()} />}
          </Each>
        </View>
      </If>
      <View accessibilityLiveRegion="polite">
        <If when={replying().length > 0}>
          <View testID="room-replying" class="flex-row items-center gap-2 px-1">
            <Spinner />
            <Text class="text-xs text-muted-foreground">{t("rooms.replying", { bots: replying().join(", ") })}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

function RoomMessage(props: { message: RoomMessageView }) {
  const testID = () => `room-message-${props.message.id}`;
  return (
    <If
      when={props.message.from !== "user"}
      else={
        <View class="items-end gap-0.5">
          <Bubble testID={testID()} class="max-w-xl">
            {props.message.text}
          </Bubble>
          <Text class="text-xs text-muted-foreground">{formatListTime(props.message.at)}</Text>
        </View>
      }
    >
      <View testID={testID()} class="flex-row gap-2.5">
        <BotAvatar bot={botById(props.message.from) ?? { name: props.message.from }} testID={`${testID()}-avatar`} />
        <View class="flex-1 min-w-0 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="text-sm font-semibold text-foreground">{nameOf(props.message.from)}</Text>
            <Text class="text-xs text-muted-foreground">{formatListTime(props.message.at)}</Text>
            <If when={props.message.late}>
              <Badge variant="secondary" testID={`${testID()}-late`}>{t("rooms.late")}</Badge>
            </If>
          </View>
          <MarkdownView markdown={props.message.text} selectable />
        </View>
      </View>
    </If>
  );
}

/**
 * The room's message field: member chips add `@name`, Return sends, Shift-Return adds a line. The send keeps its action
 * id until it succeeds (`postToRoom`), so a retry of the same text adds no second post.
 */
function RoomComposer(props: { roomId: string; members: readonly string[] }) {
  const text = signal("");
  const command = createCommand();
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });
  const members = (): RoomMember[] => props.members.map((id) => ({ id, name: nameOf(id) }));
  const mentions = () => roomMentions(text(), members());
  const disabled = () => !hostReady() || selectedRoomId() !== props.roomId;
  const send = async () => {
    const sent = text();
    if (sent.trim() === "" || command.busy() || disabled()) return;
    if ((await command.run(() => postToRoom(props.roomId, sent, mentions()))) && mounted && text() === sent) text.set("");
  };
  const addressed = () => {
    const current = mentions();
    if (current === "all") return t("rooms.toAll");
    return current.length === 0 ? t("rooms.toNobody") : t("rooms.toSome", { bots: current.map(nameOf).join(", ") });
  };
  const keys = () => ({ send: shortcutLabel("enter"), newline: shortcutLabel("shift+enter") });
  return (
    <View class="gap-1.5">
      <View testID="room-mention-chips" class="flex-row flex-wrap gap-1.5 px-1">
        <Button testID="room-mention-all" variant="outline" size="sm" disabled={disabled()} onPress={() => text.set(withMention(text(), "all"))}>
          {t("rooms.mentionAll")}
        </Button>
        <Each of={members()} key={(member) => member.id}>
          {(member) => (
            <Button
              testID={`room-mention-${member().id}`}
              variant="outline"
              size="sm"
              disabled={disabled()}
              onPress={() => text.set(withMention(text(), member().name))}
            >
              {`@${member().name}`}
            </Button>
          )}
        </Each>
      </View>
      <InputGroup class="rounded-2xl" disabled={disabled()}>
        <InputGroupTextarea
          testID="room-composer-input"
          accessibilityLabel={t("rooms.message")}
          placeholder={hostReady() ? t("rooms.message") : t("conversation.hostOffline")}
          value={text()}
          disabled={disabled()}
          submitBehavior="submit"
          onChange={(e) => text.set(e.value)}
          onSubmit={() => void send()}
        />
        <InputGroupAddon>
          <Text testID="room-composer-hint" class="min-w-0 flex-1 text-xs text-muted-foreground line-clamp-2">
            {t("rooms.composerHint", { to: addressed(), ...keys() })}
          </Text>
          <Button
            testID="room-send"
            size="icon-sm"
            accessibilityLabel={t("conversation.send")}
            accessibilityHint={keys().send}
            loading={command.busy()}
            disabled={disabled() || text().trim() === ""}
            onPress={() => void send()}
            class="rounded-full"
          >
            <Icon name="arrow-up" />
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <If when={command.error()}>
        <View role="alert" testID="room-composer-error" class="px-4">
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
    </View>
  );
}
