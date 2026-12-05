import { ByokShell } from "byok-nsh-adapter";
import type { SupervisedHostState } from "../../../../src/bridge/protocol.ts";

// Simulates the replacement Host reporting its state before the recovery reply arrives.
let onState: ((state: SupervisedHostState) => void) | undefined;
const originalCall = ByokShell.call.bind(ByokShell);
Object.assign(ByokShell, {
  onState: (listener: typeof onState) => {
    onState = listener;
    return () => { onState = undefined; };
  },
  call: async (method: string, params?: unknown) => {
    const result = await originalCall(method, params);
    if (method === "shell.startFresh") {
      onState?.({ state: "starting", pid: 4200 });
      onState?.({ state: "running", pid: 4200, activeWork: 0 });
    }
    return result;
  },
});

// Subscribe through the stub when the app mounts.
void import("../../../App.tsx");
