import { cleanup, signal, Text, View } from "nsh";
import type { ToolConnection } from "../../../../src/bridge/domains/tools.ts";
import { BridgeCallError, submitSecret } from "../../bridge.ts";
import { t } from "../../i18n.ts";
import { cancelToolConnection, connectTool } from "../../store.ts";
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Input } from "../../ui/index.ts";

export type ReviewTool = (name: string, connection: ToolConnection) => void;

function refusal(code: string): string {
  switch (code) {
    case "tool_already_added": return "tools.catalog.refusal.tool_already_added";
    case "tool_id_taken": return "tools.connect.idTaken";
    case "tool_changed": return "tools.connect.changed";
    case "busy": return "tools.connect.busy";
    case "cancelled": return "tools.connect.cancelled";
    default: return "tools.connect.failed";
  }
}

/** Keep the reviewed identity fixed, even when the catalog polls or a scan finishes. */
export function ToolConnectionDialog(props: {
  name: string;
  connection: ToolConnection;
  onClose: (refresh: boolean) => void;
}) {
  const { key, revision, target, kind, connected } = props.connection;
  const needsKey = kind === "key" && !connected;
  const typed = signal("");
  const busy = signal(false);
  const cancelling = signal(false);
  const failure = signal<string | null>(null);
  const disabled = () => busy() || (needsKey && !typed().trim());
  let mounted = true;
  cleanup(() => {
    mounted = false;
    if (busy() && kind === "oauth" && !cancelling()) void cancelToolConnection({ key, revision }).catch(() => {});
    typed.set("");
  });

  const submit = async () => {
    if (disabled() || failure() !== null) return;
    busy.set(true);
    try {
      if (needsKey) {
        const receipt = await submitSecret({
          clearSecret: () => typed.set(""),
          buildPayload: () => ({ op: "tool_credential", revision, secret: typed() } as const),
        });
        if (!receipt.stored || receipt.revision !== revision) {
          if (mounted) failure.set("tools.connect.custodyError");
          return;
        }
      }
      const result = await connectTool({ key, revision });
      if (!mounted) return;
      if (result.ok) {
        busy.set(false);
        props.onClose(true);
      } else failure.set(refusal(result.code));
    } catch (error) {
      // Never display untrusted service errors or custody values.
      if (!mounted) return;
      const code = error instanceof BridgeCallError ? error.code : undefined;
      if (code === "tool_binding_changed") failure.set("tools.connect.changed");
      else if (code === "tool_store_unavailable") failure.set("tools.connect.custodyError");
      else failure.set("tools.connect.failed");
    } finally {
      if (mounted) busy.set(false);
    }
  };
  const close = () => {
    if (busy()) {
      if (kind !== "oauth" || cancelling()) return;
      cancelling.set(true);
      // The original call determines whether cancellation beat the commit.
      void cancelToolConnection({ key, revision }).catch(() => {
        if (mounted) cancelling.set(false);
      });
      return;
    }
    typed.set("");
    props.onClose(failure() !== null);
  };
  return (
    <Dialog testID="tool-connect" open={true} dismissible={!busy() || kind === "oauth"} closeOnBackdropPress={false} onOpenChange={(open) => !open && close()}>
      <DialogHeader>
        <DialogTitle>{t("tools.connect.title", { name: props.name })}</DialogTitle>
      </DialogHeader>
      <DialogBody class="gap-3">
        <View selectable>
          <Text testID="tool-connect-target" class="text-sm font-mono text-foreground">{target}</Text>
        </View>
        <Text class="text-sm text-muted-foreground">{t(connected ? "tools.connect.existing" : needsKey ? "tools.connect.local" : "tools.connect.oauth")}</Text>
        <If when={needsKey && failure() === null}>
          <Input
            testID="tool-connect-key"
            type="password"
            value={typed()}
            disabled={busy()}
            accessibilityLabel={t("tools.connect.key")}
            placeholder={t("tools.connect.key")}
            onChange={(event) => typed.set(event.value)}
            onSubmit={() => void submit()}
          />
        </If>
        <If when={failure()}>
          {(message) => <Text testID="tool-connect-error" role="alert" class="text-sm text-destructive">{t(message())}</Text>}
        </If>
      </DialogBody>
      <DialogFooter>
        <Button testID="tool-connect-cancel" variant="outline" disabled={busy() && (kind !== "oauth" || cancelling())} onPress={close}>
          {t(failure() === null ? "common.cancel" : "common.done")}
        </Button>
        <If when={failure() === null}>
          <Button testID="tool-connect-submit" disabled={disabled()} loading={busy()} onPress={() => void submit()}>
            {t(connected ? "tools.catalog.add" : needsKey ? "tools.connect.save" : "tools.connect.signIn")}
          </Button>
        </If>
      </DialogFooter>
    </Dialog>
  );
}
