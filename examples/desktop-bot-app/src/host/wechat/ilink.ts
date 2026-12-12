import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';

export const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com';

const BOT_TYPE = '3';
const CHANNEL_VERSION = '1.0.3';
const APP_CLIENT_VERSION = '1';

// iLink reports an expired bot session as errcode/ret -14.
const SESSION_EXPIRED_CODE = -14;

export class IlinkTokenInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IlinkTokenInvalidError';
  }
}

const qrcodeSchema = z.object({
  qrcode: z.string().min(1),
  qrcode_img_content: z.string().min(1),
});

const qrcodeStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('wait') }),
  z.object({ status: z.literal('scaned') }),
  z.object({ status: z.literal('expired') }),
  z.object({
    status: z.literal('confirmed'),
    bot_token: z.string().min(1),
    ilink_bot_id: z.string().min(1),
    ilink_user_id: z.string().min(1),
  }),
]);

const updateMessageSchema = z.object({
  from_user_id: z.string().optional(),
  context_token: z.string().optional(),
});

const updatesSchema = z.object({
  msgs: z.array(updateMessageSchema).optional().default([]),
  get_updates_buf: z.string().optional(),
});

export interface IlinkQrCode {
  readonly qrcode: string;
  readonly qrUrl: string;
}

export type IlinkQrStatus =
  | { readonly status: 'wait' }
  | { readonly status: 'scaned' }
  | { readonly status: 'expired' }
  | {
    readonly status: 'confirmed';
    readonly botToken: string;
    readonly ilinkBotId: string;
    readonly ilinkUserId: string;
  };

export interface IlinkUpdateMessage {
  readonly fromUserId?: string;
  readonly contextToken?: string;
}

export interface IlinkUpdates {
  readonly msgs: readonly IlinkUpdateMessage[];
  readonly cursor?: string;
}

export interface IlinkSendParams {
  readonly botToken: string;
  readonly toUserId: string;
  readonly contextToken: string;
  readonly text: string;
}

export interface IlinkClientOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly baseUrl?: string;
}

function randomWechatUin(): string {
  return Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

function authPostHeaders(botToken: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${botToken}`,
    'X-WECHAT-UIN': randomWechatUin(),
  };
}

async function checkResponse(endpoint: string, response: Response): Promise<void> {
  if (response.ok) return;
  await response.body?.cancel();
  if (response.status === 401) throw new IlinkTokenInvalidError(`iLink ${endpoint} returned HTTP 401`);
  throw new Error(`iLink ${endpoint} failed with HTTP ${response.status}`);
}

function checkCodes(endpoint: string, payload: Record<string, unknown>): void {
  for (const field of ['errcode', 'ret'] as const) {
    const code = payload[field];
    if (typeof code !== 'number' || code === 0) continue;
    if (code === SESSION_EXPIRED_CODE) {
      throw new IlinkTokenInvalidError(`iLink ${endpoint} rejected token (${field} ${code})`);
    }
    throw new Error(`iLink ${endpoint} failed with code ${code}`);
  }
}

async function readPayload<T>(endpoint: string, response: Response, schema: z.ZodType<T>): Promise<T> {
  await checkResponse(endpoint, response);
  const payload = await response.json() as Record<string, unknown>;
  checkCodes(endpoint, payload);
  const parsed = schema.safeParse(payload);
  if (!parsed.success) throw new Error(`iLink ${endpoint} returned an unexpected payload`);
  return parsed.data;
}

export class IlinkClient {
  readonly #fetch: typeof globalThis.fetch;
  readonly #baseUrl: string;

  constructor(options: IlinkClientOptions = {}) {
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#baseUrl = options.baseUrl ?? ILINK_BASE_URL;
  }

  async getBotQrcode(signal: AbortSignal): Promise<IlinkQrCode> {
    const url = new URL('/ilink/bot/get_bot_qrcode', this.#baseUrl);
    url.searchParams.set('bot_type', BOT_TYPE);
    const response = await this.#fetch(url, { method: 'GET', signal, redirect: 'error' });
    const payload = await readPayload('get_bot_qrcode', response, qrcodeSchema);
    return { qrcode: payload.qrcode, qrUrl: payload.qrcode_img_content };
  }

  async getQrcodeStatus(qrcode: string, signal: AbortSignal): Promise<IlinkQrStatus> {
    const url = new URL('/ilink/bot/get_qrcode_status', this.#baseUrl);
    url.searchParams.set('qrcode', qrcode);
    const response = await this.#fetch(url, {
      method: 'GET',
      headers: { 'iLink-App-ClientVersion': APP_CLIENT_VERSION },
      signal,
      redirect: 'error',
    });
    const payload = await readPayload('get_qrcode_status', response, qrcodeStatusSchema);
    if (payload.status !== 'confirmed') return { status: payload.status };
    return {
      status: 'confirmed',
      botToken: payload.bot_token,
      ilinkBotId: payload.ilink_bot_id,
      ilinkUserId: payload.ilink_user_id,
    };
  }

  async getUpdates(botToken: string, cursor: string, signal: AbortSignal): Promise<IlinkUpdates> {
    const url = new URL('/ilink/bot/getupdates', this.#baseUrl);
    const response = await this.#fetch(url, {
      method: 'POST',
      headers: authPostHeaders(botToken),
      body: JSON.stringify({
        get_updates_buf: cursor,
        base_info: { channel_version: CHANNEL_VERSION },
      }),
      signal,
      redirect: 'error',
    });
    const payload = await readPayload('getupdates', response, updatesSchema);
    return {
      msgs: payload.msgs.map(msg => ({
        ...(msg.from_user_id === undefined ? {} : { fromUserId: msg.from_user_id }),
        ...(msg.context_token === undefined ? {} : { contextToken: msg.context_token }),
      })),
      ...(payload.get_updates_buf === undefined ? {} : { cursor: payload.get_updates_buf }),
    };
  }

  async sendMessage(params: IlinkSendParams, signal: AbortSignal): Promise<void> {
    const url = new URL('/ilink/bot/sendmessage', this.#baseUrl);
    const response = await this.#fetch(url, {
      method: 'POST',
      headers: authPostHeaders(params.botToken),
      body: JSON.stringify({
        msg: {
          from_user_id: '',
          to_user_id: params.toUserId,
          client_id: `byok-${randomUUID()}`,
          message_type: 2,
          message_state: 2,
          context_token: params.contextToken,
          item_list: [{ type: 1, text_item: { text: params.text } }],
        },
        base_info: { channel_version: CHANNEL_VERSION },
      }),
      signal,
      redirect: 'error',
    });
    await checkResponse('sendmessage', response);
    // sendmessage may answer 200 with an empty body.
    const body = await response.text();
    if (body !== '') checkCodes('sendmessage', JSON.parse(body) as Record<string, unknown>);
  }
}
