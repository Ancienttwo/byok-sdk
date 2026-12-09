/**
 * Stub stdio MCP server serving the four ADR-068 S0b O1 (a) catalog-projected tools
 * (`create_surface`, `edit_surface`, `read_surface`, `list_surfaces`) without strict mode,
 * validating every call solely with `validate-catalog.ts` (`validateJsonAgainstSchema`).
 * Runs under plain Node 24 without Host code or network access.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServerToolError, serveMcpOverStdio } from '@byok-sdk/client/mcp-server';
import {
  projectListSurfaces,
  projectReadSurface,
  projectSurfaceToolset,
  stripNullObjectProperties,
  type ProjectedToolEntry,
  type StoredSurfaceBinding,
  type StoredSurfaceRecord,
} from './projection.ts';
import { validateJsonAgainstSchema, type JsonObject } from './validate-catalog.ts';

export const SURFACE_STUB_SERVER_NAME = 'byok-desktop-widgets-s0b';

export interface SurfaceStubState {
  nextId: number;
  readonly surfaces: Map<string, StoredSurfaceRecord>;
}

interface PersistedSurfaceStubState {
  readonly nextId: number;
  readonly surfaces: readonly StoredSurfaceRecord[];
}

const PROJECTED_TOOLS: readonly ProjectedToolEntry[] = projectSurfaceToolset();
const TOOLS_BY_NAME: ReadonlyMap<string, ProjectedToolEntry> = new Map(
  PROJECTED_TOOLS.map(tool => [tool.name, tool]),
);

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bindingNameFromComponent(comp: JsonObject): string | undefined {
  const snapshot = comp.snapshot;
  if (!isPlainObject(snapshot) || typeof snapshot['@path'] !== 'string') return undefined;
  const raw = snapshot['@path'];
  return raw.startsWith('/bindings/') ? raw.slice('/bindings/'.length) : undefined;
}

function stubBindingsFor(
  rawBindings: readonly unknown[],
  components: readonly JsonObject[],
): StoredSurfaceBinding[] {
  const compByBinding = new Map<string, { id: string; component: string }>();
  for (const comp of components) {
    const bName = bindingNameFromComponent(comp);
    if (bName !== undefined && !compByBinding.has(bName)) {
      compByBinding.set(bName, { id: String(comp.id ?? ''), component: String(comp.component ?? '') });
    }
  }
  return rawBindings.flatMap((entry): StoredSurfaceBinding[] => {
    if (!isPlainObject(entry) || typeof entry.name !== 'string') return [];
    const owner = compByBinding.get(entry.name);
    return [{
      name: entry.name,
      componentId: owner?.id ?? '',
      component: owner?.component ?? '',
      status: 'ready',
      attempts: 1,
      asOf: null,
      snapshotRoot: null,
    }];
  });
}

export function createSurfaceStubState(stateFile?: string): SurfaceStubState {
  const state: SurfaceStubState = { nextId: 1, surfaces: new Map() };
  if (stateFile !== undefined && existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<PersistedSurfaceStubState>;
      if (typeof parsed.nextId === 'number' && Number.isInteger(parsed.nextId) && parsed.nextId >= 1) {
        state.nextId = parsed.nextId;
      }
      if (Array.isArray(parsed.surfaces)) {
        for (const record of parsed.surfaces) {
          if (isPlainObject(record) && typeof record.surfaceId === 'string') {
            state.surfaces.set(record.surfaceId, record as unknown as StoredSurfaceRecord);
          }
        }
      }
    } catch {
      // Ignore corrupt or empty throwaway state files; start fresh.
    }
  }
  return state;
}

function persistState(state: SurfaceStubState, stateFile: string | undefined): void {
  if (stateFile === undefined) return;
  mkdirSync(path.dirname(stateFile), { recursive: true });
  const payload: PersistedSurfaceStubState = {
    nextId: state.nextId,
    surfaces: [...state.surfaces.values()],
  };
  writeFileSync(stateFile, JSON.stringify(payload));
}

function okResult(payload: Record<string, unknown>): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/**
 * Handles one surface tool call, judging validity solely with `validate-catalog.ts`
 * (`validateJsonAgainstSchema` against the tool's catalog-projected `inputSchema`).
 * Zero second validator and zero local refusal rules.
 */
export function handleSurfaceToolCall(
  name: string,
  args: Readonly<Record<string, unknown>> | undefined,
  state: SurfaceStubState,
  stateFile?: string,
): Record<string, unknown> {
  const tool = TOOLS_BY_NAME.get(name);
  if (tool === undefined) {
    throw new McpServerToolError(-32602, 'Unknown tool');
  }

  const input: JsonObject = isPlainObject(args) ? args : {};
  const validation = validateJsonAgainstSchema(input, tool.inputSchema);
  if (!validation.ok) {
    const failure = {
      error: 'SURFACE_INVALID',
      reason: validation.issues[0]?.keyword ?? 'schema',
      issues: validation.issues.map(({ pointer, message }) => ({ pointer, message })),
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(failure) }],
      isError: true,
    };
  }

  if (name === 'create_surface') {
    const presentation = input.presentation === 'card' ? 'card' : 'report';
    const rawComponents = Array.isArray(input.components) ? input.components : [];
    const rawBindings = Array.isArray(input.bindings) ? input.bindings : [];
    const components = rawComponents.map(comp => stripNullObjectProperties(comp) as JsonObject);
    const bindings = stubBindingsFor(rawBindings, components);
    const surfaceId = `s${state.nextId++}`;
    const rev = 1;
    state.surfaces.set(surfaceId, { surfaceId, rev, presentation, components, bindings });
    persistState(state, stateFile);
    return okResult({ surfaceId, rev });
  }

  if (name === 'edit_surface') {
    const surfaceId = String(input.surfaceId);
    const baseRev = typeof input.baseRev === 'number' ? input.baseRev : 1;
    const deleteComponentIds = new Set(
      Array.isArray(input.deleteComponentIds) ? input.deleteComponentIds.map(String) : [],
    );
    const deleteBindingNames = new Set(
      Array.isArray(input.deleteBindingNames) ? input.deleteBindingNames.map(String) : [],
    );
    const upsertComponents = (Array.isArray(input.upsertComponents) ? input.upsertComponents : []).map(
      comp => stripNullObjectProperties(comp) as JsonObject,
    );
    const rawAddBindings = Array.isArray(input.addBindings) ? input.addBindings : [];

    const existing = state.surfaces.get(surfaceId);
    const compMap = new Map<string, JsonObject>();
    for (const comp of existing?.components ?? []) {
      const id = String(comp.id ?? '');
      if (!deleteComponentIds.has(id)) compMap.set(id, comp);
    }
    for (const comp of upsertComponents) {
      compMap.set(String(comp.id ?? ''), comp);
    }
    const nextComponents = [...compMap.values()];

    const bindingMap = new Map<string, StoredSurfaceBinding>();
    for (const binding of existing?.bindings ?? []) {
      if (!deleteBindingNames.has(binding.name)) bindingMap.set(binding.name, binding);
    }
    for (const added of stubBindingsFor(rawAddBindings, nextComponents)) {
      bindingMap.set(added.name, added);
    }
    const rev = (existing?.rev ?? baseRev) + 1;
    state.surfaces.set(surfaceId, {
      surfaceId,
      rev,
      presentation: existing?.presentation ?? 'report',
      components: nextComponents,
      bindings: [...bindingMap.values()],
    });
    persistState(state, stateFile);
    return okResult({ surfaceId, rev });
  }

  if (name === 'read_surface') {
    const surfaceId = String(input.surfaceId);
    const stored = state.surfaces.get(surfaceId);
    const payload = stored !== undefined
      ? projectReadSurface(stored)
      : { surfaceId, rev: 0, presentation: 'report' as const, title: null, components: [], bindings: [] };
    return okResult(payload as unknown as Record<string, unknown>);
  }

  // list_surfaces
  const presentation = input.presentation === 'card' || input.presentation === 'report'
    ? input.presentation
    : null;
  const payload = projectListSurfaces([...state.surfaces.values()], { presentation });
  return okResult(payload as unknown as Record<string, unknown>);
}

function parseStateFileArg(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--state') return argv[i + 1];
    if (arg !== undefined && arg.startsWith('--state=')) return arg.slice('--state='.length);
  }
  return undefined;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const stateFile = parseStateFileArg(process.argv.slice(2));
  const state = createSurfaceStubState(stateFile);
  serveMcpOverStdio({
    serverInfo: { name: SURFACE_STUB_SERVER_NAME, version: '1' },
    tools: PROJECTED_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    callTool: async call => handleSurfaceToolCall(call.name, call.arguments, state, stateFile),
    onClose: ({ kind }) => process.exit(kind === 'eof' ? 0 : 1),
  });
}
