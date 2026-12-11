import { z } from 'zod';
import { NOTION_ARTIFACT_KINDS, type NotionMethods } from '../../bridge/domains/notion.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostDomain } from '../domains.ts';
import type { NotionService } from './service.ts';

const empty = z.never().nullish();
const connect = z.strictObject({ mode: z.enum(['browser', 'link']).optional() }).nullish();
const save = z.strictObject({
  botId: z.string().min(1),
  artifactKey: z.string().min(1),
  kind: z.enum(NOTION_ARTIFACT_KINDS),
  locale: z.enum(['en', 'zh']).optional(),
});
const saved = z.strictObject({ botId: z.string().min(1) });

function parse<T>(schema: z.ZodType<T>, params: unknown, method: keyof NotionMethods): T {
  const result = schema.safeParse(params);
  if (!result.success) throw new BridgeError('invalid_params', `Invalid parameters for ${method}`);
  return result.data;
}

export function createNotionDomain(notion: NotionService): HostDomain<NotionMethods> {
  return {
    close: () => notion.close(),
    handlers: {
      'notion.view': params => { parse(empty, params, 'notion.view'); return notion.view(); },
      'notion.connect': params => notion.connect(parse(connect, params, 'notion.connect')?.mode ?? 'browser'),
      'notion.cancel': params => { parse(empty, params, 'notion.cancel'); return notion.cancel(); },
      'notion.disconnect': params => { parse(empty, params, 'notion.disconnect'); return notion.disconnect(); },
      'notion.save': params => {
        const { locale, ...ref } = parse(save, params, 'notion.save');
        return notion.save(ref, locale ?? 'en');
      },
      'notion.saved': params => notion.saved(parse(saved, params, 'notion.saved').botId),
    },
  };
}
