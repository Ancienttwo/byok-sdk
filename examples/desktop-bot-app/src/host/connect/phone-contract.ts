/**
 * Node-free phone remote bridge contract for mobile clients (e.g. `examples/mobile-remote-app/`).
 * Re-exports the single-source `PHONE_REMOTE_METHODS` table and phone-subset protocol types
 * without pulling Node Host code into hardened QuickJS bundles.
 */
import type { BridgeMethods } from '../../bridge/protocol.ts';
import type { ReportEnvelope } from '@byok-sdk/protocol/report-layout';
import type { BoardView } from '../conversation/types.ts';
import type { ConversationItem, ThreadView } from '../conversation/view.ts';
import type { PhoneRemoteMethod, RemoteCallResult } from './remote-bridge.ts';

export { BRIDGE_VERSION, type BridgeErrorCode, type HostState } from '../../bridge/protocol.ts';
export type { Draft, DraftUpdate } from '../conversation/view.ts';
export {
  PHONE_REMOTE_METHODS,
  type PhoneRemoteBridgeHost,
  type PhoneRemoteMethod,
  type RemoteBridgeEvent,
  type RemoteCallOptions,
  type RemoteSetupHint,
} from './remote-bridge.ts';

// A report's title and subjects are on its board envelope. The phone can check
// freshness and coverage without receiving layout bindings or pinned widget data.
export interface PhoneReportRead {
  readonly rev: number;
  readonly summary: Pick<ReportEnvelope['summary'], 'blockCount' | 'readyBlockCount' | 'degradedBlockCount' | 'asOf'>;
  readonly items: readonly { readonly ref: string }[];
}

type Widget = Extract<ConversationItem, { kind: 'widget' }>;
type PhoneWidget = Pick<Widget, 'kind' | 'specVersion' | 'id' | 'key' | 'rev' | 'state' | 'folded' | 'acceptedActions'> & {
  readonly component: string;
  readonly page?: { readonly shown: number; readonly total: number };
  readonly source?: { readonly label: string; readonly asOf: string };
};
export type PhoneConversationItem = Exclude<ConversationItem, { kind: 'page' | 'widget' }> | PhoneWidget;
export type PhoneThreadView = Omit<ThreadView, 'items' | 'artifacts'> & {
  readonly items: readonly PhoneConversationItem[];
  readonly artifacts: readonly Extract<PhoneConversationItem, { kind: 'widget' | 'report' }>['key'][];
};
export type PhoneBoardView = Omit<BoardView, 'thread'> & { readonly thread?: PhoneThreadView };

type PhoneResults = {
  'thread.report': PhoneReportRead;
  'board.view': PhoneBoardView;
};
export type PhoneBridgeMethods = {
  readonly [M in PhoneRemoteMethod]: {
    readonly params: BridgeMethods[M]['params'];
    readonly result: M extends keyof PhoneResults ? PhoneResults[M] : BridgeMethods[M]['result'];
  };
};
export type PhoneMethodParams<M extends PhoneRemoteMethod> = PhoneBridgeMethods[M]['params'];
export type PhoneMethodResult<M extends PhoneRemoteMethod> = PhoneBridgeMethods[M]['result'];
export type PhoneCallResult<M extends PhoneRemoteMethod = PhoneRemoteMethod> =
  | { readonly ok: true; readonly result: PhoneMethodResult<M> }
  | Extract<RemoteCallResult, { ok: false }>;
