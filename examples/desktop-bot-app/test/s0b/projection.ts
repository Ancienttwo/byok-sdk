/**
 * Catalog-driven stub O1 (a) tool projection for ADR-068 S0b (Phase 1).
 *
 * Projects an A2UI v1.0 desktop effective `catalog.json` into the four O1 (a)
 * surface tools (`create_surface`, `edit_surface`, `read_surface`, `list_surfaces`)
 * targeting the documented strict-mode JSON Schema intersection of OpenAI,
 * Anthropic, and GLM.
 *
 * Pure module: spawns no server, touches no network, and depends only on Node/Bun built-ins.
 */
import defaultCatalogJson from './catalog.json' with { type: 'json' };
import type { JsonObject } from './validate-catalog.ts';

/** Sum of today's 4 tool entry budgets in `report-checks/tools-list.ts:31-36`. */
export const LEGACY_TOOL_BUDGETS = {
  render_widget: 21_695,
  compose_report: 7_931,
  patch_report: 1_873,
  read_report: 479,
} as const;

export const LEGACY_TOTAL_BUDGET_BYTES =
  LEGACY_TOOL_BUDGETS.render_widget +
  LEGACY_TOOL_BUDGETS.compose_report +
  LEGACY_TOOL_BUDGETS.patch_report +
  LEGACY_TOOL_BUDGETS.read_report; // 31_978

export interface CatalogDefinition {
  readonly catalogId: string;
  readonly protocolVersion?: string;
  readonly components: Readonly<Record<string, JsonObject>>;
  readonly functions?: Readonly<Record<string, JsonObject>>;
  readonly $defs?: Readonly<Record<string, JsonObject>>;
}

export interface ProjectedToolEntry {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
}

export interface ProjectedToolBytes {
  readonly name: string;
  /** Exact UTF-8 byte count of compact JSON.stringify({ name, description, inputSchema }), matching tools-list.ts. */
  readonly toolBytes: number;
  readonly inputSchemaBytes: number;
  readonly descriptionBytes: number;
}

export interface ProjectedToolsetMeasurement {
  readonly tools: readonly ProjectedToolBytes[];
  readonly totalToolBytes: number;
  readonly totalInputSchemaBytes: number;
  readonly totalDescriptionBytes: number;
  readonly budgetBytes: number;
  readonly deltaBytes: number;
  readonly withinBudget: boolean;
}

export interface ProjectionOptions {
  /** Merge components whose projected non-`component` property maps are canonically identical (default: true). */
  readonly deduplicateIdenticalComponents?: boolean;
  /**
   * How optional primitive properties are made nullable:
   * - `'anyOf'` (default): `{"anyOf":[{"type":"string"},{"type":"null"}]}` (pure scalar `type` everywhere; hoisted via `$defs` when repeated)
   * - `'type-array'`: `{"type":["string","null"]}` (also documented by OpenAI & Anthropic)
   */
  readonly nullablePrimitives?: 'anyOf' | 'type-array';
  /**
   * Run lossless `$defs` common-subexpression elimination (hoist repeated subschemas >=2 occurrences when
   * it reduces compact JSON bytes, inline single-use defs, and assign compact internal `$defs` keys). Default: true.
   */
  readonly compactDefs?: boolean;
}

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalKey).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalKey(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function utf8Bytes(value: unknown): number {
  return Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
}

interface LowerContext {
  readonly catalogDefs: Readonly<Record<string, JsonObject>>;
  readonly nullablePrimitives: 'anyOf' | 'type-array';
  readonly namedDefs: Record<string, JsonObject>;
}

function wrapNullable(ctx: LowerContext, schema: JsonObject): JsonObject {
  if (
    ctx.nullablePrimitives === 'type-array' &&
    typeof schema.type === 'string' &&
    ['string', 'boolean', 'integer', 'number'].includes(schema.type) &&
    !('enum' in schema)
  ) {
    return { type: [schema.type, 'null'] };
  }
  if (Array.isArray(schema.anyOf)) {
    const hasNull = (schema.anyOf as JsonObject[]).some(b => b.type === 'null');
    return hasNull ? schema : { anyOf: [...(schema.anyOf as JsonObject[]), { type: 'null' }] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}

/**
 * Lowers one A2UI / catalog JSON Schema node into the strict-mode intersection
 * supported by OpenAI, Anthropic, and GLM:
 * - `DynamicString` -> `string` (ADR-068 D3.5)
 * - `ChildList` -> `array<string>` (ADR-068 D4: no template children)
 * - `Action` -> `event`-only without open-key `context` (D4: no `functionCall`; strict mode: no open maps)
 * - `DataBinding` -> closed `{ "@path": string }`
 * - `oneOf` -> `anyOf`; `const` -> single-value `enum`
 * - Every object closed (`additionalProperties: false`) with all properties in `required` (optional -> nullable)
 * - Drops unsupported facets (`minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`, `maximum`, `format`, `pattern`, `uniqueItems`)
 */
function lowerToExpandedStrict(node: JsonObject, ctx: LowerContext): JsonObject {
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    switch (ref) {
      case 'common_types.json#/$defs/ComponentId':
      case 'common_types.json#/$defs/Child':
        return { type: 'string' };
      case 'common_types.json#/$defs/DynamicString':
        // D3.5: text props accept plain JSON strings only (no @path or @call).
        return { type: 'string' };
      case 'common_types.json#/$defs/ChildList':
        // D4 desktop policy: static component ID array only (no template children).
        return { type: 'array', items: { type: 'string' } };
      case 'common_types.json#/$defs/DataBinding':
        return {
          type: 'object',
          properties: { '@path': { type: 'string' } },
          required: ['@path'],
          additionalProperties: false,
        };
      case 'common_types.json#/$defs/Action':
        // D4 desktop policy: event-only action (no functionCall); strict mode omits open-map event.context.
        return {
          type: 'object',
          properties: {
            event: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                userMessage: wrapNullable(ctx, { type: 'string' }),
              },
              required: ['name', 'userMessage'],
              additionalProperties: false,
            },
          },
          required: ['event'],
          additionalProperties: false,
        };
      case 'common_types.json#/$defs/DynamicNumber':
        return { anyOf: [{ type: 'number' }, lowerToExpandedStrict({ $ref: 'common_types.json#/$defs/DataBinding' }, ctx)] };
      case 'common_types.json#/$defs/DynamicBoolean':
        return { anyOf: [{ type: 'boolean' }, lowerToExpandedStrict({ $ref: 'common_types.json#/$defs/DataBinding' }, ctx)] };
      case 'common_types.json#/$defs/DynamicStringList':
        return {
          anyOf: [
            { type: 'array', items: { type: 'string' } },
            lowerToExpandedStrict({ $ref: 'common_types.json#/$defs/DataBinding' }, ctx),
          ],
        };
      default:
        if (ref.startsWith('#/$defs/')) {
          const defName = ref.slice('#/$defs/'.length);
          const target = ctx.catalogDefs[defName];
          if (!target) throw new Error(`Unresolved catalog $ref: ${ref}`);
          const lowered = lowerToExpandedStrict(target, ctx);
          ctx.namedDefs[defName] = lowered;
          return structuredClone(lowered);
        }
        throw new Error(`Unsupported $ref in strict projection: ${ref}`);
    }
  }

  if (Array.isArray(node.oneOf)) {
    return { anyOf: (node.oneOf as JsonObject[]).map(branch => lowerToExpandedStrict(branch, ctx)) };
  }
  if (Array.isArray(node.anyOf)) {
    return { anyOf: (node.anyOf as JsonObject[]).map(branch => lowerToExpandedStrict(branch, ctx)) };
  }

  if ('const' in node) {
    const val = node.const;
    const type = typeof val === 'string'
      ? 'string'
      : typeof val === 'boolean'
        ? 'boolean'
        : typeof val === 'number'
          ? (Number.isInteger(val) ? 'integer' : 'number')
          : val === null
            ? 'null'
            : undefined;
    return type ? { type, enum: [val] } : { enum: [val] };
  }

  if (node.type === 'object') {
    const rawProps = isPlainObject(node.properties) ? node.properties : {};
    const requiredSet = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
    const outProps: Record<string, JsonObject> = {};
    const outRequired: string[] = [];

    for (const [propName, propSchema] of Object.entries(rawProps)) {
      if (!isPlainObject(propSchema)) throw new Error(`Invalid property schema at ${propName}`);
      const lowered = lowerToExpandedStrict(propSchema, ctx);
      outProps[propName] = requiredSet.has(propName) ? lowered : wrapNullable(ctx, lowered);
      outRequired.push(propName);
    }

    return {
      type: 'object',
      properties: outProps,
      required: outRequired,
      additionalProperties: false,
    };
  }

  if (node.type === 'array') {
    if (!isPlainObject(node.items)) throw new Error('Strict mode requires typed array items');
    return { type: 'array', items: lowerToExpandedStrict(node.items, ctx) };
  }

  if (typeof node.type === 'string') {
    const out: JsonObject = { type: node.type };
    if (Array.isArray(node.enum)) out.enum = [...node.enum];
    return out;
  }

  throw new Error(`Cannot lower schema node to strict mode: ${JSON.stringify(node)}`);
}

const DEF_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

function shortDefName(index: number): string {
  return index < DEF_ALPHABET.length
    ? DEF_ALPHABET[index]!
    : `${DEF_ALPHABET[Math.floor(index / DEF_ALPHABET.length) - 1]}${DEF_ALPHABET[index % DEF_ALPHABET.length]}`;
}

/**
 * Lossless common-subexpression elimination (CSE) over a strict JSON Schema tree.
 * Iteratively hoists the repeated subschema (`count >= 2`) with the highest net UTF-8 byte
 * savings into `#/$defs/<k>` until no further hoisting saves bytes.
 * Semantically 100% equivalent: never alters accepted JSON values or object nesting depth.
 */
function factorRepeatedSubschemas(
  rootSchema: JsonObject,
  options: { readonly compactNames: boolean; readonly readableHints: ReadonlyMap<string, string> },
): JsonObject {
  const working = structuredClone(rootSchema);
  const defs: Record<string, JsonObject> = {};
  const usedNames = new Set<string>();
  let nextIdx = 0;

  const isSchemaCandidate = (node: unknown, parentKey: string): node is JsonObject => {
    if (!isPlainObject(node)) return false;
    if (parentKey === 'properties' || parentKey === '$defs') return false;
    if (typeof node.$ref === 'string') return false;
    return 'type' in node || 'anyOf' in node;
  };

  const allocName = (key: string): string => {
    if (options.compactNames) {
      while (true) {
        const candidate = shortDefName(nextIdx++);
        if (!usedNames.has(candidate)) {
          usedNames.add(candidate);
          return candidate;
        }
      }
    }
    const base = options.readableHints.get(key) ?? `Def${nextIdx++}`;
    let candidate = base;
    let suffix = 2;
    while (usedNames.has(candidate)) candidate = `${base}${suffix++}`;
    usedNames.add(candidate);
    return candidate;
  };

  // Iterative greedy hoisting: largest net byte savings first so nested shared subschemas
  // (e.g. ActionSpec containing DataBinding / OptStr, or OptVariant containing Variant) factor cleanly.
  while (true) {
    const counts = new Map<string, { count: number; sample: JsonObject; bytes: number }>();

    const collect = (node: unknown, parentKey: string, isRoot: boolean): void => {
      if (Array.isArray(node)) {
        node.forEach(item => collect(item, parentKey, false));
        return;
      }
      if (!isPlainObject(node)) return;

      if (!isRoot && isSchemaCandidate(node, parentKey)) {
        const key = canonicalKey(node);
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { count: 1, sample: node, bytes: utf8Bytes(node) });
        }
      }

      for (const [k, v] of Object.entries(node)) {
        if (k === 'properties' && isPlainObject(v)) {
          for (const propSchema of Object.values(v)) collect(propSchema, 'propertyValue', false);
        } else if (k === 'items') {
          collect(v, 'items', false);
        } else if (k === 'anyOf' && Array.isArray(v)) {
          v.forEach(branch => collect(branch, 'anyOfBranch', false));
        }
      }
    };

    collect(working, '', true);
    for (const defVal of Object.values(defs)) collect(defVal, '', true);

    const refOverhead = options.compactNames ? 20 : 28; // `{"$ref":"#/$defs/a"}` = 20 B
    const defEntryOverhead = options.compactNames ? 5 : 14; // `"a":...,` = 5 B

    let bestKey: string | null = null;
    let bestSavings = 0;
    let bestSample: JsonObject | null = null;

    for (const [key, info] of counts.entries()) {
      if (info.count < 2) continue;
      // Net bytes saved = count * (bytes - refOverhead) - (bytes + defEntryOverhead)
      const savings = info.count * (info.bytes - refOverhead) - (info.bytes + defEntryOverhead);
      if (savings > bestSavings || (savings === bestSavings && savings > 0 && bestKey !== null && key < bestKey)) {
        bestSavings = savings;
        bestKey = key;
        bestSample = info.sample;
      }
    }

    if (bestKey === null || bestSample === null || bestSavings <= 0) break;

    const defName = allocName(bestKey);
    const refObj: JsonObject = { $ref: `#/$defs/${defName}` };

    const rewrite = (node: unknown, parentKey: string, isRoot: boolean): unknown => {
      if (Array.isArray(node)) return node.map(item => rewrite(item, parentKey, false));
      if (!isPlainObject(node)) return node;
      if (!isRoot && isSchemaCandidate(node, parentKey) && canonicalKey(node) === bestKey) {
        return structuredClone(refObj);
      }
      const out: JsonObject = {};
      for (const [k, v] of Object.entries(node)) {
        if (k === 'properties' && isPlainObject(v)) {
          const nextProps: JsonObject = {};
          for (const [pk, pv] of Object.entries(v)) nextProps[pk] = rewrite(pv, 'propertyValue', false);
          out[k] = nextProps;
        } else if (k === 'items') {
          out[k] = rewrite(v, 'items', false);
        } else if (k === 'anyOf' && Array.isArray(v)) {
          out[k] = v.map(branch => rewrite(branch, 'anyOfBranch', false));
        } else {
          out[k] = v;
        }
      }
      return out;
    };

    const rewrittenWorking = rewrite(working, '', true) as JsonObject;
    for (const k of Object.keys(working)) delete working[k];
    Object.assign(working, rewrittenWorking);
    for (const [dk, dv] of Object.entries(defs)) {
      defs[dk] = rewrite(dv, '', true) as JsonObject;
    }
    defs[defName] = structuredClone(bestSample);
  }

  if (Object.keys(defs).length > 0) {
    working.$defs = defs;
  }
  return working;
}

function buildExpandedComponentUnion(
  catalog: CatalogDefinition,
  options: ProjectionOptions,
): {
  readonly componentSchema: JsonObject;
  readonly bindingEntrySchema: JsonObject;
  readonly readableHints: Map<string, string>;
} {
  const deduplicate = options.deduplicateIdenticalComponents ?? true;
  const nullablePrimitives = options.nullablePrimitives ?? 'anyOf';
  const ctx: LowerContext = {
    catalogDefs: catalog.$defs ?? {},
    nullablePrimitives,
    namedDefs: {},
  };

  interface ProjectedBranch {
    readonly names: string[];
    readonly nonComponentProps: Record<string, JsonObject>;
    readonly nonComponentRequired: string[];
  }

  const branches: ProjectedBranch[] = [];
  const bySignature = new Map<string, ProjectedBranch>();

  for (const name of Object.keys(catalog.components)) {
    const compDef = catalog.components[name]!;
    const rawProps = isPlainObject(compDef.properties) ? compDef.properties : {};
    const requiredSet = new Set(Array.isArray(compDef.required) ? (compDef.required as string[]) : []);

    // Merge ComponentCommon.id (required) and lower every catalog prop; omit @catalogId/@accessibility/@metadata/@checks.
    const nonCompProps: Record<string, JsonObject> = { id: { type: 'string' } };
    const nonCompRequired: string[] = ['id'];

    for (const [propName, propSchema] of Object.entries(rawProps)) {
      if (propName === 'component') continue;
      if (!isPlainObject(propSchema)) throw new Error(`Invalid prop schema ${name}.${propName}`);
      const lowered = lowerToExpandedStrict(propSchema, ctx);
      nonCompProps[propName] = requiredSet.has(propName) ? lowered : wrapNullable(ctx, lowered);
      nonCompRequired.push(propName);
    }

    const sig = canonicalKey({ props: nonCompProps, req: nonCompRequired });
    const existing = deduplicate ? bySignature.get(sig) : undefined;
    if (existing) {
      existing.names.push(name);
    } else {
      const entry: ProjectedBranch = {
        names: [name],
        nonComponentProps: nonCompProps,
        nonComponentRequired: nonCompRequired,
      };
      branches.push(entry);
      if (deduplicate) bySignature.set(sig, entry);
    }
  }

  const componentSchema: JsonObject = {
    anyOf: branches.map(branch => ({
      type: 'object',
      properties: {
        id: branch.nonComponentProps.id,
        component: { type: 'string', enum: [...branch.names] },
        ...Object.fromEntries(Object.entries(branch.nonComponentProps).filter(([k]) => k !== 'id')),
      },
      required: ['id', 'component', ...branch.nonComponentRequired.filter(k => k !== 'id')],
      additionalProperties: false,
    })),
  };

  const bindingEntrySchema: JsonObject = {
    type: 'object',
    properties: {
      name: { type: 'string' },
      server: { type: 'string' },
      tool: { type: 'string' },
      inputJson: { type: 'string' },
      pointer: wrapNullable(ctx, { type: 'string' }),
    },
    required: ['name', 'server', 'tool', 'inputJson', 'pointer'],
    additionalProperties: false,
  };

  const readableHints = new Map<string, string>();
  for (const [name, schema] of Object.entries(ctx.namedDefs)) {
    readableHints.set(canonicalKey(schema), name);
    readableHints.set(canonicalKey(wrapNullable(ctx, schema)), `Opt${name}`);
  }
  readableHints.set(canonicalKey({ anyOf: [{ type: 'string' }, { type: 'null' }] }), 'OptStr');
  readableHints.set(canonicalKey({ anyOf: [{ type: 'boolean' }, { type: 'null' }] }), 'OptBool');
  readableHints.set(canonicalKey({ anyOf: [{ type: 'integer' }, { type: 'null' }] }), 'OptInt');
  readableHints.set(canonicalKey({ anyOf: [{ type: 'number' }, { type: 'null' }] }), 'OptNum');
  readableHints.set(canonicalKey({ type: 'array', items: { type: 'string' } }), 'StrList');
  readableHints.set(
    canonicalKey(lowerToExpandedStrict({ $ref: 'common_types.json#/$defs/DataBinding' }, ctx)),
    'DataBinding',
  );
  readableHints.set(
    canonicalKey(lowerToExpandedStrict({ $ref: 'common_types.json#/$defs/Action' }, ctx)),
    'ActionEvent',
  );

  return { componentSchema, bindingEntrySchema, readableHints };
}

function hostBoundComponentNames(catalog: CatalogDefinition): string[] {
  return Object.entries(catalog.components)
    .filter(([, def]) => {
      const ext = isPlainObject(def.metadata) && isPlainObject(def.metadata.extensions)
        ? def.metadata.extensions.com_aimpact_genui
        : undefined;
      return isPlainObject(ext) && ext.hostBound === true;
    })
    .map(([name]) => name);
}

/**
 * Projects an effective desktop A2UI catalog into the four O1 (a) surface tools:
 * `create_surface`, `edit_surface`, `read_surface`, and `list_surfaces`.
 */
export function projectSurfaceToolset(
  catalog: CatalogDefinition = defaultCatalogJson as unknown as CatalogDefinition,
  options: ProjectionOptions = {},
): readonly ProjectedToolEntry[] {
  const compactDefs = options.compactDefs ?? true;
  const { componentSchema, bindingEntrySchema, readableHints } = buildExpandedComponentUnion(catalog, options);
  const hostBoundNames = hostBoundComponentNames(catalog);

  const rawCreateSchema: JsonObject = {
    type: 'object',
    properties: {
      presentation: { type: 'string', enum: ['card', 'report'] },
      components: { type: 'array', items: structuredClone(componentSchema) },
      bindings: { type: 'array', items: structuredClone(bindingEntrySchema) },
    },
    required: ['presentation', 'components', 'bindings'],
    additionalProperties: false,
  };

  const rawEditSchema: JsonObject = {
    type: 'object',
    properties: {
      surfaceId: { type: 'string' },
      baseRev: { type: 'integer' },
      upsertComponents: { type: 'array', items: structuredClone(componentSchema) },
      deleteComponentIds: { type: 'array', items: { type: 'string' } },
      addBindings: { type: 'array', items: structuredClone(bindingEntrySchema) },
      deleteBindingNames: { type: 'array', items: { type: 'string' } },
    },
    required: [
      'surfaceId',
      'baseRev',
      'upsertComponents',
      'deleteComponentIds',
      'addBindings',
      'deleteBindingNames',
    ],
    additionalProperties: false,
  };

  const createSchema = factorRepeatedSubschemas(rawCreateSchema, { compactNames: compactDefs, readableHints });
  const editSchema = factorRepeatedSubschemas(rawEditSchema, { compactNames: compactDefs, readableHints });

  const createTool: ProjectedToolEntry = {
    name: 'create_surface',
    description:
      `Creates a UI surface (presentation: card for inline widgets, report for multi-block reports with ReportRoot at id "root"). ` +
      `Submit flat A2UI components (id "root" required; containers reference child ids) and bindings. ` +
      `Host-bound components (${hostBoundNames.join(', ')}) set snapshot to {"@path":"/bindings/<name>"} matching bindings[] ` +
      `(inputJson: exact JSON object string of an earlier data tool call this turn) with no model numbers or asOf. ` +
      `Reports allow only layout/commentary/filter and Host-bound components; cited text may use only cited block numbers. ` +
      `Pass null for unused optional fields. Returns {surfaceId, rev}.`,
    inputSchema: createSchema,
  };

  const editTool: ProjectedToolEntry = {
    name: 'edit_surface',
    description:
      'Edits a visible surface at baseRev (use read_surface or list_surfaces first). ' +
      'Keyed by component id and binding name (pass [] for unused arrays): upsertComponents adds/replaces by id; ' +
      'deleteComponentIds deletes by id; addBindings adds new turn bindings; deleteBindingNames removes unused bindings. ' +
      'Existing bindings and Host-bound (id, component, binding) are immutable: delete and add a new id/binding to replace data. ' +
      'Pass null for unused optional fields. Returns {surfaceId, rev} or stale_base_rev with currentRev.',
    inputSchema: editSchema,
  };

  const readTool: ProjectedToolEntry = {
    name: 'read_surface',
    description:
      'Reads one visible surface in this thread: surfaceId, rev, presentation, title, component summaries (id, component, bindingName, children, citations, visibleWhen) and binding statuses (name, componentId, component, status, attempts, asOf). Never returns raw snapshot values.',
    inputSchema: {
      type: 'object',
      properties: {
        surfaceId: { type: 'string' },
      },
      required: ['surfaceId'],
      additionalProperties: false,
    },
  };

  const listTool: ProjectedToolEntry = {
    name: 'list_surfaces',
    description:
      'Lists visible surfaces in this thread (surfaceId, rev, presentation, title, component ids/types, binding names and block status; never raw snapshot values). Pass presentation "card" or "report", or null for all.',
    inputSchema: {
      type: 'object',
      properties: {
        presentation: {
          anyOf: [
            { type: 'string', enum: ['card', 'report'] },
            { type: 'null' },
          ],
        },
      },
      required: ['presentation'],
      additionalProperties: false,
    },
  };

  return [createTool, editTool, readTool, listTool];
}

/**
 * Pure byte-count calculation matching `examples/desktop-bot-app/scripts/report-checks/tools-list.ts:38,63`:
 * UTF-8 bytes of compact `JSON.stringify({ name, description, inputSchema })`.
 */
export function measureProjectedTools(
  tools: readonly ProjectedToolEntry[],
  budgetBytes = LEGACY_TOTAL_BUDGET_BYTES,
): ProjectedToolsetMeasurement {
  const measured: ProjectedToolBytes[] = tools.map(tool => {
    const entry = { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
    return {
      name: tool.name,
      toolBytes: utf8Bytes(entry),
      inputSchemaBytes: utf8Bytes(tool.inputSchema),
      descriptionBytes: utf8Bytes(tool.description),
    };
  });
  const totalToolBytes = measured.reduce((sum, t) => sum + t.toolBytes, 0);
  const totalInputSchemaBytes = measured.reduce((sum, t) => sum + t.inputSchemaBytes, 0);
  const totalDescriptionBytes = measured.reduce((sum, t) => sum + t.descriptionBytes, 0);
  return {
    tools: measured,
    totalToolBytes,
    totalInputSchemaBytes,
    totalDescriptionBytes,
    budgetBytes,
    deltaBytes: totalToolBytes - budgetBytes,
    withinBudget: totalToolBytes <= budgetBytes,
  };
}

// Strict-mode structural verification

const STRICT_FORBIDDEN_KEYWORDS = new Set([
  'oneOf',
  'allOf',
  'not',
  'const',
  'discriminator',
  'patternProperties',
  'propertyNames',
  'unevaluatedProperties',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'format',
  'pattern',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'default',
  '$schema',
  '$id',
  'allowedParents',
  'allowedChildren',
  'metadata',
]);

export interface StrictModeAudit {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly maxObjectDepth: number;
  readonly totalObjectProperties: number;
  readonly componentAnyOfBranches: number;
  readonly defsCount: number;
}

/** Audits one tool's `inputSchema` against the OpenAI + Anthropic + GLM strict-mode intersection. */
export function auditStrictModeSchema(root: JsonObject): StrictModeAudit {
  const violations: string[] = [];
  const defs = isPlainObject(root.$defs) ? root.$defs : {};
  const referencedDefs = new Set<string>();
  let maxObjectDepth = 0;
  let totalObjectProperties = 0;
  let componentAnyOfBranches = 0;

  if (root.type !== 'object') {
    violations.push('Root schema must have type "object"');
  }
  if ('oneOf' in root || 'anyOf' in root || 'allOf' in root) {
    violations.push('Root schema must not be a union (oneOf/anyOf/allOf)');
  }

  const visit = (node: unknown, ptr: string, objectDepth: number, stack: Set<string>): void => {
    if (!isPlainObject(node)) {
      violations.push(`${ptr}: schema node must be an object`);
      return;
    }

    for (const kw of Object.keys(node)) {
      if (STRICT_FORBIDDEN_KEYWORDS.has(kw)) {
        violations.push(`${ptr}: forbidden strict-mode keyword "${kw}"`);
      }
    }

    if (typeof node.$ref === 'string') {
      if (Object.keys(node).length !== 1) {
        violations.push(`${ptr}: $ref must not have sibling keywords`);
      }
      if (!node.$ref.startsWith('#/$defs/')) {
        violations.push(`${ptr}: $ref must target #/$defs/... (got ${node.$ref})`);
        return;
      }
      const defName = node.$ref.slice('#/$defs/'.length);
      if (!Object.hasOwn(defs, defName)) {
        violations.push(`${ptr}: unresolved $ref ${node.$ref}`);
        return;
      }
      referencedDefs.add(defName);
      if (stack.has(defName)) {
        violations.push(`${ptr}: cyclic $ref to #/$defs/${defName}`);
        return;
      }
      stack.add(defName);
      visit(defs[defName], `${ptr}->$defs/${defName}`, objectDepth, stack);
      stack.delete(defName);
      return;
    }

    if (node.type === 'object') {
      const nextDepth = objectDepth + 1;
      if (nextDepth > maxObjectDepth) maxObjectDepth = nextDepth;
      if (node.additionalProperties !== false) {
        violations.push(`${ptr}: object must set additionalProperties: false`);
      }
      if (!isPlainObject(node.properties)) {
        violations.push(`${ptr}: object must declare properties`);
      } else {
        const propKeys = Object.keys(node.properties);
        totalObjectProperties += propKeys.length;
        const req = Array.isArray(node.required) ? (node.required as string[]) : null;
        if (!req) {
          violations.push(`${ptr}: object must declare required`);
        } else {
          const reqSet = new Set(req);
          for (const k of propKeys) {
            if (!reqSet.has(k)) violations.push(`${ptr}: property "${k}" missing from required`);
          }
          for (const k of req) {
            if (!Object.hasOwn(node.properties, k)) violations.push(`${ptr}: required key "${k}" not in properties`);
          }
        }
        for (const [k, sub] of Object.entries(node.properties)) {
          visit(sub, `${ptr}/properties/${k}`, nextDepth, stack);
        }
      }
    }

    if (node.type === 'array') {
      if (!isPlainObject(node.items)) {
        violations.push(`${ptr}: array must declare typed items`);
      } else {
        visit(node.items, `${ptr}/items`, objectDepth, stack);
      }
    }

    if (Array.isArray(node.anyOf)) {
      if (node.anyOf.length === 0) violations.push(`${ptr}: anyOf must be non-empty`);
      if (
        node.anyOf.every(
          b => isPlainObject(b) && b.type === 'object' && isPlainObject(b.properties) && 'component' in b.properties,
        )
      ) {
        componentAnyOfBranches = node.anyOf.length;
      }
      node.anyOf.forEach((branch, idx) => visit(branch, `${ptr}/anyOf/${idx}`, objectDepth, stack));
    }
  };

  visit(root, '', 0, new Set());

  for (const defName of Object.keys(defs)) {
    if (!referencedDefs.has(defName)) {
      violations.push(`/$defs/${defName}: unreferenced definition`);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    maxObjectDepth,
    totalObjectProperties,
    componentAnyOfBranches,
    defsCount: Object.keys(defs).length,
  };
}

// Strict-mode argument normalization (boundary adapter to gen-ui admission)

export interface BindingSourceRef {
  readonly server: string;
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly pointer?: string;
}

export interface NormalizedSurfaceSubmission {
  readonly presentation: 'card' | 'report';
  readonly components: readonly JsonObject[];
  readonly bindings: Readonly<Record<string, BindingSourceRef>>;
}

export interface NormalizedSurfaceEdit {
  readonly surfaceId: string;
  readonly baseRev: number;
  readonly upsertComponents: readonly JsonObject[];
  readonly deleteComponentIds: readonly string[];
  readonly addBindings: Readonly<Record<string, BindingSourceRef>>;
  readonly deleteBindingNames: readonly string[];
}

export type NormalizeResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/**
 * Strips `null` from optional object properties (leaving `null` inside arrays such as `Table.rows` untouched)
 * so a strict-mode tool call converts back to exact A2UI v1.0 component instances before `gen-ui` admission.
 */
export function stripNullObjectProperties(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripNullObjectProperties);
  if (isPlainObject(value)) {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null) continue;
      out[k] = stripNullObjectProperties(v);
    }
    return out;
  }
  return value;
}

function normalizeBindingEntries(entries: readonly unknown[]): NormalizeResult<Record<string, BindingSourceRef>> {
  const out: Record<string, BindingSourceRef> = {};
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i];
    if (!isPlainObject(raw)) return { ok: false, error: `/bindings/${i}: expected object` };
    const { name, server, tool, inputJson, pointer } = raw;
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      return { ok: false, error: `/bindings/${i}/name: must match ^[A-Za-z0-9_-]{1,64}$` };
    }
    if (Object.hasOwn(out, name)) {
      return { ok: false, error: `/bindings/${i}/name: duplicate binding name "${name}"` };
    }
    if (typeof server !== 'string' || typeof tool !== 'string' || typeof inputJson !== 'string') {
      return { ok: false, error: `/bindings/${i}: server, tool, and inputJson must be strings` };
    }
    let parsedInput: unknown;
    try {
      parsedInput = JSON.parse(inputJson);
    } catch {
      return { ok: false, error: `/bindings/${i}/inputJson: invalid JSON` };
    }
    if (!isPlainObject(parsedInput)) {
      return { ok: false, error: `/bindings/${i}/inputJson: must parse to a JSON object` };
    }
    if (pointer !== null && pointer !== undefined && typeof pointer !== 'string') {
      return { ok: false, error: `/bindings/${i}/pointer: must be string or null` };
    }
    out[name] = {
      server,
      tool,
      input: parsedInput,
      ...(typeof pointer === 'string' ? { pointer } : {}),
    };
  }
  return { ok: true, value: out };
}

export function normalizeCreateSurfaceArgs(args: unknown): NormalizeResult<NormalizedSurfaceSubmission> {
  if (!isPlainObject(args)) return { ok: false, error: 'Arguments must be an object' };
  const { presentation, components, bindings } = args;
  if (presentation !== 'card' && presentation !== 'report') {
    return { ok: false, error: '/presentation: expected "card" or "report"' };
  }
  if (!Array.isArray(components)) return { ok: false, error: '/components: expected array' };
  if (!Array.isArray(bindings)) return { ok: false, error: '/bindings: expected array' };
  const normBindings = normalizeBindingEntries(bindings);
  if (!normBindings.ok) return normBindings;
  return {
    ok: true,
    value: {
      presentation,
      components: components.map(c => stripNullObjectProperties(c) as JsonObject),
      bindings: normBindings.value,
    },
  };
}

export function normalizeEditSurfaceArgs(args: unknown): NormalizeResult<NormalizedSurfaceEdit> {
  if (!isPlainObject(args)) return { ok: false, error: 'Arguments must be an object' };
  const { surfaceId, baseRev, upsertComponents, deleteComponentIds, addBindings, deleteBindingNames } = args;
  if (typeof surfaceId !== 'string' || surfaceId.length === 0) return { ok: false, error: '/surfaceId: expected non-empty string' };
  if (typeof baseRev !== 'number' || !Number.isInteger(baseRev) || baseRev < 1) {
    return { ok: false, error: '/baseRev: expected positive integer' };
  }
  if (!Array.isArray(upsertComponents)) return { ok: false, error: '/upsertComponents: expected array' };
  if (!Array.isArray(deleteComponentIds) || deleteComponentIds.some(id => typeof id !== 'string')) {
    return { ok: false, error: '/deleteComponentIds: expected string array' };
  }
  if (!Array.isArray(addBindings)) return { ok: false, error: '/addBindings: expected array' };
  if (!Array.isArray(deleteBindingNames) || deleteBindingNames.some(n => typeof n !== 'string')) {
    return { ok: false, error: '/deleteBindingNames: expected string array' };
  }
  const normBindings = normalizeBindingEntries(addBindings);
  if (!normBindings.ok) return normBindings;
  return {
    ok: true,
    value: {
      surfaceId,
      baseRev,
      upsertComponents: upsertComponents.map(c => stripNullObjectProperties(c) as JsonObject),
      deleteComponentIds: [...(deleteComponentIds as string[])],
      addBindings: normBindings.value,
      deleteBindingNames: [...(deleteBindingNames as string[])],
    },
  };
}

// Model-safe read_surface / list_surfaces result projections (never expose raw snapshot values)

export type BlockStatus = 'ready' | 'partial' | 'empty' | 'degraded' | 'failed';

export interface StoredSurfaceBinding {
  readonly name: string;
  readonly componentId: string;
  readonly component: string;
  readonly status: BlockStatus;
  readonly attempts: number;
  readonly asOf: string | null;
  /** Host-only verified snapshot data; MUST NEVER be projected to model-facing read/list responses. */
  readonly snapshotRoot: unknown;
}

export interface StoredSurfaceRecord {
  readonly surfaceId: string;
  readonly rev: number;
  readonly presentation: 'card' | 'report';
  readonly components: readonly JsonObject[];
  readonly bindings: readonly StoredSurfaceBinding[];
  /** Host-only A2UI dataModel; MUST NEVER be projected to model-facing read/list responses. */
  readonly dataModel?: Readonly<Record<string, unknown>>;
}

export interface SurfaceComponentSummary {
  readonly id: string;
  readonly component: string;
  readonly bindingName?: string;
  readonly blockStatus?: BlockStatus;
  readonly attempts?: number;
  readonly children?: readonly string[];
  readonly citations?: readonly string[];
  readonly visibleWhen?: { readonly filter: string; readonly in: readonly string[] };
}

export interface SurfaceBindingSummary {
  readonly name: string;
  readonly componentId: string;
  readonly component: string;
  readonly status: BlockStatus;
  readonly attempts: number;
  readonly asOf: string | null;
}

export interface ReadSurfaceResult {
  readonly surfaceId: string;
  readonly rev: number;
  readonly presentation: 'card' | 'report';
  readonly title: string | null;
  readonly components: readonly SurfaceComponentSummary[];
  readonly bindings: readonly SurfaceBindingSummary[];
}

export interface ListSurfaceEntry {
  readonly surfaceId: string;
  readonly rev: number;
  readonly presentation: 'card' | 'report';
  readonly title: string | null;
  readonly componentIds: readonly string[];
  readonly componentTypes: readonly string[];
  readonly bindings: readonly {
    readonly name: string;
    readonly component: string;
    readonly status: BlockStatus;
  }[];
}

export interface ListSurfacesResult {
  readonly surfaces: readonly ListSurfaceEntry[];
  readonly truncated: boolean;
}

function surfaceTitle(components: readonly JsonObject[]): string | null {
  const root = components.find(c => c.id === 'root');
  if (!root) return null;
  if (typeof root.title === 'string' && root.title.length > 0) return root.title;
  return null;
}

/** Projects a stored surface into a model-safe `read_surface` response (zero raw snapshot values). */
export function projectReadSurface(stored: StoredSurfaceRecord): ReadSurfaceResult {
  const bindingByCompId = new Map(stored.bindings.map(b => [b.componentId, b]));
  return {
    surfaceId: stored.surfaceId,
    rev: stored.rev,
    presentation: stored.presentation,
    title: surfaceTitle(stored.components),
    components: stored.components.map(comp => {
      const id = String(comp.id);
      const component = String(comp.component);
      const binding = bindingByCompId.get(id);
      return {
        id,
        component,
        ...(binding
          ? { bindingName: binding.name, blockStatus: binding.status, attempts: binding.attempts }
          : {}),
        ...(Array.isArray(comp.children) ? { children: comp.children.map(String) } : {}),
        ...(Array.isArray(comp.citations) ? { citations: comp.citations.map(String) } : {}),
        ...(isPlainObject(comp.visibleWhen) && typeof comp.visibleWhen.filter === 'string' && Array.isArray(comp.visibleWhen.in)
          ? { visibleWhen: { filter: comp.visibleWhen.filter, in: comp.visibleWhen.in.map(String) } }
          : {}),
      };
    }),
    bindings: stored.bindings.map(b => ({
      name: b.name,
      componentId: b.componentId,
      component: b.component,
      status: b.status,
      attempts: b.attempts,
      asOf: b.asOf,
    })),
  };
}

/** Projects stored surfaces into a model-safe `list_surfaces` response (zero raw snapshot values). */
export function projectListSurfaces(
  stored: readonly StoredSurfaceRecord[],
  filter: { readonly presentation?: 'card' | 'report' | null; readonly limit?: number } = {},
): ListSurfacesResult {
  const filtered = filter.presentation
    ? stored.filter(s => s.presentation === filter.presentation)
    : [...stored];
  const limit = filter.limit ?? 50;
  const sliced = filtered.slice(0, limit);
  return {
    surfaces: sliced.map(s => ({
      surfaceId: s.surfaceId,
      rev: s.rev,
      presentation: s.presentation,
      title: surfaceTitle(s.components),
      componentIds: s.components.map(c => String(c.id)),
      componentTypes: s.components.map(c => String(c.component)),
      bindings: s.bindings.map(b => ({
        name: b.name,
        component: b.component,
        status: b.status,
      })),
    })),
    truncated: filtered.length > limit,
  };
}
