/**
 * Controlled MCP endpoint registration, `HostMcpToolRule` policy, and Host loopback authentication for browser
 * (`agent-browser`) and desktop (`cua-driver`) effects (ADR-058 D1, D3, D4, D8).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { HostMcpToolRule, HostReservedToolsetConfig } from '@byok-sdk/client';
import { parseTaskAssertionEnvelope } from '@byok-sdk/core';
import type { ByokServer } from '@byok-sdk/server';
import {
  BROWSER_TOOLSET_ID, BROWSER_TOOL_SPECS, DESKTOP_TOOLSET_ID, DESKTOP_TOOL_SPECS, EFFECTS_BRIDGE_TOKEN_ENV,
  EFFECTS_MCP_SUBCOMMAND, EFFECTS_TOOLSET_AUDIENCE, type EffectKind, type EffectToolSpec,
} from '../../effects/protocol.ts';
import type { RunnerCommand } from './runner-process.ts';

/** Per-tool user override map keyed by `${server}/${tool}` (`allow` | `ask` | `deny`). */
export type EffectsToolDecisionOverrides = Readonly<Record<string, 'allow' | 'ask' | 'deny'>>;

/** Fresh 256-bit per-Host bridge secret injected only into the gateway-spawned MCP proxy via `hostReservedToolsets`. */
export function createEffectsBridgeToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Host-reserved toolset definitions for `DaemonConfig.hostReservedToolsets` (attached only to ordinary reader offers
 * via `DaemonConfig.readerToolsetDefaults`, never to `main`, ADR-058 D1 & D3).
 */
export function effectsReservedToolsets(
  runner: RunnerCommand,
  serverUrl: string,
  bridgeToken: string,
): Record<string, HostReservedToolsetConfig> {
  const entry = (kind: EffectKind): HostReservedToolsetConfig => {
    const serverName = kind === 'browser' ? BROWSER_TOOLSET_ID : DESKTOP_TOOLSET_ID;
    return {
      exposure: 'direct',
      mcpServers: {
        [serverName]: {
          command: runner.command,
          args: [...runner.args, EFFECTS_MCP_SUBCOMMAND, kind, serverUrl],
          env: { [EFFECTS_BRIDGE_TOKEN_ENV]: bridgeToken },
          taskContext: true,
        },
      },
    };
  };
  return {
    [BROWSER_TOOLSET_ID]: entry('browser'),
    [DESKTOP_TOOLSET_ID]: entry('desktop'),
  };
}

/**
 * Classifies every exposed browser and desktop tool for `DaemonConfig.resolveOfferOptions` (`HostMcpToolRule`).
 * - Read tools: `access: 'read', decision: 'allow'`
 * - Routine write tools: `access: 'write', decision: 'allow'` at the gateway so `main` read-only offers hide/block
 *   them and unknown tools still default to write -> ask, while reader offers delegate per-site/per-app first-use
 *   grants and irreversible action prompts to the effects runner via `Daemon.requestToolAuthorization` (ADR-058 D1).
 *   An explicit user `'ask'` or `'deny'` override is enforced immediately at the gateway.
 * - Unconditionally high-risk tools (`kill_app`): `access: 'high-risk', decision: 'ask'` (or `'deny'` if overridden).
 */
export function effectsMcpToolRules(overrides: EffectsToolDecisionOverrides = {}): readonly HostMcpToolRule[] {
  const build = (server: string, specs: Readonly<Record<string, EffectToolSpec>>): HostMcpToolRule[] =>
    Object.values(specs).map(spec => {
      const override = overrides[`${server}/${spec.name}`];
      const decision: HostMcpToolRule['decision'] = spec.access === 'high-risk'
        ? (override === 'deny' ? 'deny' : 'ask')
        : (override ?? 'allow');
      return Object.freeze({ server, tool: spec.name, access: spec.access, decision });
    });
  return Object.freeze([
    ...build(BROWSER_TOOLSET_ID, BROWSER_TOOL_SPECS),
    ...build(DESKTOP_TOOLSET_ID, DESKTOP_TOOL_SPECS),
  ]);
}

export interface VerifiedEffectsBridgeCall {
  readonly taskId: string;
  readonly botId: string;
  readonly agentRef: { readonly agentId: string; readonly profileRevision: string };
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface VerifyEffectsBridgeInput {
  readonly request: Request;
  readonly kind: EffectKind;
  readonly bridgeToken: string;
  readonly server: Pick<ByokServer, 'tasks'>;
  readonly expectedIssuer: string;
  readonly expectedProductId: string;
  readonly expectedDeviceId: string | undefined;
  readonly replay: Map<string, number>;
  readonly now?: () => number;
}

function bearerMatches(header: string | null, expectedToken: string): boolean {
  if (!header || !header.startsWith('Bearer ')) return false;
  const presented = Buffer.from(header.slice(7), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

/**
 * Authenticates one loopback POST from the controlled effects MCP proxy:
 * 1. Constant-time bridge token check (only the gateway-spawned proxy holds it; runtimes never see it).
 * 2. Strict `TaskAssertionEnvelopeV1` parsing + issuer/productId/audience/toolsetId/deviceId/expiry/single-use JTI.
 * 3. Server durable `attempt` + `offer` check proving the task is active, non-cancelled, and a `memory-reader` offer
 *    (never `main`), binding `botId` strictly from the frozen `agentRef`.
 */
export async function verifyEffectsBridgeRequest(
  input: VerifyEffectsBridgeInput,
): Promise<{ readonly ok: true; readonly call: VerifiedEffectsBridgeCall } | { readonly ok: false; readonly status: 400 | 401 | 403; readonly error: string }> {
  if (!bearerMatches(input.request.headers.get('authorization'), input.bridgeToken)) {
    return { ok: false, status: 401, error: 'unauthorized' };
  }
  const body: unknown = await input.request.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'bad_envelope' };
  }
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !Object.hasOwn(record, 'assertion') || typeof record.tool !== 'string'
    || typeof record.arguments !== 'object' || record.arguments === null || Array.isArray(record.arguments)) {
    return { ok: false, status: 400, error: 'bad_envelope' };
  }

  let claims;
  try {
    claims = parseTaskAssertionEnvelope(record.assertion).protected;
  } catch {
    return { ok: false, status: 401, error: 'assertion_invalid' };
  }
  const expectedToolset = input.kind === 'browser' ? BROWSER_TOOLSET_ID : DESKTOP_TOOLSET_ID;
  const nowMs = (input.now ?? Date.now)();
  const issuedAtMs = Date.parse(claims.issuedAt);
  const expiresAtMs = Date.parse(claims.expiresAt);
  if (
    input.expectedDeviceId === undefined
    || claims.issuer !== input.expectedIssuer
    || claims.productId !== input.expectedProductId
    || claims.audience !== EFFECTS_TOOLSET_AUDIENCE
    || claims.toolsetId !== expectedToolset
    || claims.deviceId !== input.expectedDeviceId
    || !Number.isFinite(issuedAtMs)
    || !Number.isFinite(expiresAtMs)
    || expiresAtMs <= nowMs
    || issuedAtMs > nowMs + 60_000
  ) {
    return { ok: false, status: 401, error: 'assertion_invalid' };
  }

  // Prune expired JTIs and enforce single-use replay protection.
  for (const [jti, exp] of input.replay) {
    if (exp <= nowMs) input.replay.delete(jti);
  }
  if (input.replay.has(claims.jti)) {
    return { ok: false, status: 401, error: 'assertion_replayed' };
  }

  const [attempt, offer] = await Promise.all([
    input.server.tasks.attempt(claims.taskId),
    input.server.tasks.offer(claims.taskId),
  ]);
  if (
    attempt === undefined
    || offer === undefined
    || attempt.deviceId !== input.expectedDeviceId
    || attempt.cancellation !== undefined
    || (attempt.status !== 'claimed' && attempt.status !== 'running')
    || attempt.agentRef.agentId !== claims.agentRef.agentId
    || attempt.agentRef.profileRevision !== claims.agentRef.profileRevision
    || offer.deviceId !== input.expectedDeviceId
    || offer.payload.agentRef.agentId !== claims.agentRef.agentId
    || offer.payload.agentRef.profileRevision !== claims.agentRef.profileRevision
  ) {
    return { ok: false, status: 401, error: 'task_inactive' };
  }
  if (offer.payload.homeAccess !== 'memory-reader') {
    return { ok: false, status: 403, error: 'effects_require_reader_offer' };
  }

  input.replay.set(claims.jti, expiresAtMs);
  return {
    ok: true,
    call: {
      taskId: claims.taskId,
      botId: attempt.agentRef.agentId,
      agentRef: { agentId: attempt.agentRef.agentId, profileRevision: attempt.agentRef.profileRevision },
      tool: record.tool,
      arguments: record.arguments as Readonly<Record<string, unknown>>,
    },
  };
}
