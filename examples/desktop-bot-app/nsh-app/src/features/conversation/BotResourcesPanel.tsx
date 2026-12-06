import { t } from "../../i18n.ts";
import { Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  addBotFile, botResources, hostReady, linkBotFolder, reloadBotResources, removeBotResource, botResourcesOf, setBotFolderAccess,
} from "../../store.ts";
import type { BotResourceView } from "../../../../src/bridge/domains/bot.ts";
import { createCommand } from "./command.ts";
import { SheetSection } from "./SheetSection.tsx";
import { Badge, Button, Card, Spinner, Switch, showAlertDialog } from "../../ui/index.ts";

/**
 * Edit Bot › Tools › Folders and files (#2713): the folders linked to the Bot and the files uploaded to it. The Bot's
 * file tools reach these and nothing else; while it has any, it asks before running a command or another tool. Only a
 * Pi model can take them, so on another model the list shows and nothing can be added. A change applies at once, not
 * with Done: the native picker hands the Host a path. A new Bot gets them once it exists.
 */
export function BotResourcesPanel(props: { botId: string; creating: boolean; disabled: boolean }) {
  const command = createCommand();
  const view = () => botResourcesOf(props.botId);
  const canAdd = () => view()?.supported === true && !props.disabled && hostReady() && !command.busy();
  const failure = () => {
    const error = botResources.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <SheetSection testID="conv-profile-resources" title={t("resources.title")}>
      <If when={!props.creating} else={<Text testID="conv-profile-resources-later" class="px-1 text-sm text-muted-foreground">{t("resources.afterCreate")}</Text>}>
        <If
          when={failure()}
          else={
            <If when={view()} else={<Spinner label={t("resources.loading")} />}>
              {(current) => (
                <View class="gap-1.5">
                  <If when={current().resources.length > 0} else={<Text class="px-1 text-sm text-muted-foreground">{t("resources.none")}</Text>}>
                    <View role="list" accessibilityLabel={t("resources.title")} class="gap-1.5">
                      <Each of={current().resources} key={(resource) => resource.id}>
                        {(resource) => <ResourceRow botId={props.botId} resource={resource()} disabled={props.disabled} />}
                      </Each>
                    </View>
                  </If>
                  <If
                    when={current().supported}
                    else={
                      <Card size="xs" variant="warning" testID="conv-profile-resources-unsupported">
                        <Text class="text-xs text-foreground">{t("resources.unsupported")}</Text>
                      </Card>
                    }
                  >
                    <View class="flex-row gap-2">
                      <Button
                        testID="conv-profile-resources-link"
                        variant="outline"
                        size="sm"
                        disabled={!canAdd()}
                        onPress={() => void command.run(() => linkBotFolder(props.botId))}
                      >
                        {t("resources.linkFolder")}
                      </Button>
                      <Button
                        testID="conv-profile-resources-add"
                        variant="outline"
                        size="sm"
                        disabled={!canAdd()}
                        onPress={() => void command.run(() => addBotFile(props.botId))}
                      >
                        {t("resources.addFile")}
                      </Button>
                    </View>
                    <Text class="px-1 text-xs text-muted-foreground">{t("resources.hint")}</Text>
                  </If>
                </View>
              )}
            </If>
          }
        >
          {(message) => (
            <View role="alert" testID="conv-profile-resources-unavailable" class="flex-row items-center gap-3">
              <Text class="text-xs text-destructive flex-1">{t("resources.unavailable", { error: message() })}</Text>
              <Button testID="conv-profile-resources-retry" variant="outline" size="sm" loading={botResources.loading()} onPress={reloadBotResources}>
                {t("common.retry")}
              </Button>
            </View>
          )}
        </If>
        <If when={command.error()}>
          <View role="alert" testID="conv-profile-resources-error">
            <Text class="text-xs text-destructive">{command.error()}</Text>
          </View>
        </If>
      </If>
    </SheetSection>
  );
}

function ResourceRow(props: { botId: string; resource: BotResourceView; disabled: boolean }) {
  const command = createCommand();
  const id = () => `conv-profile-resource-${props.resource.id}`;
  const folder = () => props.resource.kind === "folder";
  const remove = async () => {
    const answer = await showAlertDialog({
      title: t(folder() ? "resources.confirmUnlink" : "resources.confirmRemove"),
      description: t(folder() ? "resources.confirmUnlinkDetail" : "resources.confirmRemoveDetail", { name: props.resource.name }),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t(folder() ? "resources.unlink" : "resources.remove"), role: "destructive", id: "remove" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "remove") await command.run(() => removeBotResource(props.botId, props.resource.id));
  };
  return (
    <Card size="xs" testID={id()} class="gap-1">
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 min-w-0 text-sm text-foreground truncate">
          {props.resource.name}
        </Text>
        <Badge
          testID={`${id()}-kind`}
          variant="outline"
        >
          {t(folder() ? "resources.folder" : "resources.file")}
        </Badge>
        <If when={!props.resource.available}>
          <Badge testID={`${id()}-missing`} variant="warning">{t("resources.missing")}</Badge>
        </If>
      </View>
      <Text testID={`${id()}-path`} class="text-xs text-muted-foreground truncate">
        {props.resource.path}
      </Text>
      <View class="flex-row items-center gap-2">
        <If when={folder()}>
          <View class="flex-1 min-w-0">
            <Switch
              testID={`${id()}-write`}
              label={t("resources.canEdit")}
              checked={props.resource.access === "write"}
              disabled={props.disabled || !hostReady() || command.busy()}
              onChange={(checked) => void command.run(() => setBotFolderAccess(props.botId, props.resource.id, checked ? "write" : "read"))}
            />
          </View>
        </If>
        <If when={!folder()}>
          <Text class="text-xs flex-1 min-w-0 text-muted-foreground">{t("resources.readOnly")}</Text>
        </If>
        <Button
          testID={`${id()}-remove`}
          variant="ghost"
          size="sm"
          disabled={props.disabled || !hostReady() || command.busy()}
          onPress={() => void remove()}
        >
          {t(folder() ? "resources.unlink" : "resources.remove")}
        </Button>
      </View>
      <If when={command.error()}>
        <View role="alert" testID={`${id()}-error`}>
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
    </Card>
  );
}
