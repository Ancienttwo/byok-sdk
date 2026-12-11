import { hash, type ApplicationRows, type LedgerState } from '@byok-sdk/server/execution-core';
import { stateOf, type CollaborationState } from '../model.js';
import type { Command, CommandPorts } from '../rules/commands.js';
import type { CommitResult } from '../commit.js';
import { classifyInbound, inboundKey, verified, type ChannelOptions, type InboundClass, type InboundMessage, type Principal, type PrincipalArg } from '../channel.js';
import { acceptDeliveryEcho, readbackDelivery, settleDelivery, startDelivery, unknownDelivery } from '../delivery.js';
import { supersededDeliveryIds } from '../delivery-superseded.js';
import { cleanReplyTokens, deliveryRoute, echoCandidates, refuseRoute, rememberFilteredInbound, rememberInbound } from '../delivery-routing.js';

export interface HostChannelContext {
  channel: ChannelOptions | undefined;
  ownerId: string;
  deliveryTimeoutMs: number;
  isClosed: () => boolean;
  now: () => number;
  snapshot: () => CollaborationState;
  write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  ownerOnly: (by: PrincipalArg, action: string, target: string) => Principal;
  commitOwner: (commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>) => CommitResult;
  turnOf: (result: CommitResult) => string;
  process: () => Promise<void>;
}

export async function receiveInboundMessage(
  ctx: HostChannelContext,
  message: InboundMessage,
): Promise<{ kind: InboundClass; id?: string }> {
  if (ctx.isClosed()) throw new Error('Bot Host is closed');
  const kind = classifyInbound(message, ctx.ownerId, ctx.channel?.self), { channel, conversation, platformMessageId, sender } = message;
  if (kind === 'echo') {
    // A send can be waiting for this echo. Do not queue it behind that send.
    ctx.write(s => {
      const state = stateOf(s.application), matches = echoCandidates(state, message);
      if (matches.length !== 1 || !acceptDeliveryEcho(matches[0]!, platformMessageId)) state.audit.push(`Delivery unmatched_echo: ${channel} ${platformMessageId}`.slice(0, 1024));
      cleanReplyTokens(s, state, ctx.now());
    });
    return { kind };
  }
  if (kind === 'owner_input') return ctx.exclusive(async () => {
    const principal = ctx.ownerOnly([sender], 'input', conversation.id);
    const key = inboundKey(message);
    const command: Command = { kind: 'receive', inbound: kind, key, botId: conversation.id, request: message.text, sender: principal.id };
    const result = ctx.commitOwner(hash(['receive', key]), command,
      (_s, state) => ({ remember: root => rememberInbound(state, message, root) }));
    await ctx.process();
    return { kind, id: ctx.turnOf(result) };
  });
  const who = verified(sender) ? ` ${sender.kind}:${sender.id}` : '';
  // A refused human message gets a durable inbound row too, so it never lacks a destination.
  const filtered = kind === 'unverified_sender' || kind === 'not_owner' ? kind : undefined;
  await ctx.exclusive(async () => ctx.write(s => {
    const state = stateOf(s.application);
    if (filtered) rememberFilteredInbound(state, message, filtered);
    state.audit.push(`Inbound ${kind}: ${channel} ${conversation.kind}:${conversation.id} ${platformMessageId}${who}`.slice(0, 1024));
  }));
  return { kind };
}

export async function flushChannelDeliveries(
  ctx: Pick<HostChannelContext, 'channel' | 'deliveryTimeoutMs' | 'now' | 'snapshot' | 'write'>,
): Promise<void> {
  const port = ctx.channel?.port;
  if (!port) return;
  const deliveries = ctx.snapshot().channel?.deliveries ?? {}, superseded = supersededDeliveryIds(deliveries);
  if (port.readback) for (const old of Object.values(deliveries).filter(row => row.state === 'unknown' && !superseded.has(row.id))) {
    try {
      const result = await port.readback(old.id);
      ctx.write(s => {
        const current = stateOf(s.application).channel?.deliveries ?? {}, row = current[old.id];
        if (row && !supersededDeliveryIds(current).has(row.id)) readbackDelivery(row, old.attempts, result, ctx.now());
      });
    } catch { continue; } // Missing readback evidence leaves this row unknown.
  }
  for (const old of Object.values(ctx.snapshot().channel?.deliveries ?? {})) {
    const claim = ctx.write(s => {
      const state = stateOf(s.application), row = state.channel!.deliveries[old.id]!;
      if (row.state !== 'pending' || (row.nextAttemptAt ?? 0) > ctx.now()) return;
      const route = deliveryRoute(state, row, ctx.now());
      if (!route) { refuseRoute(state, row); return; }
      if (startDelivery(row, ctx.now())) return { row, route };
    });
    if (!claim) continue;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('delivery_timeout')); }, ctx.deliveryTimeoutMs);
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => port.send({ deliveryId: claim.row.id, route: claim.route, body: claim.row.body }, controller.signal)), deadline,
      ]);
      ctx.write(s => settleDelivery(stateOf(s.application).channel!.deliveries[claim.row.id]!, claim.row.attempts, result, ctx.now()));
    } catch {
      // send has started: neither an exception nor a deadline proves absence.
      ctx.write(s => unknownDelivery(stateOf(s.application).channel!.deliveries[claim.row.id]!, claim.row.attempts,
        controller.signal.aborted ? 'send_timeout' : 'send_failed'));
    } finally { clearTimeout(timer); }
  }
  ctx.write(s => cleanReplyTokens(s, stateOf(s.application), ctx.now()));
}
