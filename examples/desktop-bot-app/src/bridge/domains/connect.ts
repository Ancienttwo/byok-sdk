import type { BridgeDomain } from '../domain.ts';
import type { ConnectChange, ConnectView, InboundMcpCallLogEntry, InboundMcpKeyView, InboundMcpView,
  McpCallLogParams, McpTestResult, ProductAccountView } from '../../host/connect/types.ts';

export type { ConnectView, InboundMcpCallLogEntry, InboundMcpKeyView, InboundMcpView, ProductAccountView };

export interface ConnectMethods {
  'connect.view': { params: undefined; result: ConnectView };
  'connect.accountStart': { params: undefined; result: ConnectChange<ProductAccountView> };
  'connect.accountCancel': { params: { sessionId: string }; result: ConnectChange<ProductAccountView> };
  'connect.accountRefresh': { params: undefined; result: ConnectChange<ProductAccountView> };
  'connect.accountUnpair': { params: undefined; result: ConnectChange<ProductAccountView> };
  'connect.mcpSetEnabled': { params: { enabled: boolean }; result: ConnectChange<InboundMcpView> };
  'connect.mcpCreateKey': { params: { name: string; scopes: readonly string[] }; result: { key: InboundMcpKeyView; secretOnce: string } };
  'connect.mcpRevokeKey': { params: { keyId: string }; result: ConnectChange<InboundMcpView> };
  'connect.mcpTest': { params: undefined; result: McpTestResult };
  'connect.mcpCallLog': { params: McpCallLogParams | undefined; result: readonly InboundMcpCallLogEntry[] };
}

export const CONNECT_DOMAIN = {
  renderer: ['connect.view', 'connect.accountStart', 'connect.accountCancel', 'connect.accountRefresh', 'connect.accountUnpair',
    'connect.mcpSetEnabled', 'connect.mcpCreateKey', 'connect.mcpRevokeKey', 'connect.mcpTest', 'connect.mcpCallLog'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<ConnectMethods>;
