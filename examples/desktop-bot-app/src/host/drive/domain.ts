import { z } from 'zod';
import type { DriveMethods } from '../../bridge/domains/drive.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { EMPTY_DRIVE } from './service.ts';

const text = z.string().min(1);
const artifact = { key: text, rev: z.number().int().min(1), title: text };
export const driveSaveTargets = [
  z.strictObject({ kind: z.literal('report_pdf'), ...artifact, html: text }),
  z.strictObject({ kind: z.literal('report_table'), ...artifact, csv: z.string() }),
] as const;
const save = z.strictObject({ botId: text, target: z.discriminatedUnion('kind', driveSaveTargets) });
const saved = z.strictObject({ botId: text });

export async function createDriveDomain({ drive }: Pick<HostContext, 'drive'>): Promise<HostDomain<DriveMethods>> {
  return {
    handlers: {
      'drive.view': params => {
        if (params != null) throw new BridgeError('invalid_params', 'drive.view takes no params');
        return drive?.view() ?? EMPTY_DRIVE;
      },
      'drive.save': params => {
        const result = save.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'drive.save needs { botId, target } with a report PDF or table');
        if (!drive) throw new BridgeError('drive_not_connected', 'Google Drive is unavailable in this app.');
        return drive.save(result.data.botId, result.data.target);
      },
      'drive.pending': params => {
        if (params != null) throw new BridgeError('invalid_params', 'drive.pending takes no params');
        return drive?.pending() ?? [];
      },
      'drive.saved': params => {
        const result = saved.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'drive.saved needs { botId }');
        return drive?.saved(result.data.botId) ?? [];
      },
    },
  };
}
