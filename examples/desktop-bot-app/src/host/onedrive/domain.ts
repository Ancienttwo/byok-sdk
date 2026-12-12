import { z } from 'zod';
import type { OneDriveMethods } from '../../bridge/domains/onedrive.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { driveSaveTargets } from '../drive/domain.ts';
import { EMPTY_ONEDRIVE } from './service.ts';

const text = z.string().min(1);
const target = z.discriminatedUnion('kind', [
  ...driveSaveTargets,
  z.strictObject({ kind: z.literal('page_html'), key: text, rev: z.number().int().min(1), title: text, html: text }),
]);
const save = z.strictObject({ botId: text, target });
const saved = z.strictObject({ botId: text });

export async function createOneDriveDomain({ onedrive }: Pick<HostContext, 'onedrive'>): Promise<HostDomain<OneDriveMethods>> {
  return {
    handlers: {
      'onedrive.view': params => {
        if (params != null) throw new BridgeError('invalid_params', 'onedrive.view takes no params');
        return onedrive?.view() ?? EMPTY_ONEDRIVE;
      },
      'onedrive.save': params => {
        const result = save.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'onedrive.save needs { botId, target } with a report PDF, table or page');
        if (!onedrive) throw new BridgeError('onedrive_not_connected', 'OneDrive is unavailable in this app.');
        return onedrive.save(result.data.botId, result.data.target);
      },
      'onedrive.saved': params => {
        const result = saved.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'onedrive.saved needs { botId }');
        return onedrive?.saved(result.data.botId) ?? [];
      },
      'onedrive.pending': params => {
        if (params != null) throw new BridgeError('invalid_params', 'onedrive.pending takes no params');
        return onedrive?.pending() ?? [];
      },
    },
  };
}
