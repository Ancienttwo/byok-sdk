/**
 * Pure, zero-dependency validator for A2UI v1.0 catalog definitions (ADR-068 S0b).
 *
 * Evaluates a catalog document directly against the pinned upstream A2UI v1.0
 * `catalog_definition.json` + `common_types.json` Draft 2020-12 schemas
 * (`a2ui-project/a2ui@5086aa3822426e875ad2951a2c8e1a272e01f581`), plus the
 * `gen-ui#5` D3.1 Host-bound registration checks and ADR-068 D4 desktop policy.
 */
import catalogDefinitionSchema from './spec/catalog_definition.json' with { type: 'json' };
import commonTypesSchema from './spec/common_types.json' with { type: 'json' };

export type JsonObject = Record<string, unknown>;

export interface ValidationIssue {
  readonly pointer: string;
  readonly keyword: string;
  readonly message: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly issues: readonly ValidationIssue[];
}

const DRAFT_2020_12_META_URI = 'https://json-schema.org/draft/2020-12/schema';
const CATALOG_DEF_URI = 'https://a2ui.org/specification/v1_0/catalog_definition.json';
const COMMON_TYPES_URI = 'https://a2ui.org/specification/v1_0/common_types.json';

const VALID_JSON_TYPES = new Set(['null', 'boolean', 'object', 'array', 'number', 'string', 'integer']);
const DECL_ALLOWED_KEYS = new Set(['hostBound', 'dataProp', 'evidence', 'citable', 'asOf']);
const D4_FORBIDDEN_COMPONENTS = new Set([
  'TextField',
  'NumberInput',
  'DateTimeInput',
  'Slider',
  'Image',
  'Video',
  'AudioPlayer',
]);

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function escapePointer(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

function joinPointer(base: string, token: string | number): string {
  return `${base}/${escapePointer(String(token))}`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

function matchesJsonType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'object': return isPlainObject(value);
    case 'array': return Array.isArray(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'string': return typeof value === 'string';
    default: return false;
  }
}

function resolveJsonPointer(doc: JsonObject, fragment: string): unknown {
  if (fragment === '' || fragment === '/') return doc;
  const parts = fragment.replace(/^\//, '').split('/').map(p => p.replaceAll('~1', '/').replaceAll('~0', '~'));
  let cur: unknown = doc;
  for (const part of parts) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * Validates that a value is a well-formed JSON Schema Draft 2020-12 schema object (or boolean schema).
 * Covers the standard core, applicator, validation, meta-data, and format vocabularies.
 */
function validateDraft202012Schema(value: unknown, pointer: string, issues: ValidationIssue[]): void {
  if (typeof value === 'boolean') return;
  if (!isPlainObject(value)) {
    issues.push({ pointer, keyword: '$ref', message: 'Expected JSON Schema object or boolean' });
    return;
  }

  const checkSubschema = (sub: unknown, subPtr: string) => validateDraft202012Schema(sub, subPtr, issues);
  const checkSchemaMap = (map: unknown, mapPtr: string, kw: string) => {
    if (!isPlainObject(map)) {
      issues.push({ pointer: mapPtr, keyword: kw, message: `${kw} must be an object mapping names to schemas` });
      return;
    }
    for (const [k, v] of Object.entries(map)) checkSubschema(v, joinPointer(mapPtr, k));
  };
  const checkSchemaArray = (arr: unknown, arrPtr: string, kw: string) => {
    if (!Array.isArray(arr) || arr.length === 0) {
      issues.push({ pointer: arrPtr, keyword: kw, message: `${kw} must be a non-empty array of schemas` });
      return;
    }
    arr.forEach((item, idx) => checkSubschema(item, joinPointer(arrPtr, idx)));
  };

  if ('type' in value) {
    const t = value.type;
    const valid =
      (typeof t === 'string' && VALID_JSON_TYPES.has(t)) ||
      (Array.isArray(t) && t.length > 0 && t.every(x => typeof x === 'string' && VALID_JSON_TYPES.has(x)) && new Set(t).size === t.length);
    if (!valid) issues.push({ pointer: joinPointer(pointer, 'type'), keyword: 'type', message: 'Invalid JSON Schema type' });
  }
  if ('enum' in value && (!Array.isArray(value.enum) || value.enum.length === 0)) {
    issues.push({ pointer: joinPointer(pointer, 'enum'), keyword: 'enum', message: 'enum must be a non-empty array' });
  }
  if ('required' in value) {
    if (!Array.isArray(value.required) || !value.required.every(x => typeof x === 'string') || new Set(value.required).size !== value.required.length) {
      issues.push({ pointer: joinPointer(pointer, 'required'), keyword: 'required', message: 'required must be an array of unique strings' });
    }
  }
  for (const kw of ['properties', 'patternProperties', '$defs', 'dependentSchemas'] as const) {
    if (kw in value) checkSchemaMap(value[kw], joinPointer(pointer, kw), kw);
  }
  for (const kw of ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const) {
    if (kw in value) checkSchemaArray(value[kw], joinPointer(pointer, kw), kw);
  }
  for (const kw of ['items', 'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'contains', 'not', 'if', 'then', 'else'] as const) {
    if (kw in value) checkSubschema(value[kw], joinPointer(pointer, kw));
  }
  for (const kw of ['$ref', '$schema', '$id', 'title', 'description', 'pattern', 'format'] as const) {
    if (kw in value && typeof value[kw] !== 'string') {
      issues.push({ pointer: joinPointer(pointer, kw), keyword: kw, message: `${kw} must be a string` });
    }
  }
  for (const kw of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'] as const) {
    if (kw in value && (typeof value[kw] !== 'number' || !Number.isInteger(value[kw]) || (value[kw] as number) < 0)) {
      issues.push({ pointer: joinPointer(pointer, kw), keyword: kw, message: `${kw} must be a non-negative integer` });
    }
  }
  for (const kw of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const) {
    if (kw in value && (typeof value[kw] !== 'number' || !Number.isFinite(value[kw]))) {
      issues.push({ pointer: joinPointer(pointer, kw), keyword: kw, message: `${kw} must be a finite number` });
    }
  }
  if ('uniqueItems' in value && typeof value.uniqueItems !== 'boolean') {
    issues.push({ pointer: joinPointer(pointer, 'uniqueItems'), keyword: 'uniqueItems', message: 'uniqueItems must be a boolean' });
  }
  if ('pattern' in value && typeof value.pattern === 'string') {
    try {
      new RegExp(value.pattern, 'u');
    } catch {
      issues.push({ pointer: joinPointer(pointer, 'pattern'), keyword: 'pattern', message: 'Invalid RegExp pattern' });
    }
  }
}

interface EvalOutcome {
  readonly issues: ValidationIssue[];
  readonly evaluatedProps: Set<string>;
}

const REGISTRY = new Map<string, JsonObject>([
  [CATALOG_DEF_URI, catalogDefinitionSchema as JsonObject],
  [COMMON_TYPES_URI, commonTypesSchema as JsonObject],
]);

function resolveSchemaRef(ref: string, currentBaseUri: string): { schema: unknown; baseUri: string } | { metaSchema: true } | null {
  if (ref === DRAFT_2020_12_META_URI) return { metaSchema: true };
  const [uriPart, fragment = ''] = ref.split('#');
  const targetUri = uriPart === ''
    ? currentBaseUri
    : uriPart.startsWith('http://') || uriPart.startsWith('https://')
      ? uriPart
      : new URL(uriPart, currentBaseUri).href;
  const doc = REGISTRY.get(targetUri);
  if (!doc) return null;
  const target = resolveJsonPointer(doc, fragment);
  return target === undefined ? null : { schema: target, baseUri: targetUri };
}

function evaluateSchema(
  value: unknown,
  schema: unknown,
  baseUri: string,
  pointer: string,
): EvalOutcome {
  const issues: ValidationIssue[] = [];
  const evaluatedProps = new Set<string>();

  if (typeof schema === 'boolean') {
    if (!schema) issues.push({ pointer, keyword: 'false', message: 'Schema rejects all values' });
    return { issues, evaluatedProps };
  }
  if (!isPlainObject(schema)) {
    issues.push({ pointer, keyword: 'schema', message: 'Invalid schema node' });
    return { issues, evaluatedProps };
  }

  if (typeof schema.$ref === 'string') {
    const resolved = resolveSchemaRef(schema.$ref, baseUri);
    if (!resolved) {
      issues.push({ pointer, keyword: '$ref', message: `Unresolved $ref ${schema.$ref}` });
    } else if ('metaSchema' in resolved) {
      validateDraft202012Schema(value, pointer, issues);
    } else {
      const sub = evaluateSchema(value, resolved.schema, resolved.baseUri, pointer);
      issues.push(...sub.issues);
      for (const p of sub.evaluatedProps) evaluatedProps.add(p);
    }
  }

  if ('type' in schema) {
    const expected = Array.isArray(schema.type) ? (schema.type as string[]) : [String(schema.type)];
    if (!expected.some(t => matchesJsonType(value, t))) {
      issues.push({ pointer, keyword: 'type', message: `Expected type ${expected.join(' | ')}` });
      return { issues, evaluatedProps };
    }
  }

  if ('const' in schema && !deepEqual(value, schema.const)) {
    issues.push({ pointer, keyword: 'const', message: `Expected const ${JSON.stringify(schema.const)}` });
  }

  if (Array.isArray(schema.enum) && !schema.enum.some(option => deepEqual(value, option))) {
    issues.push({ pointer, keyword: 'enum', message: `Expected one of ${JSON.stringify(schema.enum)}` });
  }

  if (typeof value === 'string') {
    if (typeof schema.pattern === 'string') {
      const re = new RegExp(schema.pattern, 'u');
      if (!re.test(value)) issues.push({ pointer, keyword: 'pattern', message: `String does not match ${schema.pattern}` });
    }
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      issues.push({ pointer, keyword: 'minLength', message: `Length must be >= ${schema.minLength}` });
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      issues.push({ pointer, keyword: 'maxLength', message: `Length must be <= ${schema.maxLength}` });
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      issues.push({ pointer, keyword: 'minItems', message: `Array must have >= ${schema.minItems} items` });
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      issues.push({ pointer, keyword: 'maxItems', message: `Array must have <= ${schema.maxItems} items` });
    }
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i++) {
        for (let j = i + 1; j < value.length; j++) {
          if (deepEqual(value[i], value[j])) {
            issues.push({ pointer: joinPointer(pointer, j), keyword: 'uniqueItems', message: 'Array items must be unique' });
            break;
          }
        }
      }
    }
    if ('items' in schema) {
      value.forEach((item, idx) => {
        issues.push(...evaluateSchema(item, schema.items, baseUri, joinPointer(pointer, idx)).issues);
      });
    }
    if ('contains' in schema) {
      const matched = value.some((item, idx) => evaluateSchema(item, schema.contains, baseUri, joinPointer(pointer, idx)).issues.length === 0);
      if (!matched) issues.push({ pointer, keyword: 'contains', message: 'Array contains no matching item' });
    }
  }

  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const req of schema.required as string[]) {
        if (!Object.hasOwn(value, req)) {
          issues.push({ pointer: joinPointer(pointer, req), keyword: 'required', message: `Missing required property "${req}"` });
        }
      }
    }

    if ('propertyNames' in schema) {
      for (const key of Object.keys(value)) {
        const keyRes = evaluateSchema(key, schema.propertyNames, baseUri, joinPointer(pointer, key));
        issues.push(...keyRes.issues);
      }
    }

    const declaredProps = isPlainObject(schema.properties) ? schema.properties : {};
    const patternEntries = isPlainObject(schema.patternProperties)
      ? Object.entries(schema.patternProperties).map(([pat, sub]) => [new RegExp(pat, 'u'), sub] as const)
      : [];

    for (const [key, propVal] of Object.entries(value)) {
      let matchedHere = false;
      if (Object.hasOwn(declaredProps, key)) {
        matchedHere = true;
        evaluatedProps.add(key);
        issues.push(...evaluateSchema(propVal, declaredProps[key], baseUri, joinPointer(pointer, key)).issues);
      }
      for (const [re, sub] of patternEntries) {
        if (re.test(key)) {
          matchedHere = true;
          evaluatedProps.add(key);
          issues.push(...evaluateSchema(propVal, sub, baseUri, joinPointer(pointer, key)).issues);
        }
      }
      if (!matchedHere && 'additionalProperties' in schema) {
        evaluatedProps.add(key);
        if (schema.additionalProperties === false) {
          issues.push({
            pointer: joinPointer(pointer, key),
            keyword: 'additionalProperties',
            message: `Additional property "${key}" is not allowed`,
          });
        } else {
          issues.push(...evaluateSchema(propVal, schema.additionalProperties, baseUri, joinPointer(pointer, key)).issues);
        }
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      const sub = evaluateSchema(value, branch, baseUri, pointer);
      issues.push(...sub.issues);
      for (const p of sub.evaluatedProps) evaluatedProps.add(p);
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const branchResults = schema.anyOf.map(branch => ({
      branch,
      res: evaluateSchema(value, branch, baseUri, pointer),
    }));
    const passing = branchResults.filter(({ res }) => res.issues.length === 0);
    if (passing.length === 0) {
      const isNullBranch = (node: unknown): boolean => isPlainObject(node) && node.type === 'null' && Object.keys(node).length === 1;
      const unwrapBranch = (node: unknown): JsonObject | null => {
        if (!isPlainObject(node)) return null;
        if (typeof node.$ref === 'string') {
          const resolved = resolveSchemaRef(node.$ref, baseUri);
          return resolved && 'schema' in resolved && isPlainObject(resolved.schema) ? resolved.schema : null;
        }
        return node;
      };
      let surfaced: readonly ValidationIssue[] | undefined;
      if (branchResults.length === 2 && value !== null) {
        const [first, second] = branchResults;
        if (first && second) {
          if (isNullBranch(first.branch) && !isNullBranch(second.branch)) surfaced = second.res.issues;
          else if (isNullBranch(second.branch) && !isNullBranch(first.branch)) surfaced = first.res.issues;
        }
      }
      if (surfaced === undefined && isPlainObject(value)) {
        for (const disc of ['component', 'type'] as const) {
          const discVal = value[disc];
          if (typeof discVal !== 'string') continue;
          const matched = branchResults.filter(({ branch }) => {
            const target = unwrapBranch(branch);
            const prop = target && isPlainObject(target.properties) ? target.properties[disc] : undefined;
            if (!isPlainObject(prop)) return false;
            return prop.const === discVal || (Array.isArray(prop.enum) && prop.enum.includes(discVal));
          });
          if (matched.length === 1) {
            surfaced = matched[0]!.res.issues;
            break;
          }
        }
      }
      if (surfaced !== undefined && surfaced.length > 0) {
        issues.push(...surfaced);
      } else {
        issues.push({ pointer, keyword: 'anyOf', message: 'Value did not match any branch of anyOf' });
      }
    } else {
      for (const { res } of passing) for (const p of res.evaluatedProps) evaluatedProps.add(p);
    }
  }

  if (Array.isArray(schema.oneOf)) {
    const passing = schema.oneOf
      .map(branch => evaluateSchema(value, branch, baseUri, pointer))
      .filter(res => res.issues.length === 0);
    if (passing.length !== 1) {
      issues.push({ pointer, keyword: 'oneOf', message: `Value matched ${passing.length} branches of oneOf (expected 1)` });
    } else {
      for (const p of passing[0]!.evaluatedProps) evaluatedProps.add(p);
    }
  }

  if ('not' in schema) {
    const sub = evaluateSchema(value, schema.not, baseUri, pointer);
    if (sub.issues.length === 0) {
      issues.push({ pointer, keyword: 'not', message: 'Value matched forbidden "not" schema' });
    }
  }

  if ('if' in schema) {
    const cond = evaluateSchema(value, schema.if, baseUri, pointer);
    if (cond.issues.length === 0) {
      for (const p of cond.evaluatedProps) evaluatedProps.add(p);
      if ('then' in schema) {
        const sub = evaluateSchema(value, schema.then, baseUri, pointer);
        issues.push(...sub.issues);
        for (const p of sub.evaluatedProps) evaluatedProps.add(p);
      }
    } else if ('else' in schema) {
      const sub = evaluateSchema(value, schema.else, baseUri, pointer);
      issues.push(...sub.issues);
      for (const p of sub.evaluatedProps) evaluatedProps.add(p);
    }
  }

  if (isPlainObject(value) && 'unevaluatedProperties' in schema) {
    for (const [key, propVal] of Object.entries(value)) {
      if (!evaluatedProps.has(key)) {
        issues.push(...evaluateSchema(propVal, schema.unevaluatedProperties, baseUri, joinPointer(pointer, key)).issues);
        evaluatedProps.add(key);
      }
    }
  }

  return { issues, evaluatedProps };
}

/** Validates a catalog JSON document against upstream A2UI v1.0 `catalog_definition.json`. */
export function validateAgainstA2uiCatalogDefinition(catalog: unknown): ValidationResult {
  const { issues } = evaluateSchema(catalog, catalogDefinitionSchema, CATALOG_DEF_URI, '');
  return { ok: issues.length === 0, issues };
}

/** Validates an arbitrary JSON payload against a self-contained JSON Schema (including internal `#/$defs/...`). */
export function validateJsonAgainstSchema(value: unknown, rootSchema: JsonObject): ValidationResult {
  const docUri = 'https://aimpact.dev/s0b/inline-schema.json';
  REGISTRY.set(docUri, rootSchema);
  try {
    const { issues } = evaluateSchema(value, rootSchema, docUri, '');
    return { ok: issues.length === 0, issues };
  } finally {
    REGISTRY.delete(docUri);
  }
}

function resolveCatalogDef(ref: string, defs: JsonObject): JsonObject | null {
  if (!ref.startsWith('#/$defs/')) return null;
  const name = ref.slice('#/$defs/'.length);
  const target = defs[name];
  return isPlainObject(target) ? target : null;
}

function isDataBindingRef(schema: unknown): boolean {
  return isPlainObject(schema) && schema.$ref === 'common_types.json#/$defs/DataBinding';
}

function isExactVisibleWhen(schema: unknown, defs: JsonObject): boolean {
  if (!isPlainObject(schema)) return false;
  const resolved = typeof schema.$ref === 'string' ? resolveCatalogDef(schema.$ref, defs) : schema;
  if (!resolved || resolved.type !== 'object' || resolved.additionalProperties !== false) return false;
  if (!isPlainObject(resolved.properties)) return false;
  const keys = Object.keys(resolved.properties).sort();
  if (keys.length !== 2 || keys[0] !== 'filter' || keys[1] !== 'in') return false;
  const filter = resolved.properties.filter;
  const inProp = resolved.properties.in;
  if (!isPlainObject(filter) || filter.type !== 'string' || filter.$ref || filter.oneOf || filter.anyOf) return false;
  if (!isPlainObject(inProp) || inProp.type !== 'array' || !isPlainObject(inProp.items) || inProp.items.type !== 'string') return false;
  const req = Array.isArray(resolved.required) ? [...(resolved.required as string[])].sort() : [];
  return req.length === 2 && req[0] === 'filter' && req[1] === 'in';
}

function hasNumericOrFunction(schema: unknown, defs: JsonObject, seen = new Set<unknown>()): boolean {
  if (!isPlainObject(schema) || seen.has(schema)) return false;
  seen.add(schema);
  if (typeof schema.$ref === 'string') {
    if (
      schema.$ref === 'common_types.json#/$defs/DynamicNumber' ||
      schema.$ref === 'common_types.json#/$defs/FunctionCall' ||
      schema.$ref === 'common_types.json#/$defs/DynamicValue'
    ) {
      return true;
    }
    const target = resolveCatalogDef(schema.$ref, defs);
    return target ? hasNumericOrFunction(target, defs, seen) : false;
  }
  if (schema.type === 'number' || schema.type === 'integer') return true;
  if (typeof schema.const === 'number') return true;
  if (Array.isArray(schema.enum) && schema.enum.some(v => typeof v === 'number')) return true;
  if (isPlainObject(schema.properties)) {
    if ('@call' in schema.properties) return true;
    for (const child of Object.values(schema.properties)) {
      if (hasNumericOrFunction(child, defs, seen)) return true;
    }
  }
  if (schema.items && hasNumericOrFunction(schema.items, defs, seen)) return true;
  for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
    if (Array.isArray(schema[key]) && (schema[key] as unknown[]).some(b => hasNumericOrFunction(b, defs, seen))) return true;
  }
  return false;
}

function isAllowedHostBoundAuxProp(propName: string, propSchema: unknown, defs: JsonObject): boolean {
  if (propName === 'visibleWhen') return isExactVisibleWhen(propSchema, defs);
  if (!isPlainObject(propSchema)) return false;
  if (typeof propSchema.$ref === 'string') {
    const resolved = resolveCatalogDef(propSchema.$ref, defs);
    if (!resolved) return false;
    return isAllowedHostBoundAuxProp(propName, resolved, defs);
  }
  if (propSchema.oneOf || propSchema.anyOf || propSchema.allOf) return false;
  if (propSchema.type === 'boolean') return true;
  if (propSchema.type === 'string') {
    return !Array.isArray(propSchema.enum) || propSchema.enum.every(v => typeof v === 'string');
  }
  if (propSchema.type === 'array' && isPlainObject(propSchema.items) && !propSchema.items.$ref && propSchema.items.type === 'string') {
    return true;
  }
  return false;
}

const COMMON_DEFS = isPlainObject((commonTypesSchema as JsonObject).$defs)
  ? ((commonTypesSchema as JsonObject).$defs as JsonObject)
  : {};

function validateCatalogRefs(node: unknown, catalog: JsonObject, pointer: string, issues: ValidationIssue[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, idx) => validateCatalogRefs(item, catalog, joinPointer(pointer, idx), issues));
    return;
  }
  if (!isPlainObject(node)) return;
  if (typeof node.$ref === 'string') {
    const ref = node.$ref;
    if (ref.startsWith('common_types.json#/$defs/')) {
      const defName = ref.slice('common_types.json#/$defs/'.length);
      if (!Object.hasOwn(COMMON_DEFS, defName)) {
        issues.push({ pointer: joinPointer(pointer, '$ref'), keyword: '$ref', message: `Unknown common_types def "${defName}"` });
      }
    } else if (ref.startsWith('#/')) {
      if (resolveJsonPointer(catalog, ref.slice(1)) === undefined) {
        issues.push({ pointer: joinPointer(pointer, '$ref'), keyword: '$ref', message: `Unresolved local $ref "${ref}"` });
      }
    } else {
      issues.push({ pointer: joinPointer(pointer, '$ref'), keyword: '$ref', message: `Disallowed external $ref "${ref}"` });
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === '$ref') continue;
    validateCatalogRefs(v, catalog, joinPointer(pointer, k), issues);
  }
}

/**
 * Validates ADR-068 D3.1 (`gen-ui#5`) Host-binding registration rules and D4 desktop policy
 * on top of A2UI v1.0 `catalog_definition.json` conformance.
 */
export function validateDesktopEffectiveCatalog(catalog: unknown): ValidationResult {
  const schemaCheck = validateAgainstA2uiCatalogDefinition(catalog);
  const issues: ValidationIssue[] = [...schemaCheck.issues];
  if (!isPlainObject(catalog)) return { ok: false, issues };

  if (catalog.protocolVersion !== '1.0') {
    issues.push({ pointer: '/protocolVersion', keyword: 'protocolVersion', message: 'Expected protocolVersion "1.0"' });
  }
  if (isPlainObject(catalog.components)) validateCatalogRefs(catalog.components, catalog, '/components', issues);
  if (isPlainObject(catalog.$defs)) validateCatalogRefs(catalog.$defs, catalog, '/$defs', issues);

  // D4 desktop policy: no catalog functions.
  if (isPlainObject(catalog.functions) && Object.keys(catalog.functions).length > 0) {
    issues.push({ pointer: '/functions', keyword: 'd4_policy', message: 'D4 desktop policy forbids catalog functions' });
  }
  const defs = isPlainObject(catalog.$defs) ? catalog.$defs : {};
  if (!deepEqual(defs.anyFunction, { not: {} })) {
    issues.push({ pointer: '/$defs/anyFunction', keyword: 'd4_policy', message: 'D4 desktop policy requires $defs.anyFunction to be {"not":{}}' });
  }

  const components = isPlainObject(catalog.components) ? catalog.components : {};
  const anyCompRefs = new Set<string>();
  if (isPlainObject(defs.anyComponent) && Array.isArray(defs.anyComponent.oneOf)) {
    for (const branch of defs.anyComponent.oneOf) {
      if (isPlainObject(branch) && typeof branch.$ref === 'string') anyCompRefs.add(branch.$ref);
    }
  }

  for (const [name, rawComp] of Object.entries(components)) {
    const compPtr = joinPointer('/components', name);
    if (D4_FORBIDDEN_COMPONENTS.has(name)) {
      issues.push({ pointer: compPtr, keyword: 'd4_policy', message: `Component "${name}" is forbidden by D4 desktop policy` });
    }
    if (!anyCompRefs.has(`#/components/${name}`)) {
      issues.push({ pointer: '/$defs/anyComponent', keyword: 'anyComponent', message: `Component "${name}" missing from $defs.anyComponent.oneOf` });
    }
    if (!isPlainObject(rawComp)) continue;

    const props = isPlainObject(rawComp.properties) ? rawComp.properties : {};
    const compConst = isPlainObject(props.component) ? props.component.const : undefined;
    if (compConst !== name) {
      issues.push({ pointer: joinPointer(compPtr, 'properties/component'), keyword: 'const', message: `properties.component.const must equal "${name}"` });
    }
    const req = Array.isArray(rawComp.required) ? (rawComp.required as string[]) : [];
    if (!req.includes('component')) {
      issues.push({ pointer: joinPointer(compPtr, 'required'), keyword: 'required', message: 'Component required list must include "component"' });
    }

    // D3.1 Host-binding declaration checks (aimpact-inc/gen-ui#5).
    const ext = isPlainObject(rawComp.metadata) && isPlainObject(rawComp.metadata.extensions)
      ? rawComp.metadata.extensions.com_aimpact_genui
      : undefined;
    if (ext !== undefined) {
      const declPtr = `${compPtr}/metadata/extensions/com_aimpact_genui`;
      if (!isPlainObject(ext)) {
        issues.push({ pointer: declPtr, keyword: 'registration_declaration', message: 'com_aimpact_genui must be an object' });
        continue;
      }
      for (const k of Object.keys(ext)) {
        if (!DECL_ALLOWED_KEYS.has(k)) {
          issues.push({ pointer: joinPointer(declPtr, k), keyword: 'registration_declaration', message: `Unknown declaration key "${k}"` });
        }
      }
      if (ext.hostBound !== true) {
        issues.push({ pointer: joinPointer(declPtr, 'hostBound'), keyword: 'registration_declaration', message: 'hostBound must be true' });
      }
      if (typeof ext.dataProp !== 'string' || ext.dataProp.length === 0) {
        issues.push({ pointer: joinPointer(declPtr, 'dataProp'), keyword: 'registration_declaration', message: 'dataProp must be a non-empty string' });
        continue;
      }
      if (!Array.isArray(ext.evidence) || ext.evidence.some(p => typeof p !== 'string' || !p.startsWith('/'))) {
        issues.push({ pointer: joinPointer(declPtr, 'evidence'), keyword: 'registration_declaration', message: 'evidence must be an array of JSON Pointers' });
      }
      if (typeof ext.citable !== 'boolean') {
        issues.push({ pointer: joinPointer(declPtr, 'citable'), keyword: 'registration_declaration', message: 'citable must be a boolean' });
      }
      if (ext.asOf !== undefined && (typeof ext.asOf !== 'string' || !ext.asOf.startsWith('/'))) {
        issues.push({ pointer: joinPointer(declPtr, 'asOf'), keyword: 'registration_declaration', message: 'asOf must be a JSON Pointer string' });
      }

      const dataProp = ext.dataProp;
      if (!isDataBindingRef(props[dataProp])) {
        issues.push({
          pointer: joinPointer(`${compPtr}/properties`, dataProp),
          keyword: 'registration_data_prop',
          message: `dataProp "${dataProp}" must reference common_types.json#/$defs/DataBinding`,
        });
      }
      if (!req.includes(dataProp)) {
        issues.push({
          pointer: joinPointer(compPtr, 'required'),
          keyword: 'registration_data_prop',
          message: `Host-bound component "${name}" must require "${dataProp}"`,
        });
      }
      if ('code' in props || 'asOf' in props) {
        issues.push({
          pointer: compPtr,
          keyword: 'd3_5_subject_from_snapshot',
          message: `Host-bound component "${name}" must not declare model-supplied "code" or "asOf" props`,
        });
      }
      for (const [propName, propSchema] of Object.entries(props)) {
        if (propName === 'component' || propName === dataProp) continue;
        const propPtr = joinPointer(`${compPtr}/properties`, propName);
        if (isDataBindingRef(propSchema)) {
          issues.push({ pointer: propPtr, keyword: 'registration_data_prop', message: `Host-bound component "${name}" may have only one DataBinding prop` });
        } else if (hasNumericOrFunction(propSchema, defs)) {
          issues.push({ pointer: propPtr, keyword: 'registration_numeric_prop', message: `Host-bound component "${name}" prop "${propName}" forbids numbers/functions` });
        } else if (!isAllowedHostBoundAuxProp(propName, propSchema, defs)) {
          issues.push({ pointer: propPtr, keyword: 'registration_prop_type', message: `Host-bound component "${name}" prop "${propName}" is not an allowed auxiliary type` });
        }
      }
    }
  }

  return { ok: issues.length === 0, issues };
}
