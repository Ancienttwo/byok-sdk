import { z } from 'zod';
import type { WechatMethods } from '../../bridge/domains/wechat.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostDomain } from '../domains.ts';
import type { WechatService } from './service.ts';

const empty = z.never().nullish();
const sendToSelf = z.strictObject({
  text: z.string().min(1).max(4096).refine(text => text.trim() !== '' && !text.includes('\0')),
});

function parse<T>(schema: z.ZodType<T>, params: unknown, method: keyof WechatMethods): T {
  const result = schema.safeParse(params);
  if (!result.success) throw new BridgeError('invalid_params', `Invalid parameters for ${method}`);
  return result.data;
}

export function createWechatDomain(wechat: WechatService): HostDomain<WechatMethods> {
  return {
    close: () => wechat.close(),
    handlers: {
      'wechat.view': params => { parse(empty, params, 'wechat.view'); return wechat.view(); },
      'wechat.connect': params => { parse(empty, params, 'wechat.connect'); return wechat.connect(); },
      'wechat.cancel': params => { parse(empty, params, 'wechat.cancel'); return wechat.cancel(); },
      'wechat.disconnect': params => { parse(empty, params, 'wechat.disconnect'); return wechat.disconnect(); },
      'wechat.sendToSelf': params => wechat.sendToSelf(parse(sendToSelf, params, 'wechat.sendToSelf').text),
    },
  };
}
