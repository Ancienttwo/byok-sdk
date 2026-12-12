import type { HostMcpToolRule } from '@byok-sdk/client';
import {
  BROWSER_TOOLSET_ID, BROWSER_TOOL_SPECS, DESKTOP_TOOLSET_ID, DESKTOP_TOOL_SPECS, type EffectToolSpec,
} from '../../effects/protocol.ts';
import type { ProductToolsetPolicy } from './product-toolsets.ts';
import type { HostToolView, ToolDecision } from './types.ts';

export type { HostToolView, ToolDecision } from './types.ts';

export const TOOL_DECISIONS = ['allow', 'ask', 'deny'] as const satisfies readonly ToolDecision[];

/** The owner's overrides keyed by `${server}/${tool}`; a tool without one keeps its classified default. */
export type ToolDecisionOverrides = Readonly<Record<string, ToolDecision>>;

export const toolKey = (server: string, tool: string): string => `${server}/${tool}`;

/** The single holder of the owner's overrides, read by every offer's rule list and replaced by `permissions.setToolDecision`. */
export interface ToolDecisionStore {
  current(): ToolDecisionOverrides;
  replace(next: ToolDecisionOverrides): void;
}

export function toolDecisionStore(initial: ToolDecisionOverrides): ToolDecisionStore {
  let overrides = Object.freeze({ ...initial });
  return { current: () => overrides, replace: next => { overrides = Object.freeze({ ...next }); } };
}

/** Effects tools always run unless the owner says otherwise; their runner asks per site/app and for high-risk steps. */
const EFFECTS_DEFAULT: ToolDecision = 'allow';

/** Every Host-known MCP tool the owner can set a decision for, in display order. */
export function hostToolCatalog(product: Pick<ProductToolsetPolicy, 'rows' | 'mcpToolRules'>, overrides: ToolDecisionOverrides): HostToolView[] {
  const effects = (family: 'browser' | 'desktop', server: string, specs: Readonly<Record<string, EffectToolSpec>>): HostToolView[] =>
    Object.values(specs).map(spec => ({
      server, tool: spec.name, family, toolsetId: server, access: spec.access, defaultDecision: EFFECTS_DEFAULT,
      decision: overrides[toolKey(server, spec.name)] ?? EFFECTS_DEFAULT,
    }));
  const productRules = new Map(product.mcpToolRules
    .map(rule => [toolKey(rule.server, rule.tool), rule]));
  const products = product.rows.flatMap(row => row.servers.flatMap(server => server.approveTools.flatMap(tool => {
    const rule = productRules.get(toolKey(server.name, tool));
    if (!rule) return [];
    const defaultDecision = rule.decision ?? 'ask';
    return [{
      server: server.name, tool, family: 'product' as const, toolsetId: row.id, access: rule.access ?? 'write',
      defaultDecision, decision: overrides[toolKey(server.name, tool)] ?? defaultDecision,
    }];
  })));
  return [
    ...effects('browser', BROWSER_TOOLSET_ID, BROWSER_TOOL_SPECS),
    ...effects('desktop', DESKTOP_TOOLSET_ID, DESKTOP_TOOL_SPECS),
    ...products,
  ];
}

/** Applies the owner's decisions to the declared product tool rules. */
export function productToolRules(rules: readonly HostMcpToolRule[], overrides: ToolDecisionOverrides): HostMcpToolRule[] {
  return rules.map(rule => {
    const decision = overrides[toolKey(rule.server, rule.tool)];
    return Object.freeze(decision === undefined ? rule : { ...rule, decision });
  });
}

/** Identifies a normal-risk Host MCP tool approval that an owner per-tool `allow` rule governs. */
export interface ApprovalToolTarget {
  readonly server: string;
  readonly tool: string;
}

/**
 * Matches an approval summary emitted by the Host MCP gateway (`Authorize MCP tool <server>/<tool>?`) against the
 * Host's known tool catalog, excluding `high-risk` tools that per-tool `allow` never auto-approves.
 */
export function approvalToolTarget(
  summary: string,
  product: Pick<ProductToolsetPolicy, 'rows' | 'mcpToolRules'>,
): ApprovalToolTarget | undefined {
  const match = hostToolCatalog(product, {}).find(row =>
    row.access !== 'high-risk' && `Authorize MCP tool ${row.server}/${row.tool}?` === summary);
  return match ? { server: match.server, tool: match.tool } : undefined;
}
