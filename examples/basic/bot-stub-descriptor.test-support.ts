import type { RuntimeAdapterDescriptor } from '@byok-sdk/client';

// Keep fixture metadata loadable by Host vectors without loading the built client.
export const botStubDescriptor: RuntimeAdapterDescriptor = {
  id: 'pi', selectionModes: ['device-default'], coordinator: 'prompt-only', readerResourceFolders: true,
  // Linux hosts require the Agent-memory MCP projection for Agent-bound offers.
  requiresMcpToolsetToolObservation: true,
  capabilities: { steer: false, resume: true, mcpToolsets: true, approvalInteractive: false },
};
