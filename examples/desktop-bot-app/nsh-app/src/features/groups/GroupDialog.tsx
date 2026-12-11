import { t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { closeGroupSheet, groupSheet, saveGroup, type GroupSheet } from "../../store.ts";
import { GROUP_ANNOUNCEMENT_MAX, GROUP_NAME_MAX } from "../../../../src/bridge/domains/group.ts";
import { createCommand } from "../conversation/command.ts";
import { Button, Dialog, DialogFooter, DialogHeader, DialogTitle, Field, FieldDescription, FieldLabel, Input, Textarea } from "../../ui/index.ts";

/**
 * The New Group and Edit Group dialog (ADR-0077), keyed by its sheet: each opening starts from the sheet's draft. A group
 * has a name and an announcement only: it has no members, any Bot can be called into a topic.
 */
export function GroupDialog() {
  const entries = () => {
    const entry = groupSheet();
    return entry === null ? [] : [entry];
  };
  return (
    <Each of={entries()} key={(entry) => entry.group.id}>
      {(entry) => <GroupForm entry={entry()} />}
    </Each>
  );
}

function GroupForm(props: { entry: GroupSheet }) {
  const name = signal(props.entry.group.name);
  const announcement = signal(props.entry.group.announcement);
  const command = createCommand();
  const invalid = () => (name().trim() === "" ? t("groups.form.nameRequired") : null);
  const save = async () => {
    if (invalid() !== null || command.busy()) return;
    const saved = await command.run(() =>
      saveGroup({ id: props.entry.group.id, name: name().trim(), announcement: announcement().trim() }),
    );
    if (saved) closeGroupSheet(props.entry, true);
  };
  return (
    <Dialog
      testID="group-dialog"
      open
      onOpenChange={(open) => {
        if (!open && !command.busy()) closeGroupSheet(props.entry, false);
      }}
    >
      <DialogHeader>
        <DialogTitle>{props.entry.creating ? t("groups.new") : t("groups.edit")}</DialogTitle>
      </DialogHeader>
      <Field>
        <FieldLabel required>{t("groups.form.name")}</FieldLabel>
        <Input testID="group-dialog-name" value={name()} maxLength={GROUP_NAME_MAX} accessibilityLabel={t("groups.form.name")} onChange={(e) => name.set(e.value)} />
      </Field>
      <Field>
        <FieldLabel>{t("groups.form.announcement")}</FieldLabel>
        <Textarea
          testID="group-dialog-announcement"
          value={announcement()}
          maxLength={GROUP_ANNOUNCEMENT_MAX}
          accessibilityLabel={t("groups.form.announcement")}
          onChange={(e) => announcement.set(e.value)}
        />
        <FieldDescription>{t("groups.form.announcementHint")}</FieldDescription>
      </Field>
      <If when={invalid()}>
        {(message) => <Text testID="group-dialog-invalid" class="text-xs text-muted-foreground">{message()}</Text>}
      </If>
      <If when={command.error()}>
        <View role="alert" testID="group-dialog-error">
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
      <DialogFooter>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <Button testID="group-dialog-cancel" variant="outline" disabled={command.busy()} onPress={() => closeGroupSheet(props.entry, false)}>
            {t("common.cancel")}
          </Button>
          <Button testID="group-dialog-save" loading={command.busy()} disabled={invalid() !== null || command.busy()} onPress={() => void save()}>
            {t("common.save")}
          </Button>
        </View>
      </DialogFooter>
    </Dialog>
  );
}
