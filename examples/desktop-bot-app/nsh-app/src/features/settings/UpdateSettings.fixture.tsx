import { mount, Scroll, signal, Text, View } from "nsh";
import { updater, type AvailableUpdate } from "../../store.ts";
import { Button } from "../../ui/index.ts";
import { UpdateSettings } from "./UpdateSettings.tsx";

/** Test entry: each `show-<name>` button sets the updater and the release page of one case, and `calls` lists its calls. */
interface Case {
  readonly update: AvailableUpdate;
  readonly releasePageUrl?: string;
  /** The fields of the install's rejection, as `js_error` in `updater.rs` sets them. */
  readonly installError?: { readonly code: string; readonly hostRecovered: boolean; readonly recoveryCode?: string };
}

const INSTALLABLE: AvailableUpdate = { canInstall: true, version: "2.0.0", notes: "Notes", releasePageUrl: null };
const MANUAL: AvailableUpdate = { ...INSTALLABLE, canInstall: false };
const ALLOWED = ["https://releases.byok.test"];
const RELEASE_PAGE = "https://releases.byok.test/latest";

const CASES: Readonly<Record<string, Case>> = {
  "manual allowed": { update: MANUAL, releasePageUrl: RELEASE_PAGE },
  "manual refused": { update: MANUAL, releasePageUrl: "https://other.byok.test/latest" },
  "host recovered": { update: INSTALLABLE, installError: { code: "update_install_failed", hostRecovered: true } },
  "host recovery failed": {
    update: INSTALLABLE,
    installError: { code: "update_install_failed", hostRecovered: false, recoveryCode: "update_host_recovery_failed" },
  },
  "install corrupted": {
    update: INSTALLABLE,
    releasePageUrl: RELEASE_PAGE,
    installError: { code: "update_install_corrupted", hostRecovered: true, recoveryCode: "update_host_recovery_failed" },
  },
};

const calls = signal<readonly string[]>([]);
const record = (call: string) => calls.update((all) => [...all, call]);
const releasePageUrl = signal<string | undefined>(undefined);

function show(shown: Case): void {
  releasePageUrl.set(shown.releasePageUrl);
  Object.assign(updater, {
    check: async () => {
      record("check");
      return shown.update;
    },
    stage: async () => record("stage"),
    discard: async () => record("discard"),
    install: async () => {
      record("install");
      if (shown.installError !== undefined) throw Object.assign(new Error("Native text"), shown.installError);
    },
    restart: async () => record("restart"),
  });
}

mount(() => (
  <View class="flex-1 bg-background p-4 gap-3">
    <View class="flex-row flex-wrap gap-1">
      <Each of={Object.keys(CASES)}>
        {(name) => (
          <Button testID={`show-${name()}`} size="sm" variant="ghost" onPress={() => show(CASES[name()]!)}>
            {name()}
          </Button>
        )}
      </Each>
    </View>
    <Text>{`calls ${JSON.stringify(calls())}`}</Text>
    <Scroll class="flex-1">
      <UpdateSettings releasePageUrl={releasePageUrl()} allowedOrigins={ALLOWED} />
    </Scroll>
  </View>
));
