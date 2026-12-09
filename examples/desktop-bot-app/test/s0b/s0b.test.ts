import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { measureToolsList } from '../../scripts/report-checks/tools-list.ts';
import catalogJson from './catalog.json' with { type: 'json' };
import { computeByteCountReport } from './byte-count.ts';
import {
  auditStrictModeSchema,
  LEGACY_TOTAL_BUDGET_BYTES,
  measureProjectedTools,
  normalizeCreateSurfaceArgs,
  normalizeEditSurfaceArgs,
  projectListSurfaces,
  projectReadSurface,
  projectSurfaceToolset,
  type CatalogDefinition,
  type StoredSurfaceRecord,
} from './projection.ts';
import {
  validateAgainstA2uiCatalogDefinition,
  validateDesktopEffectiveCatalog,
  validateJsonAgainstSchema,
  type JsonObject,
} from './validate-catalog.ts';

const EXPECTED_FINANCE_COMPONENTS = [
  'MetricCompare',
  'StatementChart',
  'PriceChart',
  'PriceTrend',
  'RelativeTrend',
  'FinancialTrend',
  'Shareholding',
  'PeerComparison',
  'MetricTable',
  'EventTimeline',
  'ChangeList',
  'KpiStrip',
  'ValuationSensitivity',
] as const;

const EXPECTED_BASE_AND_REPORT_COMPONENTS = [
  'ReportRoot',
  'Section',
  'Grid',
  'Tabs',
  'TabPanel',
  'Narrative',
  'Callout',
  'FilterBar',
  'Text',
  'KeyValue',
  'Table',
  'ItemList',
  'Badge',
  'Status',
  'Progress',
  'MetricTiles',
  'LinkList',
  'Choice',
  'Form',
  'ConfirmAction',
] as const;

function cloneCatalog(): JsonObject {
  return structuredClone(catalogJson) as JsonObject;
}

describe('effective desktop catalog.json (A2UI v1.0 + D3.1 + D4)', () => {
  test('validates cleanly against upstream A2UI v1.0 catalog_definition.json and D3.1/D4 policy', () => {
    const a2uiResult = validateAgainstA2uiCatalogDefinition(catalogJson);
    expect(a2uiResult.issues).toEqual([]);
    expect(a2uiResult.ok).toBe(true);

    const desktopResult = validateDesktopEffectiveCatalog(catalogJson);
    expect(desktopResult.issues).toEqual([]);
    expect(desktopResult.ok).toBe(true);
  });

  test('covers all 33 components across base widgets, Host-bound finance, and report layout', () => {
    const names = Object.keys(catalogJson.components);
    expect(names).toHaveLength(33);
    expect(new Set(names)).toEqual(new Set([...EXPECTED_BASE_AND_REPORT_COMPONENTS, ...EXPECTED_FINANCE_COMPONENTS]));

    for (const financeName of EXPECTED_FINANCE_COMPONENTS) {
      const def = catalogJson.components[financeName] as JsonObject;
      const ext = ((def.metadata as JsonObject).extensions as JsonObject).com_aimpact_genui as JsonObject;
      expect(ext.hostBound).toBe(true);
      expect(ext.dataProp).toBe('snapshot');
      expect(ext.citable).toBe(true);
      expect(ext.asOf).toBe('/asOf');
      expect(Array.isArray(ext.evidence) && (ext.evidence as string[]).length > 0).toBe(true);
    }
  });

  test('rejects broken catalogs violating A2UI catalog_definition, D3.1, or D4 rules', () => {
    // 1. Reserved Surface component name
    const withSurface = cloneCatalog();
    (withSurface.components as JsonObject).Surface = { type: 'object', properties: { component: { const: 'Surface' } }, required: ['component'] };
    expect(validateAgainstA2uiCatalogDefinition(withSurface).ok).toBe(false);

    // 2. Top-level oneOf on a ComponentDefinition
    const withTopOneOf = cloneCatalog();
    ((withTopOneOf.components as JsonObject).Text as JsonObject).oneOf = [{ type: 'object' }];
    expect(validateAgainstA2uiCatalogDefinition(withTopOneOf).ok).toBe(false);

    // 3. Invalid UAX #31 extension key (hyphen forbidden)
    const badExtKey = cloneCatalog();
    (((badExtKey.metadata as JsonObject).extensions) as JsonObject)['com-invalid'] = {};
    expect(validateAgainstA2uiCatalogDefinition(badExtKey).ok).toBe(false);

    // 4. LeafDefinition declaring a component schema (properties.component.const)
    const badLeaf = cloneCatalog();
    (badLeaf.$defs as JsonObject).SneakyComp = {
      type: 'object',
      properties: { component: { const: 'Sneaky' } },
    };
    expect(validateAgainstA2uiCatalogDefinition(badLeaf).ok).toBe(false);

    // 5. Missing $defs.anyFunction
    const missingAnyFn = cloneCatalog();
    delete (missingAnyFn.$defs as JsonObject).anyFunction;
    expect(validateAgainstA2uiCatalogDefinition(missingAnyFn).ok).toBe(false);

    // 6. D4 forbidden component (TextField)
    const withTextField = cloneCatalog();
    (withTextField.components as JsonObject).TextField = {
      type: 'object',
      properties: { component: { const: 'TextField' } },
      required: ['component'],
    };
    expect(validateDesktopEffectiveCatalog(withTextField).ok).toBe(false);

    // 7. D3.1 extra key in com_aimpact_genui declaration
    const extraDeclKey = cloneCatalog();
    ((((extraDeclKey.components as JsonObject).KpiStrip as JsonObject).metadata as JsonObject).extensions as JsonObject).com_aimpact_genui = {
      hostBound: true,
      dataProp: 'snapshot',
      evidence: ['/items/*/value'],
      citable: true,
      sourceServer: 'forbidden-in-catalog',
    };
    expect(validateDesktopEffectiveCatalog(extraDeclKey).ok).toBe(false);

    // 8. D3.1 numeric prop on a Host-bound component
    const numericHostBound = cloneCatalog();
    (((numericHostBound.components as JsonObject).KpiStrip as JsonObject).properties as JsonObject).maxRows = { type: 'integer' };
    expect(validateDesktopEffectiveCatalog(numericHostBound).ok).toBe(false);

    // 9. D3.5 model-supplied `code` on a Host-bound component
    const codeOnFinance = cloneCatalog();
    (((codeOnFinance.components as JsonObject).PriceChart as JsonObject).properties as JsonObject).code = { type: 'string' };
    expect(validateDesktopEffectiveCatalog(codeOnFinance).ok).toBe(false);
  });
});

describe('O1 (a) strict-mode tool projection', () => {
  const tools = projectSurfaceToolset(catalogJson as unknown as CatalogDefinition);
  const byName = new Map(tools.map(t => [t.name, t]));

  test('projects create_surface, edit_surface, read_surface, list_surfaces with closed object roots', () => {
    expect(tools.map(t => t.name)).toEqual(['create_surface', 'edit_surface', 'read_surface', 'list_surfaces']);

    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.oneOf).toBeUndefined();
      expect(tool.inputSchema.anyOf).toBeUndefined();
      expect(tool.inputSchema.allOf).toBeUndefined();

      const audit = auditStrictModeSchema(tool.inputSchema);
      expect(audit.violations).toEqual([]);
      expect(audit.ok).toBe(true);
      expect(audit.maxObjectDepth).toBeLessThanOrEqual(5);
    }
  });

  test('deduplicates structurally identical finance components into pairwise-disjoint anyOf branches', () => {
    const createSchema = byName.get('create_surface')!.inputSchema;
    const compItems = ((createSchema.properties as JsonObject).components as JsonObject).items as JsonObject;
    const branches = compItems.anyOf as JsonObject[];
    expect(branches).toHaveLength(23); // 33 components -> 11 identical finance merged into 1 branch

    const seen = new Set<string>();
    for (const branch of branches) {
      const enumValues = ((branch.properties as JsonObject).component as JsonObject).enum as string[];
      expect(enumValues.length).toBeGreaterThanOrEqual(1);
      for (const compName of enumValues) {
        expect(seen.has(compName)).toBe(false);
        seen.add(compName);
      }
    }
    expect(seen.size).toBe(33);
  });

  test('lowers Text.markdown (DynamicString), container children (ChildList), and Action for D3.5 + D4 strict mode', () => {
    const createSchema = byName.get('create_surface')!.inputSchema;

    // Valid card create_surface payload covering Text, Table (with null cell), Form (select + toggle), KpiStrip
    const validCard = {
      presentation: 'card',
      components: [
        {
          id: 'root',
          component: 'Tabs',
          defaultTabId: 'tab_kpi',
          children: ['tab_kpi', 'tab_tbl', 'tab_form'],
          title: 'Overview',
          code: null,
          size: 'md',
          layout: 'full',
          asOf: '2026-12-09',
          visibleWhen: null,
        },
        { id: 'tab_kpi', component: 'TabPanel', label: 'KPIs', children: ['kpi_1', 'note_1'] },
        {
          id: 'kpi_1',
          component: 'KpiStrip',
          snapshot: { '@path': '/bindings/b_kpi' },
          title: 'Headline',
          size: null,
          layout: null,
          emphasis: 'primary',
          visibleWhen: null,
        },
        {
          id: 'note_1',
          component: 'Text',
          markdown: 'Plain text markdown only.',
          title: null,
          code: null,
          size: null,
          layout: null,
          asOf: null,
        },
        { id: 'tab_tbl', component: 'TabPanel', label: 'Table', children: ['tbl_1'] },
        {
          id: 'tbl_1',
          component: 'Table',
          columns: [
            { key: 'name', label: 'Name', type: 'text' },
            { key: 'val', label: 'Value', type: 'number' },
          ],
          rows: [['Alpha', 12.5], ['Beta', null]],
          total: 2,
          title: null,
          code: null,
          size: null,
          layout: null,
          asOf: null,
        },
        { id: 'tab_form', component: 'TabPanel', label: 'Options', children: ['form_1'] },
        {
          id: 'form_1',
          component: 'Form',
          fields: [
            {
              id: 'period',
              type: 'select',
              label: 'Period',
              options: [{ value: 'fy', label: 'FY' }, { value: 'h1', label: 'H1' }],
              required: true,
              default: 'fy',
              value: { '@path': '/ui/period' },
            },
            {
              id: 'adjusted',
              type: 'toggle',
              label: 'Adjusted',
              default: false,
              value: { '@path': '/ui/adjusted' },
            },
          ],
          submit: {
            action: { event: { name: 'apply_filters', userMessage: 'Apply options' } },
            label: 'Apply',
            destructive: false,
            confirm: null,
          },
          title: null,
          code: null,
          size: null,
          layout: null,
          asOf: null,
        },
      ],
      bindings: [
        {
          name: 'b_kpi',
          server: 'fixture-data',
          tool: 'get_kpi_strip',
          inputJson: '{"code":"HBLH.FIX"}',
          pointer: '/snapshot',
        },
      ],
    };
    expect(validateJsonAgainstSchema(validCard, createSchema).issues).toEqual([]);

    // Valid report create_surface payload covering ReportRoot, FilterBar, Section, Grid, MetricCompare, PriceTrend, Narrative, Callout
    const validReport = {
      presentation: 'report',
      components: [
        {
          id: 'root',
          component: 'ReportRoot',
          title: 'Harbourline Q4 Review',
          subtitle: 'FY2025 vs FY2024',
          layout: 'report',
          children: ['fb_1', 'sec_1'],
        },
        {
          id: 'fb_1',
          component: 'FilterBar',
          filters: [
            {
              id: 'period',
              label: 'Period',
              options: [{ value: 'fy', label: 'FY' }, { value: 'h1', label: 'H1' }],
              defaultValue: 'fy',
            },
          ],
        },
        {
          id: 'sec_1',
          component: 'Section',
          heading: 'Financials',
          description: null,
          children: ['grid_1', 'narr_1', 'call_1'],
          visibleWhen: { filter: 'period', in: ['fy'] },
        },
        {
          id: 'grid_1',
          component: 'Grid',
          columns: 2,
          children: ['mc_1', 'pt_1'],
          visibleWhen: null,
        },
        {
          id: 'mc_1',
          component: 'MetricCompare',
          snapshot: { '@path': '/bindings/b_mc' },
          metrics: ['revenue', 'parent_net_income'],
          title: 'Headline Comparison',
          size: null,
          layout: null,
          emphasis: 'primary',
          visibleWhen: null,
        },
        {
          id: 'pt_1',
          component: 'PriceTrend',
          snapshot: { '@path': '/bindings/b_pt' },
          overlay: 'ma',
          indicator: 'macd',
          title: null,
          size: null,
          layout: null,
          emphasis: 'compact',
          visibleWhen: null,
        },
        {
          id: 'narr_1',
          component: 'Narrative',
          markdown: 'Revenue rose over the period.',
          citations: ['mc_1'],
          visibleWhen: null,
        },
        {
          id: 'call_1',
          component: 'Callout',
          tone: 'info',
          title: 'Key Takeaway',
          body: 'See chart for trend.',
          citations: ['mc_1', 'pt_1'],
          visibleWhen: null,
        },
      ],
      bindings: [
        { name: 'b_mc', server: 'fixture-data', tool: 'get_financial_summary', inputJson: '{"code":"HBLH.FIX"}', pointer: '/snapshot' },
        { name: 'b_pt', server: 'fixture-data', tool: 'get_price_trend', inputJson: '{"code":"HBLH.FIX"}', pointer: '/snapshot' },
      ],
    };
    expect(validateJsonAgainstSchema(validReport, createSchema).issues).toEqual([]);

    // Valid read_surface and list_surfaces payloads
    const readSchema = byName.get('read_surface')!.inputSchema;
    const listSchema = byName.get('list_surfaces')!.inputSchema;
    expect(validateJsonAgainstSchema({ surfaceId: 'r1' }, readSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({ surfaceId: 'r1', extra: 1 }, readSchema).ok).toBe(false);
    expect(validateJsonAgainstSchema({ presentation: null }, listSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({ presentation: 'report' }, listSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({}, listSchema).ok).toBe(false);

    // Valid report edit_surface payload (upsert component + delete component + add/delete binding)
    const editSchema = byName.get('edit_surface')!.inputSchema;
    const validEdit = {
      surfaceId: 'r1',
      baseRev: 1,
      upsertComponents: [
        {
          id: 'narr_1',
          component: 'Narrative',
          markdown: 'Revenue rose to 660.3bn.',
          citations: ['mc_1'],
          visibleWhen: { filter: 'period', in: ['fy'] },
        },
        {
          id: 'pt_1',
          component: 'PriceTrend',
          snapshot: { '@path': '/bindings/b_price' },
          overlay: 'ma',
          indicator: 'macd',
          title: 'Price Trend',
          size: null,
          layout: null,
          emphasis: 'primary',
          visibleWhen: null,
        },
      ],
      deleteComponentIds: ['old_chart'],
      addBindings: [
        {
          name: 'b_price',
          server: 'fixture-data',
          tool: 'get_price_trend',
          inputJson: '{"code":"HBLH.FIX"}',
          pointer: '/snapshot',
        },
      ],
      deleteBindingNames: ['b_old'],
    };
    expect(validateJsonAgainstSchema(validEdit, editSchema).issues).toEqual([]);

    // Negative: @path binding object on Text.markdown rejected (D3.5 text props are plain strings)
    const badTextBinding = {
      presentation: 'card',
      components: [
        { id: 'root', component: 'Text', markdown: { '@path': '/bindings/x' }, title: null, code: null, size: null, layout: null, asOf: null },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badTextBinding, createSchema).ok).toBe(false);

    // Negative: template children { componentId, path } rejected (D4 no template children)
    const badTemplate = {
      presentation: 'report',
      components: [
        { id: 'sec_1', component: 'Section', heading: 'Sec', description: null, children: { componentId: 'row', path: '/items' }, visibleWhen: null },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badTemplate, createSchema).ok).toBe(false);

    // Negative: functionCall action rejected (D4 no functionCall actions)
    const badFnAction = {
      presentation: 'card',
      components: [
        {
          id: 'root',
          component: 'ConfirmAction',
          description: 'Confirm?',
          action: {
            action: { functionCall: { '@call': 'openUrl', args: {} } },
            label: 'Go',
            destructive: null,
            confirm: null,
          },
          title: null,
          code: null,
          size: null,
          layout: null,
          asOf: null,
        },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badFnAction, createSchema).ok).toBe(false);

    // Negative: bare { path } without @ or numeric literal on KpiStrip.snapshot rejected
    const badBarePath = {
      presentation: 'card',
      components: [
        { id: 'root', component: 'KpiStrip', snapshot: { path: '/bindings/b1' }, title: null, size: null, layout: null, emphasis: null, visibleWhen: null },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badBarePath, createSchema).ok).toBe(false);

    // Negative: omitting a nullable optional property rejected (strict mode requires all keys)
    const missingOptionalKey = {
      presentation: 'card',
      components: [
        { id: 'root', component: 'KpiStrip', snapshot: { '@path': '/bindings/b1' } },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(missingOptionalKey, createSchema).ok).toBe(false);
  });

  test('normalizes strict arguments to A2UI shapes while preserving null Table cells and failing closed on bad bindings', () => {
    const normalized = normalizeCreateSurfaceArgs({
      presentation: 'card',
      components: [
        {
          id: 'root',
          component: 'Table',
          columns: [{ key: 'a', label: 'A', type: 'number' }],
          rows: [[1], [null]],
          total: null,
          title: 'T',
          code: null,
          size: null,
          layout: null,
          asOf: null,
        },
      ],
      bindings: [
        { name: 'b1', server: 's', tool: 't', inputJson: '{"code":"HBLH.FIX"}', pointer: '/snapshot' },
      ],
    });
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(normalized.value.components[0]).toEqual({
        id: 'root',
        component: 'Table',
        columns: [{ key: 'a', label: 'A', type: 'number' }],
        rows: [[1], [null]], // array null preserved!
        title: 'T',
      });
      expect(normalized.value.bindings).toEqual({
        b1: { server: 's', tool: 't', input: { code: 'HBLH.FIX' }, pointer: '/snapshot' },
      });
    }

    // Reject duplicate binding names and malformed/non-object inputJson
    expect(
      normalizeCreateSurfaceArgs({
        presentation: 'card',
        components: [],
        bindings: [
          { name: 'dup', server: 's', tool: 't', inputJson: '{}', pointer: null },
          { name: 'dup', server: 's', tool: 't', inputJson: '{}', pointer: null },
        ],
      }).ok,
    ).toBe(false);

    expect(
      normalizeEditSurfaceArgs({
        surfaceId: 'r1',
        baseRev: 1,
        upsertComponents: [],
        deleteComponentIds: [],
        addBindings: [{ name: 'b1', server: 's', tool: 't', inputJson: '[1,2]', pointer: null }],
        deleteBindingNames: [],
      }).ok,
    ).toBe(false);
  });
});

describe('model-safe read_surface and list_surfaces results', () => {
  const SECRET_SENTINEL = 'RAW_SNAPSHOT_SECRET_987654321';
  const stored: StoredSurfaceRecord = {
    surfaceId: 'r1',
    rev: 3,
    presentation: 'report',
    components: [
      { id: 'root', component: 'ReportRoot', title: 'HBLH Q4', layout: 'report', children: ['kpi_1', 'narr_1'] },
      { id: 'kpi_1', component: 'KpiStrip', snapshot: { '@path': '/bindings/b_kpi' } },
      { id: 'narr_1', component: 'Narrative', markdown: 'Summary', citations: ['kpi_1'] },
    ],
    bindings: [
      {
        name: 'b_kpi',
        componentId: 'kpi_1',
        component: 'KpiStrip',
        status: 'ready',
        attempts: 1,
        asOf: '2026-12-09',
        snapshotRoot: { secretSentinel: SECRET_SENTINEL, revenue: 987654321 },
      },
    ],
    dataModel: {
      bindings: { b_kpi: { secretSentinel: SECRET_SENTINEL, revenue: 987654321 } },
      status: { kpi_1: 'ready' },
    },
  };

  test('carry ids, types, binding names, rev, presentation, and block status without raw snapshot values', () => {
    const read = projectReadSurface(stored);
    expect(read).toEqual({
      surfaceId: 'r1',
      rev: 3,
      presentation: 'report',
      title: 'HBLH Q4',
      components: [
        { id: 'root', component: 'ReportRoot', children: ['kpi_1', 'narr_1'] },
        { id: 'kpi_1', component: 'KpiStrip', bindingName: 'b_kpi', blockStatus: 'ready', attempts: 1 },
        { id: 'narr_1', component: 'Narrative', citations: ['kpi_1'] },
      ],
      bindings: [
        { name: 'b_kpi', componentId: 'kpi_1', component: 'KpiStrip', status: 'ready', attempts: 1, asOf: '2026-12-09' },
      ],
    });
    expect(JSON.stringify(read)).not.toContain(SECRET_SENTINEL);
    expect(JSON.stringify(read)).not.toContain('987654321');

    const listed = projectListSurfaces([stored], { presentation: null });
    expect(listed).toEqual({
      surfaces: [
        {
          surfaceId: 'r1',
          rev: 3,
          presentation: 'report',
          title: 'HBLH Q4',
          componentIds: ['root', 'kpi_1', 'narr_1'],
          componentTypes: ['ReportRoot', 'KpiStrip', 'Narrative'],
          bindings: [{ name: 'b_kpi', component: 'KpiStrip', status: 'ready' }],
        },
      ],
      truncated: false,
    });
    expect(JSON.stringify(listed)).not.toContain(SECRET_SENTINEL);
    expect(JSON.stringify(listed)).not.toContain('987654321');
    expect(projectListSurfaces([stored], { presentation: 'card' }).surfaces).toEqual([]);
  });
});

describe('in-process byte counts (tools-list.ts parity)', () => {
  test('are deterministic, match compact JSON UTF-8 lengths, and stay within the 31,978 B budget', () => {
    const first = computeByteCountReport();
    const second = computeByteCountReport();
    expect(first).toEqual(second);

    const tools = projectSurfaceToolset();
    const measured = measureProjectedTools(tools);
    expect(measured).toEqual(first.measurement);

    for (const tool of tools) {
      const entry = measured.tools.find(t => t.name === tool.name)!;
      const expectedEntryBytes = Buffer.byteLength(
        JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }),
        'utf8',
      );
      expect(entry.toolBytes).toBe(expectedEntryBytes);
      expect(entry.inputSchemaBytes).toBe(Buffer.byteLength(JSON.stringify(tool.inputSchema), 'utf8'));
      expect(entry.descriptionBytes).toBe(Buffer.byteLength(tool.description, 'utf8'));
    }

    expect(measured.budgetBytes).toBe(31_978);
    expect(measured.budgetBytes).toBe(LEGACY_TOTAL_BUDGET_BYTES);
    expect(measured.withinBudget).toBe(true);
    expect(measured.totalToolBytes).toBeLessThanOrEqual(31_978);
    // Pin exact Phase-1 measured bytes so accidental drift is caught immediately.
    expect(measured.tools.map(t => [t.name, t.toolBytes])).toEqual([
      ['create_surface', 15_162],
      ['edit_surface', 15_040],
      ['read_surface', 444],
      ['list_surfaces', 446],
    ]);
    expect(measured.totalToolBytes).toBe(31_092);
  });
});

describe('MCP-wire tools/list measurement via measureToolsList', () => {
  test('serves the 4 projected tools from stub-mcp-server and matches in-process bytes within 31,978 B', async () => {
    const stubEntry = fileURLToPath(new URL('./stub-mcp-server.ts', import.meta.url));
    const wire = await measureToolsList({ command: process.execPath, args: [stubEntry] });
    const inProcess = measureProjectedTools(projectSurfaceToolset());

    // Emit machine-readable line for CI log extraction (ADR-068 S0b phase 2).
    console.log(`[s0b-mcp-wire] ${JSON.stringify(wire)}`);

    expect(wire.tools.map(t => t.name)).toEqual(['create_surface', 'edit_surface', 'read_surface', 'list_surfaces']);
    expect(wire.tools).toEqual(inProcess.tools);

    const wireTotalToolBytes = wire.tools.reduce((sum, t) => sum + t.toolBytes, 0);
    expect(wireTotalToolBytes).toBe(inProcess.totalToolBytes);
    expect(wireTotalToolBytes).toBeLessThanOrEqual(LEGACY_TOTAL_BUDGET_BYTES);
    expect(wire.responseBytes).toBeGreaterThan(wireTotalToolBytes);
  });
});
