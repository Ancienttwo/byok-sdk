import { mount, View } from "nsh";
import { checkForUpdate, installUpdate, stageUpdate, updater, type AvailableUpdate } from "../../store.ts";
import { Button } from "../../ui/index.ts";
import { HostStateScreen } from "./HostStateScreen.tsx";

/**
 * Test entry: the whole-window failed screen after an update install whose Host recovery failed. `fail-install` runs
 * check, download and install, and the install is refused as `updater.rs` refuses it when the old Host stays down.
 */
const UPDATE: AvailableUpdate = { canInstall: true, version: "2.0.0", notes: "Notes", releasePageUrl: null };

Object.assign(updater, {
  check: async () => UPDATE,
  stage: async () => {},
  discard: async () => {},
  install: async () => {
    throw Object.assign(new Error("Native text"), {
      code: "update_install_failed",
      hostRecovered: false,
      recoveryCode: "update_host_recovery_failed",
    });
  },
  restart: async () => {},
});

async function failInstall(): Promise<void> {
  await checkForUpdate();
  await stageUpdate();
  await installUpdate();
}

mount(() => (
  <View class="flex-1 bg-background">
    <Button testID="fail-install" size="sm" variant="ghost" onPress={() => void failInstall()}>
      Fail install
    </Button>
    <HostStateScreen gate="failed" />
  </View>
));
