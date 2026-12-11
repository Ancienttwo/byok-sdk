/**
 * Node-free phone remote bridge contract for mobile clients (e.g. `examples/mobile-remote-app/`).
 * Re-exports the single-source `PHONE_REMOTE_METHODS` table and phone-subset protocol types
 * without pulling Node Host code into hardened QuickJS bundles.
 */
import type { BridgeMethods } from '../../bridge/protocol.ts';
import type { PhoneRemoteMethod } from './remote-bridge.ts';

export { BRIDGE_VERSION, type BridgeErrorCode, type HostState } from '../../bridge/protocol.ts';
export type { Draft, DraftUpdate } from '../conversation/view.ts';
export {
  PHONE_REMOTE_METHODS,
  type PhoneRemoteBridgeHost,
  type PhoneRemoteMethod,
  type RemoteBridgeEvent,
  type RemoteCallOptions,
  type RemoteCallResult,
  type RemoteSetupHint,
} from './remote-bridge.ts';

export type PhoneBridgeMethods = { readonly [M in PhoneRemoteMethod]: BridgeMethods[M] };
export type PhoneMethodParams<M extends PhoneRemoteMethod> = BridgeMethods[M]['params'];
export type PhoneMethodResult<M extends PhoneRemoteMethod> = BridgeMethods[M]['result'];
