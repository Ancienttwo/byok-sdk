import { cleanup, effect, mount } from "nsh";
import brand from "../../../../brand.config.ts";
import { connectShell, hostGate, hostState, startShell } from "../../store.ts";
import { HostStateScreen } from "./HostStateScreen.tsx";
import { LIVE_RECOVERY } from "./RecoveryPanel.tsx";

/**
 * Test entry: the Host state screen as the app gates it, under a brand with a release page (`brand.releasePageUrl`)
 * that `links.ts` allows. The test's `ByokShell.start` stand-in answers the Host's state.
 */
Object.assign(brand, { releasePageUrl: "https://releases.byok.test/latest", externalOrigins: ["https://releases.byok.test"] });

function ReleasePageFixture() {
  effect(() => {
    cleanup(connectShell());
    void startShell();
  });
  return <If when={hostGate()}>{(gate) => <HostStateScreen gate={gate()} host={hostState()} recovery={LIVE_RECOVERY} />}</If>;
}

mount(() => <ReleasePageFixture />);
