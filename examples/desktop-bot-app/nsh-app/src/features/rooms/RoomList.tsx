import { formatListTime, t, tCount } from "../../i18n.ts";
import { Text, View } from "nsh";
import { hostReady, openRoom, openRoomSheet, roomList, selectedRoomId } from "../../store.ts";
import { RoomDialog } from "./RoomDialog.tsx";
import { Button, Icon, Item, ItemActions, ItemContent, ItemMedia, ItemTitle, cn } from "../../ui/index.ts";

/**
 * The sidebar's Rooms (#2713): group channels of Bots, under the Bot list, the most recently active first. `+` opens
 * the New Room dialog; a row shows its room in the centre.
 */
export function RoomList() {
  const rooms = () => roomList() ?? [];
  return (
    <View testID="room-list" role="navigation" accessibilityLabel={t("rooms.title")} class="shrink-0 max-h-60 pb-2">
      <View class="flex-row items-center justify-between gap-2 pl-4 pr-3 pt-2 pb-1">
        <Text role="header" accessibilityLevel={2} class={cn("text-xs", "font-semibold text-muted-foreground")}>
          {t("rooms.title")}
        </Text>
        <Button
          variant="ghost"
          testID="room-new"
          size="icon-sm"
          accessibilityLabel={t("rooms.new")}
          disabled={!hostReady()}
          onPress={() => openRoomSheet({ mode: "new" })}
        >
          <Icon name="plus" />
        </Button>
      </View>
      <View role="list" accessibilityLabel={t("rooms.title")} class="px-2 gap-0.5">
        <If when={rooms().length > 0} else={<Text class={cn("text-xs", "px-2 py-1 text-muted-foreground")}>{t("rooms.empty")}</Text>}>
          <Each of={rooms()} key={(room) => room.id}>
            {(room) => (
              <Item
                size="sm"
                testID={`room-row-${room().id}`}
                selected={selectedRoomId() === room().id}
                accessibilityLabel={t("rooms.rowLabel", { name: room().name, members: tCount("rooms.members", room().members.length) })}
                onPress={() => openRoom(room().id)}
                class="px-3 py-2"
              >
                <ItemMedia><Icon name="hash" class="size-5 text-muted-foreground" /></ItemMedia>
                <ItemContent class="gap-0.5">
                  <ItemTitle>{room().name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <If when={room().at}>
                    {(at) => <Text class={cn("text-xs", "text-muted-foreground")}>{formatListTime(at())}</Text>}
                  </If>
</ItemActions>
              </Item>
            )}
          </Each>
        </If>
      </View>
      <RoomDialog />
    </View>
  );
}
