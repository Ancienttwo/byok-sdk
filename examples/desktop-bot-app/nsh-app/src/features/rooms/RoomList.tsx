import { formatListTime, t, tCount } from "../../i18n.ts";
import { Text, View } from "nsh";
import { hostReady, openRoom, openRoomSheet, roomList, selectedRoomId } from "../../store.ts";
import { captionTextClass, cx, Icon, IconButton, ListItem } from "../../ui/index.ts";
import { RoomDialog } from "./RoomDialog.tsx";

/**
 * The sidebar's Rooms (#2713): group channels of Bots, under the Bot list, the most recently active first. `+` opens
 * the New Room dialog; a row shows its room in the centre.
 */
export function RoomList() {
  const rooms = () => roomList() ?? [];
  return (
    <View testID="room-list" role="navigation" accessibilityLabel={t("rooms.title")} class="shrink-0 max-h-60 pb-2">
      <View class="flex-row items-center justify-between gap-2 pl-4 pr-3 pt-2 pb-1">
        <Text role="header" accessibilityLevel={2} class={cx(captionTextClass(), "font-semibold text-muted-foreground")}>
          {t("rooms.title")}
        </Text>
        <IconButton
          testID="room-new"
          icon="plus"
          size="sm"
          accessibilityLabel={t("rooms.new")}
          disabled={!hostReady()}
          onPress={() => openRoomSheet({ mode: "new" })}
        />
      </View>
      <View role="list" accessibilityLabel={t("rooms.title")} class="px-2 gap-0.5">
        <If when={rooms().length > 0} else={<Text class={cx(captionTextClass(), "px-2 py-1 text-muted-foreground")}>{t("rooms.empty")}</Text>}>
          <Each of={rooms()} key={(room) => room.id}>
            {(room) => (
              <ListItem
                testID={`room-row-${room().id}`}
                title={room().name}
                leading={<Icon name="room" size="md" class="text-muted-foreground" />}
                selected={selectedRoomId() === room().id}
                accessibilityLabel={t("rooms.rowLabel", { name: room().name, members: tCount("rooms.members", room().members.length) })}
                trailing={
                  <If when={room().at}>
                    {(at) => <Text class={cx(captionTextClass(), "text-muted-foreground")}>{formatListTime(at())}</Text>}
                  </If>
                }
                onPress={() => openRoom(room().id)}
              />
            )}
          </Each>
        </If>
      </View>
      <RoomDialog />
    </View>
  );
}
