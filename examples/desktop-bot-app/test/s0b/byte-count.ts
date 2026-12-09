/**
 * Pure in-process byte-count report for the ADR-068 S0b O1 (a) projected toolset.
 * Computes exact UTF-8 bytes of compact JSON.stringify({ name, description, inputSchema })
 * matching `examples/desktop-bot-app/scripts/report-checks/tools-list.ts:38,63`.
 * Spawns no server and makes no network request.
 */
import catalogJson from './catalog.json' with { type: 'json' };
import {
  auditStrictModeSchema,
  LEGACY_TOOL_BUDGETS,
  LEGACY_TOTAL_BUDGET_BYTES,
  measureProjectedTools,
  projectSurfaceToolset,
  type CatalogDefinition,
} from './projection.ts';
import { validateDesktopEffectiveCatalog } from './validate-catalog.ts';

export function computeByteCountReport() {
  const catalog = catalogJson as unknown as CatalogDefinition;
  const catalogValidation = validateDesktopEffectiveCatalog(catalogJson);
  const tools = projectSurfaceToolset(catalog);
  const measurement = measureProjectedTools(tools, LEGACY_TOTAL_BUDGET_BYTES);

  const variants = {
    defaultAnyOfCompactDefs: measurement.totalToolBytes,
    typeArrayCompactDefs: measureProjectedTools(
      projectSurfaceToolset(catalog, { nullablePrimitives: 'type-array', compactDefs: true }),
      LEGACY_TOTAL_BUDGET_BYTES,
    ).totalToolBytes,
    anyOfVerboseDefs: measureProjectedTools(
      projectSurfaceToolset(catalog, { nullablePrimitives: 'anyOf', compactDefs: false }),
      LEGACY_TOTAL_BUDGET_BYTES,
    ).totalToolBytes,
    withoutComponentDeduplication: measureProjectedTools(
      projectSurfaceToolset(catalog, { deduplicateIdenticalComponents: false }),
      LEGACY_TOTAL_BUDGET_BYTES,
    ).totalToolBytes,
  };

  const audits = tools.map(tool => ({
    name: tool.name,
    ...auditStrictModeSchema(tool.inputSchema),
  }));

  return {
    catalogId: catalog.catalogId,
    componentCount: Object.keys(catalog.components).length,
    catalogValid: catalogValidation.ok,
    catalogIssues: catalogValidation.issues,
    measurement,
    variants,
    legacyBudgets: LEGACY_TOOL_BUDGETS,
    audits,
  };
}

if (import.meta.main) {
  const report = computeByteCountReport();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const { measurement, variants } = report;
    console.log(`Catalog: ${report.catalogId} (${report.componentCount} components, valid=${report.catalogValid})`);
    console.log('');
    console.log('| Tool | Entry bytes | `inputSchema` | `description` | Strict OK | Max obj depth | `anyOf` branches | `$defs` |');
    console.log('| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |');
    for (const tool of measurement.tools) {
      const audit = report.audits.find(a => a.name === tool.name)!;
      console.log(
        `| \`${tool.name}\` | ${tool.toolBytes.toLocaleString('en-US')} | ${tool.inputSchemaBytes.toLocaleString('en-US')} | ${tool.descriptionBytes.toLocaleString('en-US')} | ${audit.ok ? 'yes' : 'NO'} | ${audit.maxObjectDepth} | ${audit.componentAnyOfBranches} | ${audit.defsCount} |`,
      );
    }
    const pct = ((measurement.totalToolBytes / measurement.budgetBytes) * 100).toFixed(1);
    const sign = measurement.deltaBytes <= 0 ? '' : '+';
    console.log(
      `| **Total** | **${measurement.totalToolBytes.toLocaleString('en-US')}** | **${measurement.totalInputSchemaBytes.toLocaleString('en-US')}** | **${measurement.totalDescriptionBytes.toLocaleString('en-US')}** | ${report.audits.every(a => a.ok) ? 'yes' : 'NO'} | | | |`,
    );
    console.log('');
    console.log(
      `Budget (legacy 4 tools): ${measurement.budgetBytes.toLocaleString('en-US')} B ` +
      `(delta: ${sign}${measurement.deltaBytes.toLocaleString('en-US')} B, ${pct}% of budget, withinBudget=${measurement.withinBudget})`,
    );
    console.log('Lossless encoding comparison:');
    console.log(`- Default (anyOf nullable + CSE compact $defs + branch dedup): ${variants.defaultAnyOfCompactDefs.toLocaleString('en-US')} B`);
    console.log(`- Type-array nullable (["T","null"]) + CSE compact $defs:      ${variants.typeArrayCompactDefs.toLocaleString('en-US')} B`);
    console.log(`- Verbose $defs keys (anyOf nullable + CSE + branch dedup):    ${variants.anyOfVerboseDefs.toLocaleString('en-US')} B`);
    console.log(`- Without identical-component branch deduplication:            ${variants.withoutComponentDeduplication.toLocaleString('en-US')} B`);
  }
}
