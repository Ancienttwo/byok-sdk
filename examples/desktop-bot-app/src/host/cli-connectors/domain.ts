import path from 'node:path';
import { z } from 'zod';
import { CLI_ARTIFACT_FORMATS, type CliConnectorId, type CliConnectorMethods, type CliSavedArtifact } from '../../bridge/domains/cli-connectors.ts';
import { BridgeError, type HostBridgeEvent } from '../../bridge/protocol.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import type { HostStore } from '../store/store.ts';
import { managedCli } from './cli.ts';
import { CliConnectorService } from './service.ts';
import { dingtalkCli, feishuCli, type SavedRemote } from './vendors.ts';

const login = z.strictObject({ mode: z.enum(['device-code', 'browser']).default('device-code') });
const artifact = z.strictObject({
  artifactId: z.string().trim().min(1).max(256),
  format: z.enum(CLI_ARTIFACT_FORMATS),
});
const save = artifact.extend({
  title: z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f/\\]+$/),
  content: z.string().min(1).max(32 * 1024 * 1024),
}).refine(value => value.format !== 'pdf' || (
  value.content.startsWith('JVBERi0') && value.content.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value.content)
));
const message = z.strictObject({ text: z.string().min(1).max(4096).refine(text => text.trim() !== '' && !text.includes('\0')) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BridgeError('invalid_params', 'Invalid connector request.');
  return parsed.data;
}

function noParams(params: unknown): void {
  if (params != null) throw new BridgeError('invalid_params', 'This connector request takes no parameters.');
}

const artifactView = ({ url }: SavedRemote): CliSavedArtifact => ({ url });

/** Child errors and filesystem exceptions can contain command arguments or local paths. */
export async function connectorCall<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new BridgeError('method_failed', 'The connector could not complete this request.');
  }
}

export function createCliConnectors(
  root: string, store: Pick<HostStore, 'cliArtifactSave' | 'putCliArtifactSave'>, onEvent: ((event: HostBridgeEvent) => void) | undefined, shutdown?: AbortSignal,
) {
  const connector = (id: CliConnectorId, vendor: typeof feishuCli) => new CliConnectorService(
    managedCli(root, id), vendor, {
      get: (account, input) => store.cliArtifactSave(id, account, input),
      put: (account, input, remote) => store.putCliArtifactSave(id, account, input, remote),
    },
    path.join(root, 'host', 'connector-staging'),
    auth => onEvent?.({ event: `${id}.auth`, auth }),
    shutdown,
  );
  return { feishu: connector('feishu', feishuCli), dingtalk: connector('dingtalk', dingtalkCli) };
}

export type CliConnectors = ReturnType<typeof createCliConnectors>;

export async function createCliConnectorDomain(context: Pick<HostContext, 'cliConnectors'>): Promise<HostDomain<CliConnectorMethods>> {
  const handlers = (service: CliConnectorService, browser: boolean) => ({
    view(params: unknown) { noParams(params); return connectorCall(() => service.view()); },
    connect(params: unknown) {
      const { mode } = parse(login, params ?? {});
      if (mode === 'browser' && !browser) throw new BridgeError('invalid_params', 'Feishu uses device-code sign-in.');
      return connectorCall(() => service.connect(mode));
    },
    cancel(params: unknown) { noParams(params); return connectorCall(() => service.cancel()); },
    disconnect(params: unknown) { noParams(params); return connectorCall(() => service.disconnect()); },
    save(params: unknown) {
      const input = parse(save, params);
      return connectorCall(async () => artifactView(await service.save(input)));
    },
    saved(params: unknown) {
      const input = parse(artifact, params);
      return connectorCall(async () => {
        const remote = await service.saved(input);
        return remote ? artifactView(remote) : null;
      });
    },
    sendToSelf(params: unknown) {
      const { text } = parse(message, params);
      return connectorCall(() => service.sendToSelf(text));
    },
  });
  const feishu = handlers(context.cliConnectors.feishu, false);
  const dingtalk = handlers(context.cliConnectors.dingtalk, true);
  return {
    handlers: {
      'feishu.view': feishu.view, 'feishu.connect': feishu.connect, 'feishu.cancel': feishu.cancel,
      'feishu.disconnect': feishu.disconnect, 'feishu.save': feishu.save, 'feishu.saved': feishu.saved, 'feishu.sendToSelf': feishu.sendToSelf,
      'dingtalk.view': dingtalk.view, 'dingtalk.connect': dingtalk.connect, 'dingtalk.cancel': dingtalk.cancel,
      'dingtalk.disconnect': dingtalk.disconnect, 'dingtalk.save': dingtalk.save, 'dingtalk.saved': dingtalk.saved, 'dingtalk.sendToSelf': dingtalk.sendToSelf,
    },
    close: async () => { await Promise.all([context.cliConnectors.feishu.close(), context.cliConnectors.dingtalk.close()]); },
  };
}
