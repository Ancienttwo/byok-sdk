import { cleanup, effect, mount } from "nsh";
import brand from "../../../../brand.config.ts";
import { connectShell, hostGate, hostState, startShell } from "../../store.ts";
import { HostStateScreen } from "./HostStateScreen.tsx";
import { LIVE_RECOVERY } from "./RecoveryPanel.tsx";

/**
 * Test entry: the Host state screen as the app gates it, with `brand.releasePageUrl` cleared so the no-link case stays
 * verified even on a fork that configures a release page.
 */
Object.assign(brand, { releasePageUrl: undefined, externalOrigins: [] });

function ReleasePageNoneFixture() {
  effect(() => {
    cleanup(connectShell());
    void startShell();
  });
  return <If when={hostGate()}>{(gate) => <HostStateScreen gate={gate()} host={hostState()} recovery={LIVE_RECOVERY} />}</If>;
}

mount(() => <ReleasePageNoneFixture />);
