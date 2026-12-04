import { ByokShell } from "byok-nsh-adapter";
import { startShell, updater } from "../../store.ts";
import "../../../App.tsx";

/**
 * Test entry: the app, whose install is refused after Rust stopped the Host for it. The test's `ByokShell.installUpdate`
 * stand-in answers with the rejection's fields (`updater.rs` `js_error`: `code`, `hostRecovered`, `recoveryCode`),
 * which a stand-in that throws would lose; the Host's next state then arrives as a new start's (the test's
 * `ByokShell.start` stand-in answers it), and the install rejects with those fields, as `ByokShell.installUpdate` does.
 * Try again (`ByokShell.restart`) brings the Host's next state the same way, where Rust's `onState` would.
 */
Object.assign(ByokShell, {
  restart: async () => {
    await startShell();
  },
});
Object.assign(updater, {
  install: async () => {
    // The real export resolves with nothing; the stand-in answers with the rejection's fields.
    const fields: unknown = await ByokShell.installUpdate();
    await startShell();
    throw Object.assign(new Error("Native text"), fields);
  },
});
