import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { measureToolsList } from '../../scripts/report-checks/tools-list.ts';
import catalogJson from './catalog.json' with { type: 'json' };
import { computeByteCountReport } from './byte-count.ts';
import {
  auditProjectedSchema,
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
  ANTHROPIC_VERSION,
  DEFAULT_MODELS,
  formatVerdictTable,
  parseCliArgs,
  runStrictProviderChecks,
  STRICT_CHECK_MAX_TOKENS,
  STRICT_CHECK_PROMPT,
  type StrictFetch,
} from './strict-check.ts';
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

describe('O1 (a) tool projection (catalog required lists, closed objects, non-nullable optionals)', () => {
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

      const audit = auditProjectedSchema(tool.inputSchema);
      expect(audit.violations).toEqual([]);
      expect(audit.ok).toBe(true);
      expect(audit.maxObjectDepth).toBeLessThanOrEqual(5);
    }
  });

  test('deduplicates structurally identical finance components and keeps each component catalog required list', () => {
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
        const catComp = (catalogJson.components as Record<string, JsonObject>)[compName]!;
        const expectedRequired = [
          'id',
          'component',
          ...(catComp.required as string[]).filter(k => k !== 'component'),
        ];
        expect(branch.required).toEqual(expectedRequired);
      }
    }
    expect(seen.size).toBe(33);

    // ReportRoot keeps layout required (report|dashboard) and subtitle optional non-nullable string.
    const reportRoot = branches.find(b => (((b.properties as JsonObject).component as JsonObject).enum as string[]).includes('ReportRoot'))!;
    expect(reportRoot.required).toEqual(['id', 'component', 'title', 'layout', 'children']);
    expect((reportRoot.properties as JsonObject).layout).toEqual({ type: 'string', enum: ['report', 'dashboard'] });
    expect((reportRoot.properties as JsonObject).subtitle).toEqual({ type: 'string' });
  });

  test('lowers Text.markdown (DynamicString), container children (ChildList), and Action while keeping optional props optional and non-nullable', () => {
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
          size: 'md',
          layout: 'full',
          asOf: '2026-12-09',
        },
        { id: 'tab_kpi', component: 'TabPanel', label: 'KPIs', children: ['kpi_1', 'note_1'] },
        {
          id: 'kpi_1',
          component: 'KpiStrip',
          snapshot: { '@path': '/bindings/b_kpi' },
          title: 'Headline',
          emphasis: 'primary',
        },
        {
          id: 'note_1',
          component: 'Text',
          markdown: 'Plain text markdown only.',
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
            action: { event: { name: 'apply_filters' } },
            label: 'Apply',
            destructive: false,
          },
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

    // Valid report create_surface payload covering ReportRoot (omitting optional subtitle), FilterBar, Section, Grid, MetricCompare, PriceTrend, Narrative, Callout
    const validReport = {
      presentation: 'report',
      components: [
        {
          id: 'root',
          component: 'ReportRoot',
          title: 'Harbourline Q4 Review',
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
          children: ['grid_1', 'narr_1', 'call_1'],
          visibleWhen: { filter: 'period', in: ['fy'] },
        },
        {
          id: 'grid_1',
          component: 'Grid',
          columns: 2,
          children: ['mc_1', 'pt_1'],
        },
        {
          id: 'mc_1',
          component: 'MetricCompare',
          snapshot: { '@path': '/bindings/b_mc' },
          metrics: ['revenue', 'parent_net_income'],
          title: 'Headline Comparison',
          emphasis: 'primary',
        },
        {
          id: 'pt_1',
          component: 'PriceTrend',
          snapshot: { '@path': '/bindings/b_pt' },
          overlay: 'ma',
          indicator: 'macd',
          emphasis: 'compact',
        },
        {
          id: 'narr_1',
          component: 'Narrative',
          markdown: 'Revenue rose over the period.',
          citations: ['mc_1'],
        },
        {
          id: 'call_1',
          component: 'Callout',
          tone: 'info',
          title: 'Key Takeaway',
          body: 'See chart for trend.',
          citations: ['mc_1', 'pt_1'],
        },
      ],
      bindings: [
        { name: 'b_mc', server: 'fixture-data', tool: 'get_financial_summary', inputJson: '{"code":"HBLH.FIX"}', pointer: '/snapshot' },
        { name: 'b_pt', server: 'fixture-data', tool: 'get_price_trend', inputJson: '{"code":"HBLH.FIX"}' },
      ],
    };
    expect(validateJsonAgainstSchema(validReport, createSchema).issues).toEqual([]);

    // Valid read_surface and list_surfaces payloads (presentation is optional and non-nullable)
    const readSchema = byName.get('read_surface')!.inputSchema;
    const listSchema = byName.get('list_surfaces')!.inputSchema;
    expect(validateJsonAgainstSchema({ surfaceId: 'r1' }, readSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({ surfaceId: 'r1', extra: 1 }, readSchema).ok).toBe(false);
    expect(validateJsonAgainstSchema({}, listSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({ presentation: 'report' }, listSchema).issues).toEqual([]);
    expect(validateJsonAgainstSchema({ presentation: null }, listSchema).ok).toBe(false);
    expect(validateJsonAgainstSchema({ extra: 1 }, listSchema).ok).toBe(false);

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
          emphasis: 'primary',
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
        { id: 'root', component: 'Text', markdown: { '@path': '/bindings/x' } },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badTextBinding, createSchema).ok).toBe(false);

    // Negative: template children { componentId, path } rejected (D4 no template children)
    const badTemplate = {
      presentation: 'report',
      components: [
        { id: 'sec_1', component: 'Section', heading: 'Sec', children: { componentId: 'row', path: '/items' } },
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
          },
        },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badFnAction, createSchema).ok).toBe(false);

    // Negative: bare { path } without @ or numeric literal on KpiStrip.snapshot rejected
    const badBarePath = {
      presentation: 'card',
      components: [
        { id: 'root', component: 'KpiStrip', snapshot: { path: '/bindings/b1' } },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(badBarePath, createSchema).ok).toBe(false);

    // Positive: omitting optional catalog properties is accepted (no required+nullable lowering)
    const minimalKpi = {
      presentation: 'card',
      components: [
        { id: 'root', component: 'KpiStrip', snapshot: { '@path': '/bindings/b1' } },
      ],
      bindings: [],
    };
    expect(validateJsonAgainstSchema(minimalKpi, createSchema).issues).toEqual([]);

    // Negative: passing null for optional catalog properties or binding pointer is rejected (non-nullable)
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'report',
          components: [{ id: 'root', component: 'ReportRoot', title: 'R', subtitle: null, layout: 'report', children: [] }],
          bindings: [],
        },
        createSchema,
      ).ok,
    ).toBe(false);
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'card',
          components: [{ id: 'root', component: 'KpiStrip', snapshot: { '@path': '/bindings/b1' }, layout: null }],
          bindings: [],
        },
        createSchema,
      ).ok,
    ).toBe(false);
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'card',
          components: [{ id: 'root', component: 'KpiStrip', snapshot: { '@path': '/bindings/b1' } }],
          bindings: [{ name: 'b1', server: 's', tool: 't', inputJson: '{}', pointer: null }],
        },
        createSchema,
      ).ok,
    ).toBe(false);

    // Negative: ReportRoot.layout remains required and rejects null or unknown values
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'report',
          components: [{ id: 'root', component: 'ReportRoot', title: 'R', children: [] }],
          bindings: [],
        },
        createSchema,
      ).ok,
    ).toBe(false);
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'report',
          components: [{ id: 'root', component: 'ReportRoot', title: 'R', layout: null, children: [] }],
          bindings: [],
        },
        createSchema,
      ).ok,
    ).toBe(false);

    // Negative: additionalProperties: false still rejects unknown keys
    expect(
      validateJsonAgainstSchema(
        {
          presentation: 'card',
          components: [{ id: 'root', component: 'KpiStrip', snapshot: { '@path': '/bindings/b1' }, bogus: 1 }],
          bindings: [],
        },
        createSchema,
      ).ok,
    ).toBe(false);
  });

  test('normalizes projected arguments while preserving null Table cells and failing closed on bad bindings', () => {
    const normalized = normalizeCreateSurfaceArgs({
      presentation: 'card',
      components: [
        {
          id: 'root',
          component: 'Table',
          columns: [{ key: 'a', label: 'A', type: 'number' }],
          rows: [[1], [null]],
          title: 'T',
        },
      ],
      bindings: [
        { name: 'b1', server: 's', tool: 't', inputJson: '{"code":"HBLH.FIX"}', pointer: '/snapshot' },
        { name: 'b2', server: 's', tool: 't', inputJson: '{"code":"HBLH.FIX"}' },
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
        b2: { server: 's', tool: 't', input: { code: 'HBLH.FIX' } },
      });
    }

    // Reject duplicate binding names, null pointer, and malformed/non-object inputJson
    expect(
      normalizeCreateSurfaceArgs({
        presentation: 'card',
        components: [],
        bindings: [
          { name: 'dup', server: 's', tool: 't', inputJson: '{}' },
          { name: 'dup', server: 's', tool: 't', inputJson: '{}' },
        ],
      }).ok,
    ).toBe(false);

    expect(
      normalizeCreateSurfaceArgs({
        presentation: 'card',
        components: [],
        bindings: [{ name: 'b1', server: 's', tool: 't', inputJson: '{}', pointer: null }],
      }).ok,
    ).toBe(false);

    expect(
      normalizeEditSurfaceArgs({
        surfaceId: 'r1',
        baseRev: 1,
        upsertComponents: [],
        deleteComponentIds: [],
        addBindings: [{ name: 'b1', server: 's', tool: 't', inputJson: '[1,2]' }],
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

    const listed = projectListSurfaces([stored]);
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
    // Pin exact measured bytes so accidental drift is caught immediately.
    expect(measured.tools.map(t => [t.name, t.toolBytes])).toEqual([
      ['create_surface', 13_547],
      ['edit_surface', 13_425],
      ['read_surface', 444],
      ['list_surfaces', 362],
    ]);
    expect(measured.totalToolBytes).toBe(27_778);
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

describe('strict-check.ts CLI and shared request/archive helper (mocked fetch, zero network)', () => {
  test('parses --provider, --openai-model, and --anthropic-model flags and rejects invalid args', () => {
    expect(parseCliArgs([])).toEqual({
      provider: 'all',
      openaiModel: DEFAULT_MODELS.openai,
      anthropicModel: DEFAULT_MODELS.anthropic,
    });
    expect(parseCliArgs(['--provider', 'openai', '--openai-model', 'gpt-4o-mini'])).toEqual({
      provider: 'openai',
      openaiModel: 'gpt-4o-mini',
      anthropicModel: DEFAULT_MODELS.anthropic,
    });
    expect(parseCliArgs(['--provider=anthropic', '--anthropic-model=claude-sonnet-4-6'])).toEqual({
      provider: 'anthropic',
      openaiModel: DEFAULT_MODELS.openai,
      anthropicModel: 'claude-sonnet-4-6',
    });
    expect(() => parseCliArgs(['--provider', 'glm'])).toThrow(/Invalid --provider/);
    expect(() => parseCliArgs(['--unknown'])).toThrow(/Unknown argument/);
  });

  test('fails closed before any fetch call when a required API key is missing and never leaks keys', async () => {
    let calls = 0;
    const mockFetch: StrictFetch = async () => {
      calls += 1;
      return new Response('{}', { status: 200 });
    };
    const fakeKey = 'sk-sentinel-do-not-leak-999';
    await expect(
      runStrictProviderChecks({
        providers: ['openai', 'anthropic'],
        env: { OPENAI_API_KEY: fakeKey },
        fetchImpl: mockFetch,
      }),
    ).rejects.toThrow(/ANTHROPIC_API_KEY/);
    expect(calls).toBe(0);
  });

  test('sends exactly 4 strict requests per provider with zero retries and writes redacted archives', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 's0b-strict-'));
    const fakeOpenAiKey = 'sk-openai-sentinel-secret-12345';
    const fakeAnthropicKey = 'sk-ant-sentinel-secret-67890';
    const seenCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];

    const mockFetch: StrictFetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenCalls.push({ url, headers, body });

      if (url.includes('api.openai.com')) {
        const fnName = ((body.tools as Record<string, unknown>[])[0]?.function as Record<string, unknown>)?.name;
        if (fnName === 'edit_surface') {
          return new Response(JSON.stringify({ error: { message: 'mock strict error' } }), {
            status: 400,
            headers: { 'content-type': 'application/json', 'x-request-id': 'req-oa-err' },
          });
        }
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-1',
            choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'OK' } }],
            usage: { prompt_tokens: 100, completion_tokens: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json', 'x-request-id': 'req-oa-ok', 'set-cookie': 'secret=1' } },
        );
      }

      return new Response(
        JSON.stringify({
          id: 'msg_1',
          stop_reason: 'max_tokens',
          usage: { input_tokens: 120, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json', 'request-id': 'req-ant-ok' } },
      );
    };

    try {
      const verdicts = await runStrictProviderChecks({
        providers: ['openai', 'anthropic'],
        env: { OPENAI_API_KEY: fakeOpenAiKey, ANTHROPIC_API_KEY: fakeAnthropicKey },
        fetchImpl: mockFetch,
        evidenceDir: tmpDir,
      });

      expect(seenCalls).toHaveLength(8);
      expect(verdicts).toHaveLength(8);

      // Verify OpenAI request wire shape (first 4)
      for (const call of seenCalls.slice(0, 4)) {
        expect(call.url).toBe('https://api.openai.com/v1/chat/completions');
        expect(call.headers.authorization).toBe(`Bearer ${fakeOpenAiKey}`);
        expect(call.body.max_completion_tokens).toBe(STRICT_CHECK_MAX_TOKENS);
        expect(call.body.tool_choice).toBe('auto');
        expect((call.body.messages as Record<string, unknown>[])[0]?.content).toBe(STRICT_CHECK_PROMPT);
        const fn = (call.body.tools as Record<string, unknown>[])[0]?.function as Record<string, unknown>;
        expect(fn.strict).toBe(true);
        expect(fn.parameters).toBeDefined();
      }

      // Verify Anthropic request wire shape (next 4)
      for (const call of seenCalls.slice(4, 8)) {
        expect(call.url).toBe('https://api.anthropic.com/v1/messages');
        expect(call.headers['x-api-key']).toBe(fakeAnthropicKey);
        expect(call.headers['anthropic-version']).toBe(ANTHROPIC_VERSION);
        expect(call.body.max_tokens).toBe(STRICT_CHECK_MAX_TOKENS);
        expect(call.body.tool_choice).toEqual({ type: 'auto' });
        const toolDef = (call.body.tools as Record<string, unknown>[])[0] as Record<string, unknown>;
        expect(toolDef.strict).toBe(true);
        expect(toolDef.input_schema).toBeDefined();
      }

      // Verify HTTP 400 was NOT retried and recorded cleanly
      const oaEdit = verdicts.find(v => v.provider === 'openai' && v.tool === 'edit_surface')!;
      expect(oaEdit.accepted).toBe(false);
      expect(oaEdit.httpStatus).toBe(400);
      expect(oaEdit.error).toContain('mock strict error');

      // Verify every archive file stripped keys, auth headers, and set-cookie
      for (const v of verdicts) {
        const raw = readFileSync(path.join(tmpDir, `${v.provider}-${v.tool}.json`), 'utf8');
        expect(raw).not.toContain(fakeOpenAiKey);
        expect(raw).not.toContain(fakeAnthropicKey);
        expect(raw).not.toContain('authorization');
        expect(raw).not.toContain('x-api-key');
        expect(raw).not.toContain('set-cookie');
      }

      const table = formatVerdictTable(verdicts);
      expect(table).toContain('| Provider | Model | Tool | HTTP | Verdict |');
      expect(table).toContain('| openai |');
      expect(table).toContain('| anthropic |');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
