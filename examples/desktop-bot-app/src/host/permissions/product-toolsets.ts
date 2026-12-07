import type { DaemonConfig, HostMcpToolRule } from '@byok-sdk/client';
import type { RequestOrigin } from '@byok-sdk/protocol';
import type { LockedToolsetView, ProductReservedToolsetSpec } from './types.ts';

export const PRODUCT_TOOLSET_ORIGINS = ['local', 'cloud'] as const;

/** Resolve immutable product rows and the daemon's registry from the same declarations. */
export function productToolsetPolicy(specs: readonly ProductReservedToolsetSpec[],
  reservedNames: readonly string[]) {
  const configs: NonNullable<DaemonConfig['hostReservedToolsets']> = Object.create(null);
  const names = new Set(reservedNames);
  const requiredIds: string[] = [];
  const selectableIds: string[] = [];
  const mcpToolRules: Record<RequestOrigin, HostMcpToolRule[]> = { local: [], cloud: [] };
  const rows = specs.map((spec): LockedToolsetView => {
    const config = structuredClone(spec.config);
    const servers = Object.entries(config.mcpServers);
    const own = new Set([spec.id, ...servers.map(([name]) => name)]);
    if ([...own].some(name => names.has(name))) throw new Error('Product MCP toolsets use a reserved or duplicate id or server name');
    for (const name of own) names.add(name);

    const origins = [...new Set(spec.allowedOrigins ?? PRODUCT_TOOLSET_ORIGINS)];
    if (origins.some(origin => !PRODUCT_TOOLSET_ORIGINS.includes(origin))) throw new Error('Invalid product MCP toolset origin');
    configs[spec.id] = config;
    if (origins.includes('local')) {
      (spec.attachment === 'all_bots' ? requiredIds : selectableIds).push(spec.id);
    }
    // ADR-058 D1: only the product's declared tools are classified as reads.
    for (const [name, server] of servers) {
      for (const tool of server.approveTools ?? []) {
        const rule: HostMcpToolRule = { server: name, tool, access: 'read', decision: spec.allowWithoutAsking ? 'allow' : 'ask' };
        for (const origin of origins) mcpToolRules[origin].push(rule);
      }
    }
    return {
      id: spec.id, label: spec.label, ...(spec.description === undefined ? {} : { description: spec.description }),
      source: 'product', locked: true, readOnly: true, attachment: spec.attachment, allowedOrigins: origins,
      servers: servers.map(([name, server]) => ({ name, transport: 'url' in server ? 'http' : 'stdio', approveTools: server.approveTools ?? [] })),
    };
  });
  return { configs, names: [...names], requiredIds, selectableIds, rows, mcpToolRules };
}

export type ProductToolsetPolicy = ReturnType<typeof productToolsetPolicy>;
