import type { BridgeMethods, HostState } from '../../bridge/protocol.ts';
import type { Draft } from '../conversation/view.ts';
import type { PhoneRemoteMethod, RemoteBridgeEvent, RemoteCallResult } from './remote-bridge.ts';

const REDACTED = '[REDACTED]';

const AUTH_EVENTS = new Set(['watch.auth', 'google.auth', 'feishu.auth', 'dingtalk.auth']);

const AUTH_CHALLENGE_KEYS = new Set([
  'verificationurl',
  'verificationuri',
  'verificationuricomplete',
  'usercode',
  'devicecode',
  'loginchallenge',
  'authchallenge',
  'pairingsecret',
]);

const AUTH_MATERIAL_KEYS = new Set([
  ...AUTH_CHALLENGE_KEYS,
  'authorization',
  'auth',
  'authentication',
  'bearer',
  'bearertoken',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'csrftoken',
  'authtoken',
  'oauthtoken',
  'token',
  'secret',
  'clientsecret',
  'webhooksecret',
  'secretonce',
  'inboxkey',
  'apikey',
  'privatekey',
  'secretkey',
  'accesskey',
  'signingkey',
  'encryptionkey',
  'masterkey',
  'sessionkey',
  'hmackey',
  'authkey',
  'password',
  'passwd',
  'passphrase',
  'cookie',
  'setcookie',
  'credential',
  'credentials',
  'oauth',
]);

const DRAFT_STATES: ReadonlySet<Draft['state']> = new Set(['open', 'overflow', 'gap', 'failed']);

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizeKey = (key: string): string => key.replace(/[-_]/g, '').toLowerCase();

const isVerificationUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username !== '' || parsed.password !== '') return true;
    if (/(?:oauth2?\/(?:device|authorize|auth|token|callback)|device\/code|login\/device|\/device(?:\/|$)|\/oauth(?:\/|$)|\/activate(?:\/|$))/i.test(parsed.pathname)) {
      return true;
    }
    for (const param of ['user_code', 'device_code', 'verification_uri', 'verification_uri_complete', 'access_token', 'refresh_token', 'id_token', 'client_secret', 'pairing_secret', 'code_challenge']) {
      if (parsed.searchParams.has(param)) return true;
    }
    return false;
  } catch {
    return /(?:oauth2?\/device|verification_uri|user_code=|device_code=|access_token=|refresh_token=|pairing_secret=)/i.test(rawUrl);
  }
};

export function sanitizeAuthString(input: string): string {
  let out = input;
  out = out.replace(/\bAuthorization\s*:\s*(?:Bearer|Basic|Token|ApiKey)\s+\S+/gi, `Authorization: ${REDACTED}`);
  out = out.replace(/\bBearer\s+(?!(?:token|auth|authentication|authorization|scheme|header|credentials?|only|mode|type|format)\b)[A-Za-z0-9._~+/=-]{4,}/gi, `Bearer ${REDACTED}`);
  out = out.replace(/\bbyok_mcp_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, REDACTED);
  out = out.replace(/\bbyok_[a-z0-9_]+_[A-Za-z0-9._-]{8,}/g, REDACTED);
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, REDACTED);
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pou]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g, REDACTED);
  out = out.replace(/https?:\/\/[^\s"'<>()]+/gi, url => (isVerificationUrl(url) ? REDACTED : url));
  out = out.replace(/\b(?:user_code|userCode|device_code|deviceCode|pairing_secret|pairingSecret|access_token|accessToken|refresh_token|refreshToken|id_token|idToken|bearer_token|bearerToken|client_secret|clientSecret|api_key|apiKey|secret_once|secretOnce)\s*[:=]\s*["']?[^\s"',;}{]+["']?/gi, REDACTED);
  return out;
}

function isAuthChallengeObject(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (typeof value.event === 'string' && AUTH_EVENTS.has(value.event)) return true;
  if (typeof value.kind === 'string' && AUTH_EVENTS.has(value.kind)) return true;
  for (const key of Object.keys(value)) {
    if (AUTH_CHALLENGE_KEYS.has(normalizeKey(key))) return true;
  }
  if (value.mode === 'device-code' && (value.state === 'challenge' || value.state === 'starting' || value.status === 'challenge')) {
    return true;
  }
  return false;
}

function sanitizeValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return sanitizeAuthString(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    const sanitized: unknown[] = [];
    for (const item of value) {
      if (isAuthChallengeObject(item)) continue;
      sanitized.push(sanitizeValue(item, seen));
    }
    return sanitized;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === '__proto__') continue;
    if (AUTH_MATERIAL_KEYS.has(normalizeKey(key))) continue;
    if (isAuthChallengeObject(entry)) continue;
    out[key] = sanitizeValue(entry, seen);
  }
  return out;
}

function sanitizeHostState(raw: unknown): HostState | null {
  if (!isPlainRecord(raw) || isAuthChallengeObject(raw)) return null;
  if (typeof raw.pid !== 'number' || !Number.isFinite(raw.pid)) return null;
  if (raw.state === 'starting') return { state: 'starting', pid: raw.pid };
  if (raw.state === 'running' && typeof raw.activeWork === 'number' && Number.isFinite(raw.activeWork)) {
    return { state: 'running', pid: raw.pid, activeWork: raw.activeWork };
  }
  if (raw.state === 'stopped' && typeof raw.reason === 'string' && typeof raw.storeRefused === 'boolean') {
    return {
      state: 'stopped',
      pid: raw.pid,
      reason: sanitizeAuthString(raw.reason),
      storeRefused: raw.storeRefused,
      ...(raw.storeNotBound === true ? { storeNotBound: true as const } : {}),
    };
  }
  return null;
}

/**
 * Closed outbound sanitizer for pushed `RemoteBridgeEvent`s: accepts only the closed
 * `state` / `changed` / `draft` event shapes, strips unknown properties, redacts embedded
 * auth material, and drops any login/auth challenge event (such as `watch.auth`).
 */
export function sanitizePhoneBridgeEvent(event: unknown): RemoteBridgeEvent | null {
  if (!isPlainRecord(event) || 'event' in event || isAuthChallengeObject(event)) return null;
  if (event.kind === 'state') {
    const state = sanitizeHostState(event.state);
    return state === null ? null : { kind: 'state', state };
  }
  if (event.kind === 'changed' && typeof event.seq === 'number' && Number.isFinite(event.seq)) {
    return { kind: 'changed', seq: event.seq };
  }
  if (
    event.kind === 'draft'
    && typeof event.botId === 'string'
    && typeof event.threadId === 'string'
    && typeof event.turnId === 'string'
    && typeof event.revision === 'number'
    && Number.isFinite(event.revision)
    && isPlainRecord(event.draft)
    && !isAuthChallengeObject(event.draft)
    && typeof event.draft.text === 'string'
    && typeof event.draft.state === 'string'
    && DRAFT_STATES.has(event.draft.state as Draft['state'])
  ) {
    return {
      kind: 'draft',
      botId: event.botId,
      threadId: event.threadId,
      turnId: event.turnId,
      revision: event.revision,
      draft: {
        text: sanitizeAuthString(event.draft.text),
        state: event.draft.state as Draft['state'],
        ...(typeof event.draft.error === 'string' ? { error: sanitizeAuthString(event.draft.error) } : {}),
      },
    };
  }
  return null;
}

/**
 * Closed outbound sanitizer for RPC replies sent to a phone client: refuses top-level auth
 * challenges and strips nested auth material, verification URLs, and bearer tokens.
 */
export function sanitizePhoneCallResult<M extends PhoneRemoteMethod>(result: RemoteCallResult<M>): RemoteCallResult<M> {
  if (!result.ok) {
    if (result.code === 'remote_method_forbidden') {
      return {
        ok: false,
        code: 'remote_method_forbidden',
        message: sanitizeAuthString(result.message),
        setupHint: result.setupHint,
      };
    }
    return { ok: false, code: result.code, message: sanitizeAuthString(result.message) };
  }
  if (isAuthChallengeObject(result.result)) {
    return { ok: false, code: 'method_failed', message: 'Outbound response blocked by phone sanitizer' };
  }
  const sanitized = sanitizeValue(result.result);
  if (
    isPlainRecord(result.result)
    && Object.keys(result.result).length > 0
    && isPlainRecord(sanitized)
    && Object.keys(sanitized).length === 0
  ) {
    return { ok: false, code: 'method_failed', message: 'Outbound response blocked by phone sanitizer' };
  }
  return { ok: true, result: sanitized as BridgeMethods[M]['result'] };
}
