import { isDeepStrictEqual } from 'node:util';
import type { DaemonTaskMcpObservation, DaemonTaskMcpObservations } from '@byok-sdk/client';
import { isPlainObject, type SnapshotRef } from '../../widgets/spec.ts';
import type { WidgetOutcome } from '../../widgets/types.ts';
import { refuseWidget } from '../store/store.ts';

export const snapshotRefUnavailable = () => refuseWidget(
  'snapshot_ref_unavailable', 'unavailable', '/snapshotRef', 'The task cannot supply this snapshot',
);
export const snapshotRefUnresolved = () => refuseWidget(
  'snapshot_ref_unresolved', 'unresolved', '/snapshotRef', 'No matching data tool result was found in this task',
);

const invalidPayload = () => refuseWidget(
  'snapshot_invalid', 'invalid-payload', '', 'The data tool result must provide a structured payload or one JSON text item',
);

/** D5 rules 1–3. The daemon records only root-agent, direct MCP observations from the frozen task configuration. */
export function resolveSnapshot(observations: DaemonTaskMcpObservations, ref: SnapshotRef): WidgetOutcome<unknown> | { afterRevision: number } {
  if (observations.status !== 'active') return snapshotRefUnavailable();
  const { entries, revision, toolsetServers } = observations;
  const binding = toolsetServers[ref.server];
  if (binding === undefined) return snapshotRefUnresolved();
  if (binding.exposure === 'search') return snapshotRefUnavailable();

  const sameTool = ({ mcp }: DaemonTaskMcpObservation) => mcp.server === ref.server && mcp.tool === ref.tool;
  let matched: Extract<DaemonTaskMcpObservation, { type: 'tool_use' }> | undefined;
  let uncertain = false;
  for (const entry of entries) {
    if (entry.type !== 'tool_use' || !sameTool(entry)) continue;
    if (entry.payloadOmitted || !isPlainObject(entry.input)) {
      uncertain = true;
    } else if (isDeepStrictEqual(entry.input, ref.input)) {
      if (matched !== undefined) {
        return refuseWidget('snapshot_ref_ambiguous', 'ambiguous', '/snapshotRef', 'More than one data tool call matches this reference');
      }
      matched = entry;
    }
  }
  if (uncertain) return snapshotRefUnavailable();
  if (matched === undefined) return { afterRevision: revision };

  const { toolCallId } = matched;
  if (toolCallId === undefined) return snapshotRefUnavailable();
  let result: Extract<DaemonTaskMcpObservation, { type: 'tool_result' }> | undefined;
  for (const entry of entries) {
    if (entry === matched || entry.toolCallId !== toolCallId) continue;
    if (entry.type !== 'tool_result' || result !== undefined) return snapshotRefUnavailable();
    result = entry;
  }
  if (result === undefined) return { afterRevision: revision };

  // The index marks events beyond min(maxInlineEventBytes, 64 KiB) as omitted before it retains any payload.
  if (result.payloadOmitted || !sameTool(result) || result.isError !== false) return snapshotRefUnavailable();
  const { output } = result;
  if (!isPlainObject(output) || !Array.isArray(output.content)) return snapshotRefUnavailable();
  if (Object.hasOwn(output, 'structuredContent')) return { ok: true, value: output.structuredContent };
  const [item] = output.content;
  if (output.content.length !== 1 || !isPlainObject(item) || item.type !== 'text' || typeof item.text !== 'string') return invalidPayload();
  try {
    return { ok: true, value: JSON.parse(item.text) as unknown };
  } catch {
    return invalidPayload();
  }
}
