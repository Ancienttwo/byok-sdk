import { t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { boardView, closeRoomSheet, roomSheet, saveRoom, type RoomSheet } from "../../store.ts";
import { ROOM_ANNOUNCEMENT_MAX, ROOM_MEMBERS_MAX, ROOM_NAME_MAX } from "../../../../src/bridge/domains/room.ts";
import { createCommand } from "../conversation/command.ts";
import { Button, Checkbox, Dialog, DialogFooter, DialogHeader, DialogTitle, Field, FieldDescription, FieldLabel, Input, Textarea, cn } from "../../ui/index.ts";

/** The New Room and Edit Room dialog (#2713), keyed by its sheet: each opening starts from the sheet's draft. */
export function RoomDialog() {
  const entries = () => {
    const entry = roomSheet();
    return entry === null ? [] : [entry];
  };
  return (
    <Each of={entries()} key={(entry) => entry.room.id}>
      {(entry) => <RoomForm entry={entry()} />}
    </Each>
  );
}

function RoomForm(props: { entry: RoomSheet }) {
  const name = signal(props.entry.room.name);
  const announcement = signal(props.entry.room.announcement);
  const members = signal<readonly string[]>(props.entry.room.members);
  const command = createCommand();
  // Unarchived Bots can join; a member already in the room stays listed so it can be removed.
  const bots = () => (boardView()?.bots ?? []).filter((bot) => !bot.archived || members().includes(bot.id));
  const invalid = () => {
    if (name().trim() === "") return t("rooms.form.nameRequired");
    if (members().length === 0) return t("rooms.form.membersRequired");
    if (members().length > ROOM_MEMBERS_MAX) return t("rooms.form.membersMax", { max: String(ROOM_MEMBERS_MAX) });
    return null;
  };
  const toggle = (id: string, on: boolean) =>
    members.update((current) => (on ? (current.includes(id) ? current : [...current, id]) : current.filter((member) => member !== id)));
  const save = async () => {
    if (invalid() !== null || command.busy()) return;
    const text = announcement().trim();
    const saved = await command.run(() =>
      saveRoom({ id: props.entry.room.id, name: name().trim(), members: [...members()], ...(text === "" ? {} : { announcement: text }) }),
    );
    if (saved) closeRoomSheet(props.entry, true);
  };
  return (
    <Dialog
      testID="room-dialog"
      open
      onOpenChange={(open) => {
        if (!open && !command.busy()) closeRoomSheet(props.entry, false);
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.entry.creating ? t("rooms.new") : t("rooms.edit")}</DialogTitle>
      </DialogHeader>
      <Field>
        <FieldLabel required>{t("rooms.form.name")}</FieldLabel>
        <Input testID="room-dialog-name" value={name()} maxLength={ROOM_NAME_MAX} accessibilityLabel={t("rooms.form.name")} onChange={(e) => name.set(e.value)} />
      </Field>
      <Field>
        <FieldLabel>{t("rooms.form.announcement")}</FieldLabel>
        <Textarea
          testID="room-dialog-announcement"
          value={announcement()}
          maxLength={ROOM_ANNOUNCEMENT_MAX}
          accessibilityLabel={t("rooms.form.announcement")}
          onChange={(e) => announcement.set(e.value)}
        />
        <If when={t("rooms.form.announcementHint")}>
          <FieldDescription>{t("rooms.form.announcementHint")}</FieldDescription>
        </If>
      </Field>
      <Field>
        <FieldLabel required>{t("rooms.form.members")}</FieldLabel>
        <View role="group" accessibilityLabel={t("rooms.form.members")} class="gap-1.5">
          <Each of={bots()} key={(bot) => bot.id}>
            {(bot) => (
              <Checkbox
                testID={`room-dialog-member-${bot().id}`}
                label={bot().name}
                checked={members().includes(bot().id)}
                onChange={(on) => toggle(bot().id, on)}
              />
            )}
          </Each>
        </View>
        <If when={t("rooms.form.membersHint")}>
          <FieldDescription>{t("rooms.form.membersHint")}</FieldDescription>
        </If>
      </Field>
      <If when={invalid()}>
        {(message) => <Text testID="room-dialog-invalid" class={cn("text-xs", "text-muted-foreground")}>{message()}</Text>}
      </If>
      <If when={command.error()}>
        <View role="alert" testID="room-dialog-error">
          <Text class={cn("text-xs", "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
      <DialogFooter>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <Button testID="room-dialog-cancel" variant="outline" disabled={command.busy()} onPress={() => closeRoomSheet(props.entry, false)}>
            {t("common.cancel")}
          </Button>
          <Button testID="room-dialog-save" loading={command.busy()} disabled={invalid() !== null || command.busy()} onPress={() => void save()}>
            {t("common.save")}
          </Button>
        </View>
      </DialogFooter>
    </Dialog>
  );
}
