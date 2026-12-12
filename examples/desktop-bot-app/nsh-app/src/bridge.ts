import { BridgeCallError } from "../../src/bridge/error.ts";
import type { BridgeMethods, RendererMethod } from "../../src/bridge/protocol.ts";
import type { CustodyChange, CustodyStatusOf } from "../../src/custody/protocol.ts";

export { BridgeCallError };

export interface AdapterBridge {
  call<M extends RendererMethod>(
    method: M,
    params: BridgeMethods[M]["params"],
  ): Promise<BridgeMethods[M]["result"]>;
}

/** Maps a rejection from the `byok-nsh-adapter` boundary to its coded `BridgeCallError`. */
export function toBridgeCallError(error: unknown): BridgeCallError {
  const record =
    typeof error === "object" && error !== null
      ? (error as { readonly code?: unknown; readonly message?: unknown })
      : undefined;
  const code = typeof record?.code === "string" && record.code ? record.code : "method_failed";
  const message =
    error instanceof Error
      ? error.message
      : typeof record?.message === "string"
        ? record.message
        : String(error);
  return new BridgeCallError(code, message);
}

/** Creates a typed bridge over the transport selected by the app. */
export function createBridge(
  invoke: (method: string, params?: unknown | null) => Promise<unknown>,
): AdapterBridge {
  return {
    call: async (method, params) => {
      try {
        return (await invoke(method, params ?? null)) as BridgeMethods[typeof method]["result"];
      } catch (error) {
        throw toBridgeCallError(error);
      }
    },
  };
}

/** The store is a singleton per app. Its composition root supplies the transport before startup. */
let transport: AdapterBridge | undefined;

export function bindBridge(client: AdapterBridge): void {
  if (transport) throw new Error("A bridge is already bound to this store");
  transport = client;
}

export const bridge: AdapterBridge = {
  async call(method, params) {
    if (!transport) throw new BridgeCallError("host_exited", "No Host bridge bound to this store");
    return transport.call(method, params);
  },
};

/**
 * ADR-052 D2 Option A secret boundary: clears the reactive secret signal synchronously
 * BEFORE handing the payload across the FFI bridge to `keys.submit`.
 */
export async function submitSecret<C extends CustodyChange>(options: {
  clearSecret: () => void;
  buildPayload: () => C;
  client?: AdapterBridge;
}): Promise<CustodyStatusOf<C>> {
  const payload = options.buildPayload();
  options.clearSecret();
  return await submitChange(payload, options.client);
}

/** `keys.submit` typed by its change: custody answers a watch credential with its receipt and any other change with the profile's status. */
export async function submitChange<C extends CustodyChange>(change: C, client: AdapterBridge = bridge): Promise<CustodyStatusOf<C>> {
  return (await client.call("keys.submit", change)) as CustodyStatusOf<C>;
}
