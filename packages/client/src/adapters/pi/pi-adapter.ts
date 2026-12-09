import { requireImageInput } from '../input-images.js';
import type { RuntimeInputImage, RuntimeInputOptions } from '../../types.js';
import { PI_MEMORY_LANE } from './memory-lane-contract.js';
import { parsePiHostReadyEvent, warnPiHostDiagnostic } from './host-ready.js';
import { assertRuntimeEnvironmentPolicy, buildRuntimeEnvironment, sdkLaneReport, type RuntimeEnvironment, type RuntimeEnvironmentLaneReport, type RuntimeEnvironmentPolicy } from '../../runtime/environment.js';
import { PI_DURABLE_RUNTIME_CAPABILITIES, PI_RUNTIME_CAPABILITIES } from './pi-capabilities.js';
import { parsePiAgentResources, parsePiResourcePaths, INHERITED_PI_AGENT_RESOURCES, type PiAgentResources } from './agent-resources.js';
import { mcpEventIdentities, type McpEventIdentities } from '../../mcp/event-identity.js';
import type { HarnessSelection } from '@byok-sdk/protocol';
import type { RuntimeListModelsOptions, RuntimeModelCatalog } from '../../runtime/runtime-reader-types.js';
import { offerSelection, type RuntimeTaskInput } from '../../types.js';
import type { ExecutionScratch } from '../../daemon/retention/scratch.js';
import { startDurablePi } from '../pi-durable/session.js';
import { startAborted, untilStartAborted } from './start-signal.js';
import { serializePiHostConfig } from './runtime-host-binding.js';
import { parsePiMcpEnvironment, projectPiMcpEnvironment } from './mcp-environment.js';
import { PI_PREPARED_ENV_ALLOW, piLaunchCommand, resolvePiRuntimeLaunch, type PiRuntimeLaunchResources } from './runtime-launch.js';
import { classifyDetectError, probeRuntimeVersion } from '../detect-outcome.js';
import { execFile } from 'node:child_process';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path, { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentEvent,
  ProviderProfileBinding,
} from '@byok-sdk/protocol';
import {
  PolicyUnsupportedError,
  freezeRuntimeAdapterDescriptor,
  isMcpHttpServerConfig,
  type McpServerConfig,
  type McpStdioServerConfig,
  type McpToolsetToolObservation,
  type RuntimeAdapter,
  type RuntimeDetectResult,
  type RuntimeVersionPolicy,
  type RuntimeAdapterPrepareInput,
  type RuntimeAdapterPrepareResult,
  type RuntimeOperationManifest,
  type RuntimeOperationStartInput,
  type RuntimePreparedLaunchV1,
  type Session,
  type SessionEvidence,
} from '../../types.js';
import { AGENT_MEMORY_MCP_SERVER_NAME, AGENT_RESULT_MCP_SERVER_NAME, isReservedMcpServerName } from '../../sdk-reserved-mcp.js';
import { McpAuthorityError } from '../../mcp/authority-error.js';
import { projectMcpTools, qualifiedMcpToolName } from '../../mcp/projection.js';
import {
  INPUT_PREPARATION_ARTIFACT_FORMAT,
  INPUT_PREPARATION_VERSION,
} from '../../input-preparation.js';
import { RuntimeExecutionFailure, RuntimeStartupDisposalFailure, isRuntimeStartupDisposalFailure, isRuntimeExecutionFailure } from '../../runtime-failure.js';
import { clientPackageRoot, readClientPiRuntimePin } from './client-manifest.js';
import { PI_VERSION_POLICY } from './pi-version.js';
import { resolveRuntimeVersionPolicy, runtimeVersionDetectionFields, runtimeVersionFloorRefusal } from '../../runtime-version-policy.js';
import { locateBundledPiAssets } from './todo-locale-assets.js';
import { BYOK_SDK_HELPER_SUBCOMMAND, resolveSdkReservedHelperBin, type SdkHelperHostConfig } from '../../sdk-reserved-helper-host.js';
import { resolvePiBin, type ResolvedBin } from './resolve-bin.js';
import { runtimeExecutableFields } from '../runtime-executable.js';
import { isPiModelUnavailable, mapPiContextUsage, mapPiMessageToAgentEvent, piAssistantError, PI_MODEL_UNAVAILABLE_REASON, ROUTINE_PI_EVENT_TYPES } from './events.js';
import { PI_SUBAGENTS_TOOL_CONFLICT_PREFIX } from './subagent-tool-ownership.js';
import { boundFailureReason } from '@byok-sdk/protocol/constants';
import { isProviderProfileModelId, PI_PROVIDER_MODEL_UNAVAILABLE_EXIT } from '@byok-sdk/core/provider-model';
import { PiRpcClient, type PiRpcMessage, type SpawnFn } from './rpc-client.js';
import { abortPiRpcAndSettle } from './interrupt-settlement.js';
import { buildPreparedPromptCommand, PREPARED_PROMPT_COMMAND_ID } from './prepared-prompt-frame.js';
import { withoutProviderCredentials } from '../provider-credential-environment.js';
import { probePiAuthPresent } from './auth-presence.js';
import { startToolAuthorizationIpc } from '../../tool-authorization-ipc.js';
import type { ToolAuthorizationGate } from '../../tool-authorization.js';
import { serializeFileScopeGrant } from '../../file-scope-serialization.js';
import { acquirePiSessionRetention, type PiSessionRetentionLease } from '../../util/pi-session-retention.js';

async function disposePiStartup(rpc: PiRpcClient | undefined, scratch: ExecutionScratch, cause?: unknown): Promise<void> {
  const retry = async (): Promise<void> => {
    if (isRuntimeStartupDisposalFailure(cause)) await cause.retryDisposal();
    await rpc?.dispose();
    await scratch.release();
  };
  try { await retry(); }
  catch (error) { throw new RuntimeStartupDisposalFailure(retry, { cause: new AggregateError([cause, error], 'Pi startup disposal did not complete') }); }
}

const execFileAsync = promisify(execFile);
const DETECT_TIMEOUT_MS = 5_000;

/** Package scripts require an interpreter; explicit executable overrides do not. */
function piInvocation(bin: ResolvedBin): { command: string; entry?: string } {
  return bin.source === 'package'
    ? { command: process.execPath, entry: bin.command }
    : { command: bin.command };
}

/** A start request pi's own exit ended is `runtime_exited`. Read before disposal, whose termination also closes the client. */
function startupExit(rpc: PiRpcClient) {
  return rpc.processExited ? { class: 'runtime_exited' as const } : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Pi launch options; execution scratch and replica authority come from start input. */
export interface PiAdapterOptions {
  /** Agent tasks only: exclude user resources/settings while retaining Pi model/auth stores and the global default model selection. Default inherit. Not a tool permission. */
  agentUserContext?: 'inherit' | 'excluded';
  /** Agent RPC tasks only: trusted executable local extensions, including with excluded context. Default []. */
  agentExtensionPaths?: readonly string[];
  /** Absolute product native asset directory; scoped to this adapter. */
  nativeAssetRoot?: string;
  /** The environment Pi and its MCP servers get (#1095). Default: the login-shell snapshot. */
  runtimeEnvironment?: RuntimeEnvironmentPolicy;
  /**
   * Absolute Pi asset root of a product that bundles Pi (`DaemonConfig.runtimes.pi.packageDir`).
   * Pi and the pi-host helper process get it as `PI_PACKAGE_DIR`; a
   * `PI_PACKAGE_DIR` from the login shell or the Host never reaches them.
   */
  packageDir?: string;
  /** Opt-in ordinary, lease-bound durable worker. */
  durableLane?: boolean;
  /** Override bin resolution — tests substitute the fake-pi fixture script. */
  resolveBin?: () => ResolvedBin;
  /** Override process spawning — tests substitute a fake spawn. */
  spawnFn?: SpawnFn;
  /**
   * Separate-process BYOK credential boundary. The launcher receives only
   * non-secret selection/config paths, resolves the OS credential itself,
   * and transparently proxies the pinned Pi RPC process.
   */
  byokLauncher?: PiByokLauncherConfig;
  /**
   * Re-enter the product's single-file/SEA executable for every Pi launch,
   * as `<executable> [<entry>] __byok_sdk_helper <pi-rpc|pi-prepared|pi-durable>`.
   * The product bundles Pi, so no installed Pi package is resolved.
   */
  sdkHelperHost?: SdkHelperHostConfig;
  /** Admission-time exact local profile and selected model check. Tests may replace the launcher boundary. */
  validateProviderProfileBinding?: (
    binding: ProviderProfileBinding,
    launcher: PiByokLauncherConfig,
    modelId?: string,
  ) => Promise<void>;
  /** A complete Host version policy that replaces the descriptor default wholesale (#1103). */
  versionPolicy?: RuntimeVersionPolicy;
}

/** The variable Pi reads its asset root from; the SDK writes it from `PiAdapterOptions.packageDir` only. */
export const PI_PACKAGE_DIR_ENV = 'PI_PACKAGE_DIR';

function isPiPackageDirName(name: string): boolean {
  return (process.platform === 'win32' ? name.toUpperCase() : name) === PI_PACKAGE_DIR_ENV;
}

/** `env` with every `PI_PACKAGE_DIR` replaced by `packageDir`, or removed. */
function withPiPackageDirEnv<T extends string | undefined>(env: Readonly<Record<string, T>>, packageDir: string | undefined): Record<string, T | string> {
  const result: Record<string, T | string> = Object.fromEntries(Object.entries(env).filter(([name]) => !isPiPackageDirName(name)));
  if (packageDir !== undefined) result[PI_PACKAGE_DIR_ENV] = packageDir;
  return result;
}

/** {@link withPiPackageDirEnv} over a built environment and its report. */
function withPiPackageDir(environment: RuntimeEnvironment, packageDir: string | undefined): RuntimeEnvironment {
  const env = withPiPackageDirEnv(environment.env, packageDir);
  const names = environment.report.names.filter(({ name }) => !isPiPackageDirName(name));
  const removed = [...environment.report.removed];
  if (packageDir !== undefined) names.push({ name: PI_PACKAGE_DIR_ENV, source: 'sdk' });
  for (const { name } of environment.report.names) {
    if (isPiPackageDirName(name) && !Object.hasOwn(env, name)) removed.push({ name, rule: 'conflict' });
  }
  const byName = (a: { name: string }, b: { name: string }): number => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  return { env, report: { names: names.sort(byName), removed: removed.sort(byName) } };
}

export interface PiByokLauncherConfig {
  command: string;
  /** Optional fixed launcher arguments, before BYOK's required arguments. */
  args?: string[];
  profileDbPath: string;
  sessionDir: string;
  macosKeychainPath?: string;
  secretServicePrefix?: string;
}

export function validatePiByokLauncherConfig(
  launcher: PiByokLauncherConfig | undefined,
): void {
  if (launcher === undefined) return;

  for (const [field, value] of [
    ['command', launcher.command],
    ['profileDbPath', launcher.profileDbPath],
    ['sessionDir', launcher.sessionDir],
  ] as const) {
    if (value.trim().length === 0 || /[\u0000\r\n]/u.test(value)) {
      throw new Error(`DaemonConfig.piByokLauncher.${field} must be a non-empty single-line string`);
    }
  }
  if (!isAbsolute(launcher.profileDbPath) || !isAbsolute(launcher.sessionDir)) {
    throw new Error(
      'DaemonConfig.piByokLauncher profileDbPath and sessionDir must be absolute paths',
    );
  }
  if (launcher.macosKeychainPath !== undefined && (
    launcher.macosKeychainPath.trim().length === 0 ||
    /[\u0000\r\n]/u.test(launcher.macosKeychainPath)
  )) {
    throw new Error(
      'DaemonConfig.piByokLauncher.macosKeychainPath must be a non-empty single-line string',
    );
  }
  if (launcher.macosKeychainPath !== undefined && !isAbsolute(launcher.macosKeychainPath)) {
    throw new Error(
      'DaemonConfig.piByokLauncher.macosKeychainPath must be an absolute path',
    );
  }
  if (launcher.secretServicePrefix !== undefined && (
    launcher.secretServicePrefix.trim().length === 0 ||
    /[\u0000\r\n]/u.test(launcher.secretServicePrefix)
  )) {
    throw new Error(
      'DaemonConfig.piByokLauncher.secretServicePrefix must be a non-empty single-line string',
    );
  }
  const reserved = new Set([
    '--',
    '--pi-bin',
    '--pi-entry',
    '--pi-cwd',
    '--pi-fixed-args',
    '--pi-projection-dir',
    '--pi-config-digest',
    '--runtime-entry',
    '--profile-db',
    '--session-dir',
    '--macos-keychain-path',
    '--secret-service-prefix',
    '--provider',
    '--model',
    '--profile-revision',
    '--profile-hash',
    '--required-capabilities',
    '--validate-only',
  ]);
  const conflicting = launcher.args?.find((arg) => reserved.has(arg));
  if (conflicting !== undefined) {
    throw new Error(
      `DaemonConfig.piByokLauncher.args must not override reserved launcher argument ${conflicting}`,
    );
  }
  const invalidArg = launcher.args?.find((arg) => arg.length === 0 || /[\u0000\r\n]/u.test(arg));
  if (invalidArg !== undefined) {
    throw new Error('DaemonConfig.piByokLauncher.args must contain only non-empty single-line strings');
  }
}

export class PiAdapter implements RuntimeAdapter {
  readonly descriptor = freezeRuntimeAdapterDescriptor({
    id: 'pi',
    selectionModes: [],
    supportsEffort: true,
    // Pi registers ONE tool per observed MCP tool, carrying that tool's real
    // schema (`./mcp-extension.ts`), so it consumes the daemon's observation
    // exactly like claude and codex do. It previously declared nothing here
    // because the retired `pi-mcp-adapter` exposed a single `mcp` proxy and
    // discovered the tools behind it itself — which kept the schemas out of
    // the model's first request and left the extension, not the daemon, as the
    // authority on what a toolset contains. Claude and Codex list the tools
    // themselves, so pi is the one bundled adapter that needs this.
    requiresMcpToolsetToolObservation: true,
    mcpLoopbackGateway: true,
    coordinator: 'tools-off',
    readerResourceFolders: true,
    // Octop T0 (`docs/researches/2026-10-20-octop-t0-pi-trajectory.md`): Pi 1.3.0
    // pairs `tool_execution_start`/`_end` by `toolCallId` over RPC, and
    // `PiSession` turns only a non-aborted `agent_settled` into `turn_end`.
    trajectoryEvidence: 'event-stream',
    platforms: ['darwin', 'linux', 'win32'],
    memoryLane: PI_MEMORY_LANE,
    // An exact `byok-profile` selection runs through the BYOK launcher.
    providerProfileBinding: true,
    capabilities: PI_RUNTIME_CAPABILITIES,
  });

  private readonly agentResources: PiAgentResources;
  private readonly environmentPolicy: RuntimeEnvironmentPolicy;
  private readonly effectiveVersionPolicy: RuntimeVersionPolicy | undefined;

  constructor(private readonly options: PiAdapterOptions = {}) {
    this.environmentPolicy = assertRuntimeEnvironmentPolicy(options.runtimeEnvironment, 'PiAdapterOptions.runtimeEnvironment');
    this.effectiveVersionPolicy = resolveRuntimeVersionPolicy(PI_VERSION_POLICY, options.versionPolicy);
    this.agentResources = parsePiAgentResources({
      agentUserContext: options.agentUserContext === undefined ? 'inherit' : options.agentUserContext,
      extensionPaths: options.agentExtensionPaths === undefined ? [] : options.agentExtensionPaths,
    });
    if (options.packageDir !== undefined && !isAbsolute(options.packageDir)) throw new TypeError('PiAdapterOptions.packageDir must be an absolute path');
    if (options.durableLane !== undefined && typeof options.durableLane !== 'boolean') throw new Error('PiAdapterOptions.durableLane must be boolean; pass replicaRoot through durableContext');
    const profileModes = options.byokLauncher === undefined ? [] : ['byok-profile' as const];
    this.descriptor = freezeRuntimeAdapterDescriptor({
      ...this.descriptor,
      selectionModes: options.durableLane === true ? profileModes : ['device-default', 'adapter-model', ...profileModes],
      ...(options.byokLauncher === undefined ? {} : { defaultModelModes: profileModes }),
      capabilities: {
        ...PI_RUNTIME_CAPABILITIES,
        isolation: {
          ...PI_RUNTIME_CAPABILITIES.isolation!,
          ...(this.agentResources.agentUserContext === 'excluded' ? {} : {
            userInstructions: false, userSkills: false, userHookContext: false,
          }),
        },
      },
      ...(this.effectiveVersionPolicy === undefined ? {} : { versionPolicy: this.effectiveVersionPolicy }),
    });
    // T0 verified the RPC lanes only. The durable worker's own frames and
    // respawn path are unverified, so it declares no trajectory evidence.
    // Windows waits for validated parent-death Job Object recovery.
    // The durable worker re-resolves the scope on every spawn and swaps its
    // native file tools for the SDK scoped ones.
    if (options.durableLane === true) this.descriptor = freezeRuntimeAdapterDescriptor({ ...this.descriptor, supportsEffort: false, coordinator: undefined, readerResourceFolders: false, memoryLane: undefined, trajectoryEvidence: undefined, platforms: ['darwin', 'linux'], capabilities: PI_DURABLE_RUNTIME_CAPABILITIES });
    validatePiByokLauncherConfig(options.byokLauncher);
    if (options.sdkHelperHost !== undefined) resolveSdkReservedHelperBin('pi-rpc', options.sdkHelperHost);
  }

  async runtimeEnvironment(): Promise<RuntimeEnvironment> {
    const { env, report } = withPiPackageDir(await buildRuntimeEnvironment(this.environmentPolicy), this.options.packageDir);
    const lanes: RuntimeEnvironmentLaneReport[] = [];
    if (this.options.durableLane !== true) lanes.push(sdkLaneReport('pi-prepared', env, PI_PREPARED_ENV_ALLOW));
    if (this.options.byokLauncher !== undefined) lanes.push({ lane: 'pi-keys-profile', narrowedBy: 'keys-launcher' });
    return { env, report: lanes.length === 0 ? report : { ...report, lanes } };
  }

  /** Reads models available through the native Pi auth store and environment. */
  async listModels(options: RuntimeListModelsOptions = {}): Promise<RuntimeModelCatalog> {
    if (this.options.durableLane === true) return { kind: 'unsupported', reason: 'Durable Pi uses a bound provider profile' };
    const { signal } = options;
    signal?.throwIfAborted();
    const { env } = await this.runtimeEnvironment();
    const helper = this.options.sdkHelperHost === undefined
      ? { command: process.execPath, args: [path.join(clientPackageRoot(), 'dist', 'bin', 'byok-pi-rpc.js')] }
      : resolveSdkReservedHelperBin('pi-rpc', this.options.sdkHelperHost);
    try {
      const { stdout } = await execFileAsync(helper.command, [...helper.args, '--list-models-json'], {
        env: { ...withoutProviderCredentials(env), PI_OFFLINE: '1' }, signal, timeout: 15_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      });
      const items: unknown = JSON.parse(stdout);
      if (!Array.isArray(items)) throw new Error('Invalid Pi model catalog');
      const models = items.map((item: unknown) => {
        if (!isPiCatalogRow(item)) throw new Error('Invalid Pi model catalog entry');
        return { id: `${item.provider}/${item.id}`, displayName: item.name, provider: { id: item.provider } };
      });
      return models.length === 0 ? { kind: 'unauthenticated' } : { kind: 'ok', models };
    } catch {
      signal?.throwIfAborted();
      return { kind: 'unsupported', reason: 'Pi model catalog unavailable' };
    }
  }

  /** Pi's directory selectors and provider credentials stay with Pi; its MCP servers never inherit them. */
  projectMcpEnvironment(env: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    return projectPiMcpEnvironment(env);
  }

  /** A caller abort rethrows its reason, on the packaged and the CLI branch alike. */
  async detect(signal?: AbortSignal): Promise<RuntimeDetectResult> {
    signal?.throwIfAborted();
    try {
      const env = withoutProviderCredentials((await this.runtimeEnvironment()).env);
      signal?.throwIfAborted();
      const host = this.options.sdkHelperHost;
      if (host !== undefined) {
        // The product bundles Pi at the SDK pin; there is no package to probe.
        // Its asset root must hold the SDK asset manifest. The detect contract
        // carries no reason on `not-found`; a launch states the reason.
        const version = readClientPiRuntimePin();
        if (version === undefined) return { kind: 'not-found' };
        try {
          locateBundledPiAssets({ piPackageDir: this.options.packageDir, executable: host.executable ?? process.execPath, ...(host.entry === undefined ? {} : { entry: host.entry }) });
        } catch {
          return { kind: 'not-found' };
        }
        const floorRefusal = runtimeVersionFloorRefusal(this.effectiveVersionPolicy, version);
        if (floorRefusal !== undefined) return floorRefusal;
        const authPresent = await probePiAuthPresent(env, signal);
        return {
          kind: 'available', version, authPresent,
          ...runtimeVersionDetectionFields(this.effectiveVersionPolicy, version),
        };
      }
      const bin = this.resolveBin();
      const invocation = piInvocation(bin);
      const probe = await probeRuntimeVersion(invocation.command, DETECT_TIMEOUT_MS, env,
        invocation.entry === undefined ? [] : [invocation.entry], signal);
      if (probe.kind !== 'available') return probe;
      const version = probe.stdout.trim() || probe.stderr.trim();
      const floorRefusal = runtimeVersionFloorRefusal(this.effectiveVersionPolicy, version);
      if (floorRefusal !== undefined) return floorRefusal;
      const authPresent = await probePiAuthPresent(env, signal);
      return {
        kind: 'available', version, authPresent,
        // Only a Host resolveBin on the plain pi-rpc lane launches this file;
        // every other lane runs an SDK entry, so it reports no executable.
        ...(this.options.resolveBin !== undefined && this.options.durableLane !== true
          ? runtimeExecutableFields({ source: 'config' }, bin.command)
          : {}),
        ...runtimeVersionDetectionFields(this.effectiveVersionPolicy, version),
      };
    } catch (error) {
      signal?.throwIfAborted();
      return classifyDetectError(error);
    }
  }

  async prepare(input: RuntimeAdapterPrepareInput): Promise<RuntimeAdapterPrepareResult> {
    const selection = offerSelection(input.offer.target);
    const profileModelId = selection?.mode === 'byok-profile' ? selection.modelId : undefined;
    if (profileModelId !== undefined && !isProviderProfileModelId(profileModelId)) {
      return { kind: 'reject', code: 'invalid_request', reason: 'invalid provider profile model ID', retryable: false };
    }
    if (this.options.durableLane === true && process.platform === 'win32') return { kind: 'reject', reason: 'durable Pi is unavailable on Windows until parent-death Job Object recovery is validated', retryable: false };
    if (this.options.durableLane === true && selection?.mode !== 'byok-profile') {
      return { kind: 'reject', reason: 'durable Pi requires an ordinary BYOK selection', retryable: false };
    }
    // Fail closed BEFORE anything is spawned. pi registers one tool per
    // observed MCP tool, so a projected server with no daemon observation, or
    // an observation it cannot turn into unique runtime tool names, is refused
    // here rather than discovered inside the Pi child at session start, where
    // only the child's stderr would carry the reason.
    const admittedTools = piMcpToolNames(input.mcpServers, input.mcpToolsetTools);
    if (!admittedTools.ok) {
      return {
        kind: 'reject',
        reason: `pi adapter cannot register projected MCP toolset tools: ${admittedTools.reason}`,
        retryable: false,
      };
    }

    // Inline factories are owned by the SDK entry; no runtime extension path resolution here.
    // Session/workspace continuity:
    // `task.sessionRef` is only ever non-empty here when `task-runner.ts`
    // has (a) matched this exact sessionRef in the Agent home's
    // `AgentSessionHandoffStore` and (b) spawned this adapter with
    // `ctx.workspaceDir` set to that SAME recorded cwd — see task-runner.ts's
    // `handleOffer`. That matters because pi's real `--session <id>` resume
    // is scoped to the cwd/project a session was created under: resuming
    // from a *different* cwd prompts an interactive "Session found in
    // different project: ... Fork this session into current directory?
    // [y/N]" pi cannot answer headlessly, and resuming an id pi never
    // minted fails outright (`No session found matching '<id>'`, exit 1 —
    // empirically confirmed against real pi, both live-probed during this
    // task). An absent `sessionRef` always means "start fresh" — pi mints
    // its own session id, which this adapter reads back via `get_state`
    // below and reports as `Session.sessionRef` so a *future* follow-up can
    // resume it. `workspaceHint` remains unimplemented (no
    // caller populates `DispatchInput` with it yet, and its intended
    // semantics — e.g. does it override or merely suggest a workspace
    // relative to the sessionRef mapping? — are still undesigned; see
    // docs/protocol.md §2's note on this field for the explicit
    // reserved/ignored status); a real implementation is a genuine
    // follow-on design task, not a mechanical fix, and is intentionally
    // left alone here. pi 0.84.2 also offers `--session-id`, but that flag
    // creates a missing session. BYOK deliberately uses `--session` so a
    // lost/unknown authoritative sessionRef fails closed instead of silently
    // starting a new history under the requested id.
    const { effort } = input.offer;
    if (input.offer.target.lane === 'harness' && (input.offer.target.harnessId !== 'pi'
      || (selection?.mode !== 'byok-profile' && selection?.mode !== 'device-default' && selection?.mode !== 'adapter-model'))) {
      return { kind: 'reject', reason: 'Pi does not support the requested selection', retryable: false };
    }
    const modelId = selection?.mode === 'adapter-model' ? selection.modelId : undefined;
    let nativeModel: { provider: string; id: string } | undefined;
    if (selection?.mode === 'adapter-model') {
      if (modelId === undefined || modelId.trim() === '') {
        return { kind: 'reject', code: 'invalid_request', reason: 'Pi requires a model ID in provider/id form', retryable: false };
      }
      const slash = modelId.indexOf('/');
      if (slash < 1 || slash === modelId.length - 1) {
        return { kind: 'reject', code: 'model_unavailable', reason: 'The requested Pi model is absent from its catalog', retryable: false };
      }
      const catalog = await this.listModels({ signal: input.signal });
      const match = catalog.kind === 'ok' ? catalog.models.find(model => model.id === modelId) : undefined;
      if (match?.provider?.id !== modelId.slice(0, slash)) {
        return { kind: 'reject', code: 'model_unavailable', reason: 'The requested Pi model is absent from its catalog', retryable: false };
      }
      nativeModel = { provider: match.provider.id, id: modelId.slice(slash + 1) };
    }
    const admittedMode = selection?.mode;
    const providerProfile = selection?.mode !== 'byok-profile' ? undefined : Object.freeze({
      ...selection.providerProfile,
      requiredCapabilities: Object.freeze([...selection.providerProfile.requiredCapabilities]),
    });
    let launcherArgs: string[] | undefined;
    if (providerProfile !== undefined) {
      const launcher = this.options.byokLauncher;
      if (launcher === undefined) {
        return { kind: 'reject', reason: 'pi BYOK selection requires a configured credential-custody launcher', retryable: false };
      }
      try {
        const binding = { ...providerProfile, requiredCapabilities: [...providerProfile.requiredCapabilities] };
        if (this.options.validateProviderProfileBinding !== undefined) {
          await this.options.validateProviderProfileBinding(binding, launcher, ...(profileModelId === undefined ? [] : [profileModelId]));
        } else {
          await validateProviderProfileBindingWithLauncher(binding, launcher, profileModelId);
        }
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === PI_PROVIDER_MODEL_UNAVAILABLE_EXIT) {
          return { kind: 'reject', code: 'model_unavailable', reason: PI_MODEL_UNAVAILABLE_REASON, retryable: false };
        }
        return { kind: 'reject', reason: `provider profile admission failed: ${errorMessage(error)}`, retryable: false };
      }
      launcherArgs = [
        '--profile-db',
        launcher.profileDbPath,
        '--session-dir',
        launcher.sessionDir,
        ...(launcher.macosKeychainPath !== undefined
          ? ['--macos-keychain-path', launcher.macosKeychainPath]
          : []),
        ...(launcher.secretServicePrefix
          ? ['--secret-service-prefix', launcher.secretServicePrefix]
          : []),
        '--provider', providerProfile.profileRef,
        ...(profileModelId === undefined ? [] : ['--model', profileModelId]),
        '--profile-revision', providerProfile.profileRevision,
        '--profile-hash', providerProfile.profileHash,
        '--required-capabilities', JSON.stringify(providerProfile.requiredCapabilities),
        '--validate-only', 'false',
      ];
    }

    let boundRuntime: PiRuntimeLaunchResources | undefined;
    let sessionLease: PiSessionRetentionLease | undefined;
    const sessionDir = providerProfile === undefined || this.options.durableLane === true ? undefined : this.options.byokLauncher!.sessionDir;
    const acquireSessionLease = async (sessionRef: string) => {
      if (sessionDir === undefined) return undefined;
      if (sessionLease !== undefined) throw authorityFailure('Pi operation already owns a session retention lease');
      sessionLease = await acquirePiSessionRetention(sessionDir, sessionRef);
      return sessionLease;
    };
    return {
      kind: 'prepared',
      operation: {
        acquireSessionLease,
        resolveRuntimeLaunch: async (resources) => {
          if (boundRuntime !== undefined) throw authorityFailure('runtime launch resources were already resolved');
          if (this.options.durableLane === true && resources.kind === 'prepared') throw authorityFailure('durable Pi does not admit the prepared lane');
          const kind = this.options.durableLane === true ? 'pi-durable' : resources.kind === 'prepared' ? 'pi-prepared' : 'pi-rpc';
          boundRuntime = await resolvePiRuntimeLaunch({
            ...resources, sessionCwd: resources.cwd, kind,
            // The launch env may not come from runtimeEnvironment(); packageDir stays the one asset root.
            env: withPiPackageDirEnv(resources.env, this.options.packageDir),
            resolveInvocation: () => {
              const host = this.options.sdkHelperHost;
              if (host !== undefined) {
                const helper = resolveSdkReservedHelperBin(kind, host);
                try {
                  locateBundledPiAssets({ piPackageDir: this.options.packageDir, executable: helper.command, ...(host.entry === undefined ? {} : { entry: host.entry }) });
                } catch (error) {
                  throw authorityFailure(error instanceof Error ? error.message : String(error), error);
                }
                return { command: helper.command, ...(host.entry === undefined ? {} : { entry: host.entry }),
                  fixedArgs: [BYOK_SDK_HELPER_SUBCOMMAND, kind] };
              }
              // Resolve the installed Pi package before choosing the SDK entry.
              const bin = this.resolveBin();
              if (kind === 'pi-durable') return { command: process.execPath, entry: path.join(clientPackageRoot(), 'dist', 'bin', 'byok-pi-durable.js') };
              if (kind === 'pi-prepared') return { command: process.execPath, entry: preparedPiLaunchBin() };
              return this.options.resolveBin === undefined
                ? { command: process.execPath, entry: path.join(clientPackageRoot(), 'dist', 'bin', 'byok-pi-rpc.js') }
                : piInvocation(bin);
            },
            // BOTH entries, once a BYOK profile is pinned. The session dir is
            // what turns the launch into `credentialSource: 'keys-profile'` and
            // a fresh 0700 per-launch projection directory. The device secret
            // reaches the Pi child only through the keys launcher.
            ...(providerProfile !== undefined
              ? { keysSessionDir: this.options.byokLauncher!.sessionDir } : {}),
          });
          return boundRuntime;
        },
        start: async (startInput: RuntimeOperationStartInput): Promise<Session> => {
          const runtimeLaunch = boundRuntime;
          if (runtimeLaunch === undefined || startInput.runtimeLaunch !== runtimeLaunch) throw authorityFailure('Pi start requires its resolved runtime launch');
          if (runtimeLaunch.scratch !== startInput.scratch) throw authorityFailure('Pi start scratch differs from runtime launch');
          if (runtimeLaunch.kind !== (this.options.durableLane === true ? 'pi-durable' : startInput.kind === 'prepared' ? 'pi-prepared' : 'pi-rpc')) throw authorityFailure('Pi start lane differs from runtime launch');
          if (runtimeLaunch.sessionCwd !== startInput.manifest.cwd) throw authorityFailure('Pi runtime session cwd differs from manifest');
          const resources = startInput.manifest.agentRef === undefined ? INHERITED_PI_AGENT_RESOURCES : this.agentResources;
          if ((resources.agentUserContext === 'excluded' || resources.extensionPaths.length > 0 || startInput.skills?.length) && runtimeLaunch.kind !== 'pi-rpc') {
            throw authorityFailure('Pi Agent resources are supported only by the ordinary RPC lane');
          }
          parsePiMcpEnvironment(startInput.mcpEnv);
          const mcpEnv = startInput.mcpEnv!; // Preserve the daemon admission object through serialization.
          const manifestSelection = startInput.manifest.selection;
          const sameSelection = manifestSelection?.mode === admittedMode && (admittedMode === 'byok-profile'
            ? samePiProfile(manifestSelection, providerProfile, profileModelId)
            : admittedMode !== 'adapter-model' || (manifestSelection?.mode === 'adapter-model' && manifestSelection.modelId === modelId));
          if (!sameSelection || startInput.manifest.effort !== effort) {
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: 'prepared pi operation received a manifest with different runtime selection',
            });
          }
          const manifestCwd = startInput.manifest.cwd;
          if (manifestCwd === undefined) {
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: 'prepared pi operation received a manifest without a sealed cwd',
            });
          }
          // The tool set this operation was ADMITTED with was resolved from the
          // prepare() input; the resources handed to start() are a separate
          // object. pi writes the servers plus the daemon's observation into
          // the task-scoped MCP config the extension registers from, so without
          // this comparison a caller could swap in a different tool observation
          // between admission and start and the child would register the
          // swapped set. It runs BEFORE the task config is written.
          const startTools = piMcpToolNames(startInput.mcpServers, startInput.mcpToolsetTools);
          if (!startTools.ok || startTools.names !== admittedTools.names) {
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: 'prepared pi operation received different MCP toolset tool authority than it was admitted with',
            });
          }
          // The prepared lane diverges here, AFTER every authority check both
          // lanes share: the same sealed selection, the same sealed cwd and the
          // same registered MCP tool set. What it does not share is the CLI —
          // `pi --mode rpc` can never consume a prepared request, so this branch
          // launches the SDK-owned in-process host instead
          // (`../../bin/byok-pi-prepared.ts`).
          if (effort !== undefined && (runtimeLaunch.kind !== 'pi-rpc' || !(
            (await import('@earendil-works/pi-ai/providers/model-schema')).MODEL_THINKING_LEVELS as readonly string[]
          ).includes(effort))) {
            throw new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable',
              reason: 'pi cannot apply the requested effort on this execution lane', failure: { class: 'invalid_request' } });
          }
          if (this.options.durableLane === true) {
            if (startInput.kind !== 'instruction' || launcherArgs === undefined || this.options.byokLauncher === undefined) throw authorityFailure('durable Pi requires ordinary custody launch');
            requireImageInput(startInput.images, false);
            if (startInput.durableContext === undefined) throw authorityFailure('durable Pi requires replica and journal context');
            return await startDurablePi({ input: startInput, runtimeLaunch, replicaRoot: startInput.durableContext.replicaRoot,
              launcher: this.options.byokLauncher, launcherArgs, nativeAssetRoot: this.options.nativeAssetRoot, spawnFn: this.options.spawnFn });
          }
          if (startInput.kind === 'prepared') {
            const preparedModel = startInput.preparation.expected.model;
            if ((nativeModel !== undefined && (preparedModel.provider !== nativeModel.provider || preparedModel.id !== nativeModel.id))
              || (profileModelId !== undefined && preparedModel.id !== profileModelId)) {
              throw new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable', failure: { class: 'invalid_request' },
                reason: `the prepared Pi model differs from the admitted ${admittedMode} selection` });
            }
            return await startPreparedPiOperation({
              runtimeLaunch,
              scratch: startInput.scratch,
              mcpEnv,
              preparation: startInput.preparation,
              manifest: startInput.manifest,
              manifestCwd,
              manifestSelection,
              env: startInput.env,
              // Present exactly when a BYOK profile is pinned, which is also
              // exactly when the runtime launch carries `keys-profile`. The
              // two are checked against each other below rather than trusted
              // to agree.
              ...(launcherArgs === undefined ? {} : {
                launcher: Object.freeze({
                  command: this.options.byokLauncher!.command,
                  args: Object.freeze([...(this.options.byokLauncher!.args ?? [])]),
                  profileArgs: Object.freeze([...launcherArgs]),
                }),
              }),
              ...(startInput.mcpServers === undefined ? {} : { mcpServers: startInput.mcpServers }),
              ...(startInput.mcpToolsetTools === undefined ? {} : { mcpToolsetTools: startInput.mcpToolsetTools }),
              ...(startInput.toolAuthorization === undefined ? {} : { toolAuthorization: startInput.toolAuthorization }),
              nativeAssetRoot: this.options.nativeAssetRoot,
              ...(this.options.spawnFn === undefined ? {} : { spawnFn: this.options.spawnFn }),
              ...(startInput.signal === undefined ? {} : { signal: startInput.signal }),
            });
          }
          if (typeof startInput.instruction !== 'string') {
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: 'prepared pi operation requires a resolved string instruction',
            });
          }
          const memoryLane = startInput.memoryLane !== undefined;
          if (memoryLane && (startInput.memoryLane!.mode !== 'memory' || startInput.manifest.sessionRef !== undefined
            || startInput.memoryLane!.home.path !== startInput.manifest.lease?.canonicalHome
            || Object.keys(startInput.mcpServers ?? {}).length > 0 || startInput.toolAuthorization !== undefined
            || (startInput.skills?.length ?? 0) > 0)) {
            throw authorityFailure('invalid Pi memory-only launch');
          }
          const skillPaths = parsePiResourcePaths((startInput.skills ?? []).map(skill => skill.dir), 'skillPaths');
          if (skillPaths.length > 0) {
            const canonicalSdkDir = await fs.realpath(startInput.scratch.sdkDir).catch((cause: unknown) => {
              throw authorityFailure('Pi execution scratch path is unavailable', cause);
            });
            for (const skillPath of skillPaths) {
              const relative = path.relative(canonicalSdkDir, skillPath);
              if (path.normalize(skillPath) !== skillPath || relative === '' || relative === '..'
                || relative.startsWith(`..${path.sep}`) || isAbsolute(relative)) {
                throw authorityFailure('Pi skill path must be inside execution scratch');
              }
              const canonical = await fs.realpath(skillPath).catch((cause: unknown) => {
                throw authorityFailure('Pi skill path is missing or unreadable', cause);
              });
              if (canonical !== skillPath) throw authorityFailure('Pi skill path must be canonical inside execution scratch');
              await fs.access(canonical, fsConstants.R_OK).catch((cause: unknown) => {
                throw authorityFailure('Pi skill path is missing or unreadable', cause);
              });
            }
          }
          const resumeSessionId = startInput.manifest.sessionRef;
          if (startInput.sessionLease !== undefined && (startInput.sessionLease !== sessionLease || sessionLease?.sessionRef !== resumeSessionId)) {
            throw authorityFailure("Pi start requires this operation's exact session retention lease");
          }
          if (sessionLease !== undefined) {
            if (startInput.sessionLease !== sessionLease) throw authorityFailure('Pi resume lease was not passed to start');
            sessionLease.assertHeld();
          } else if (resumeSessionId !== undefined) {
            // Standalone callers have no daemon handoff stage, but share its retention authority.
            await acquireSessionLease(resumeSessionId);
          }
          let mcpConfigDir: string | undefined;
          let runtimeEnv = { ...runtimeLaunch.env };
          const taskMcpServers = startInput.mcpServers ?? {};
          let hostConfigDigest: string;
          let hostConfigPath: string;
          let scratch = Object.freeze({ ...startInput.scratch, release: async () => {
            await startInput.scratch.release();
            // An admission caller owns its token through terminal persistence;
            // standalone/fresh starts own theirs through runtime disposal.
            if (startInput.sessionLease === undefined) await sessionLease?.release();
          } });
          try {
            // Excluded user context keeps only the Agent home's instruction
            // files, so the home must be the lease's sealed canonical home.
            let agentHome: string | null = null;
            if (resources.agentUserContext === 'excluded') {
              const lease = startInput.manifest.lease;
              const home = lease?.canonicalHome;
              if (!home || !lease.leaseId || !path.isAbsolute(home) || path.resolve(home) !== home) {
                throw authorityFailure('Pi Agent user-context exclusion requires a sealed canonical-home lease');
              }
              agentHome = home;
            }
            const gate = startInput.toolAuthorization === undefined ? undefined : await startToolAuthorizationIpc(startInput.toolAuthorization);
            // The daemon bound the resolved grant to this attempt's gate. A
            // scope that does not name the manifest's canonical home is a
            // different authority, not something to paper over: refuse before
            // writing a launch that would scope the wrong directory.
            if (gate?.fileScope !== undefined && gate.fileScope.home.path !== startInput.manifest.lease?.canonicalHome) {
              throw authorityFailure('Pi file scope home does not match the manifest lease');
            }
            // A memory reader's scope writes only its run root, which is the
            // manifest cwd; a writer's scope has no run root.
            if (gate?.fileScope !== undefined && (startInput.manifest.homeAccess === 'memory-reader'
              ? gate.fileScope.run?.lexicalPath !== startInput.manifest.cwd
              : gate.fileScope.run !== undefined)) {
              throw authorityFailure('Pi file scope run root does not match the manifest attempt');
            }
            const retainedScratch = scratch;
            if (gate !== undefined) scratch = Object.freeze({ ...scratch, release: async () => {
              await gate.close();
              await retainedScratch.release();
            } });
            // The scratch's sdk directory is created 0700. Launch files in it are
            // created 0600 ('wx': a new file, so the mode applies at creation)
            // and removed on every start failure and on close. The host config holds
            // `mcpEnv`, which already has no provider credential names
            // (`projectPiMcpEnvironment`).
            mcpConfigDir = startInput.scratch.sdkDir;
            hostConfigPath = path.join(mcpConfigDir, 'rpc-launch.json');
            // The daemon's observation travels WITH the servers: the extension
            // registers exactly the tools named here and discovers nothing of
            // its own, so the tools the model is shown are the tools this task
            // was admitted with.
            //
            // What is written is the START observation, already compared
            // above with the one this operation was admitted with.
            const serialized = serializePiHostConfig({
              format: 'byok.pi.rpc-launch', version: 13,
              disableNativeWriteTools: startInput.disableNativeWriteTools === true,
              // Digest-bound, as in the prepared lane: under `keys-profile`
              // the host takes the provider key over the launcher's private
              // IPC channel and refuses to start without it.
              credentialSource: runtimeLaunch.credentialSource,
              cwd: runtimeLaunch.sessionCwd,
              agentUserContext: memoryLane ? 'excluded' : resources.agentUserContext,
              agentHome: memoryLane ? startInput.manifest.lease!.canonicalHome : agentHome,
              skillPaths,
              agentExtensionPaths: memoryLane ? [] : resources.extensionPaths,
              toolAuthorization: gate?.config ?? null,
              fileScope: memoryLane ? serializeFileScopeGrant(startInput.memoryLane!)
                : gate?.fileScope === undefined ? null : serializeFileScopeGrant(gate.fileScope),
              mcp: {
                mcpEnv: memoryLane ? {} : mcpEnv,
                mcpServers: taskMcpServers,
                observation: startInput.mcpToolsetTools ?? {},
                // The servers start in the session cwd, as in OAR.
                launchCwd: runtimeLaunch.sessionCwd,
              },
            });
            hostConfigDigest = serialized.digest;
            await fs.writeFile(hostConfigPath, serialized.bytes, { mode: 0o600, flag: 'wx' });
          } catch (cause) {
            await scratch.release();
            // A typed authority refusal (for example a file-scope grant that
            // does not name the manifest's home) must stay non-retryable.
            if (isRuntimeExecutionFailure(cause)) throw cause;
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'retryable',
              reason: 'pi task-scoped MCP configuration could not be created',
            }, { cause });
          }
          const piArgs = ['--config', hostConfigPath, '--mode', 'rpc',
            ...(nativeModel === undefined ? [] : ['--provider', nativeModel.provider, '--model', nativeModel.id, '--exact-model', 'true']),
            ...(effort === undefined ? [] : ['--thinking', effort]),
            ...(resumeSessionId === undefined ? [] : ['--session', resumeSessionId])];
          const launch = piLaunchCommand(runtimeLaunch, 'pi-rpc', hostConfigDigest, piArgs,
            launcherArgs === undefined ? undefined : {
              command: this.options.byokLauncher!.command,
              args: this.options.byokLauncher!.args ?? [],
              profileArgs: launcherArgs,
            });
          let rpc: PiRpcClient;
          let readyCount = 0;
          let readySessionId: string | undefined;
          let readiness: Promise<void> = Promise.resolve();
          let abortReceipt: Promise<void> | undefined;
          const abortMemoryLane = (): Promise<void> => rpc.processExited ? Promise.resolve() : abortReceipt ??= (async () => {
            try {
              const response = await rpc.send({ type: 'abort' });
              if (response.success === false) throw authorityFailure('Pi memory lane refused abort');
            } catch (error) { if (!rpc.processExited) throw error; }
          })();
          try {
            rpc = new PiRpcClient({
              command: launch.command,
              args: launch.args,
              cwd: runtimeLaunch.cwd,
              env: runtimeEnv,
              nativeAssetRoot: this.options.nativeAssetRoot, spawnFn: this.options.spawnFn,
              ...(memoryLane ? { beforeDispose: abortMemoryLane } : {}),
              onFrame: frame => {
                if (frame.type === 'byok_host_diagnostic') { warnPiHostDiagnostic(frame); return; }
                if (!memoryLane || frame.type !== 'byok_host_ready') return;
                // Only memory-lane admission consumes the pre-prompt receipt.
                readiness = readiness.then(async () => {
                  const event = parsePiHostReadyEvent(frame);
                  readyCount++;
                  readySessionId = event.sessionId;
                });
                void readiness.catch(() => undefined);
              },
            });
          } catch (cause) {
            await disposePiStartup(undefined, scratch, cause);
            if (cause instanceof RuntimeExecutionFailure) throw cause;
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'retryable',
              reason: 'pi runtime process could not be spawned',
            }, { cause });
          }

          // The host owns its writer lease before serving get_state. The parent
          // retains admission too, before allowing the first prompt.
          let sessionRef: string;
          let imagesSupported: boolean;
          try {
            ({ sessionRef, images: imagesSupported } = await resolveAuthoritativeSessionId(rpc, startInput.signal, effort));
            requireImageInput(startInput.images, imagesSupported);
            await readiness;
            if (memoryLane && (readyCount !== 1 || readySessionId !== sessionRef)) throw authorityFailure('memory_lane_tool_set_mismatch');
            if (resumeSessionId !== undefined && sessionRef !== resumeSessionId) {
              throw authorityFailure('pi resumed a different authoritative session than requested');
            }
            if (!memoryLane && sessionDir !== undefined && sessionLease === undefined) await acquireSessionLease(sessionRef);
          } catch (cause) {
            await disposePiStartup(rpc, scratch, cause);
            throw cause;
          }
          let response: PiRpcMessage;
          let promptFrames = 0;
          try {
            startInput.signal?.throwIfAborted();
            let onAbort: (() => void) | undefined;
            try {
              const interrupted = new Promise<never>((_resolve, reject) => {
                if (startInput.signal === undefined) return;
                onAbort = memoryLane ? () => { void abortMemoryLane().then(
                  () => reject(authorityFailure('Pi memory startup aborted')),
                  reject,
                ); } : () => reject(startAborted());
                startInput.signal.addEventListener('abort', onAbort, { once: true });
                if (startInput.signal.aborted) onAbort();
              });
              const imageFields = await piImageFields(startInput.images);
              startInput.signal?.throwIfAborted();
              // `followUp`: a run an extension started is not a refusal; the
              // input joins that run, and its settlement ends this turn.
              response = await Promise.race([rpc.send({ type: 'prompt', message: startInput.instruction, streamingBehavior: 'followUp', ...imageFields },
                count => { promptFrames = count; }), interrupted]);
              if (memoryLane && startInput.signal?.aborted) {
                await abortMemoryLane();
                throw authorityFailure('Pi memory startup aborted');
              }
            } finally { if (onAbort !== undefined) startInput.signal?.removeEventListener('abort', onAbort); }
          } catch (cause) {
            const failure = startupExit(rpc);
            await disposePiStartup(rpc, scratch);
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'retryable',
              reason: `pi initial prompt transport failed: ${errorMessage(cause)}`, failure,
            }, { cause });
          }
          if (response.success === false) {
            await disposePiStartup(rpc, scratch);
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: typeof response.error === 'string' ? response.error : 'pi rejected the initial prompt',
            });
          }
          const disposition = piPromptDisposition(response);
          if (disposition === undefined) {
            await disposePiStartup(rpc, scratch);
            throw new RuntimeExecutionFailure({
              phase: 'start', retry: 'non-retryable',
              reason: 'pi accepted the initial prompt without a started, queued or handled disposition',
            });
          }

          return new PiSession(sessionRef, rpc, manifestSelection, scratch, disposition === 'handled' ? 'handled' : promptFrames,
            undefined, mcpEventIdentities(startInput.mcpToolsetTools, startInput.mcpServers), memoryLane ? abortMemoryLane : undefined, effort, imagesSupported);
        },
      },
    };
  }

  private resolveBin(): ResolvedBin {
    return (this.options.resolveBin ?? resolvePiBin)();
  }
}

/**
 * The qualified MCP tool names pi registers for one task, as one comparable
 * string, or the reason the observation cannot be registered.
 *
 * Every projected host toolset server must arrive with a daemon observation,
 * and the observation may name no server the task was not given. SDK-reserved
 * helpers carry their own fixed tools and are never observed.
 */
function piMcpToolNames(
  servers: Readonly<Record<string, McpServerConfig>> | undefined,
  observation: McpToolsetToolObservation | undefined,
): { readonly ok: true; readonly names: string } | { readonly ok: false; readonly reason: string } {
  const projected = Object.keys(servers ?? {}).filter((name) => !isReservedMcpServerName(name)).sort();
  const observed = observation ?? {};
  const unexpected = Object.keys(observed).filter((name) => !projected.includes(name)).sort();
  if (unexpected.length > 0) {
    return { ok: false, reason: `observed MCP server(s) [${unexpected.join(', ')}] are not projected for this task` };
  }
  const missing = projected.filter((name) => (observed[name]?.tools.length ?? 0) === 0);
  if (missing.length > 0) {
    return { ok: false, reason: `no tools/list observation for projected MCP toolset server(s) [${missing.join(', ')}]` };
  }
  try {
    const names = projectMcpTools(observed).map((tool) => qualifiedMcpToolName(tool.serverName, tool.toolName));
    return { ok: true, names: names.join('\n') };
  } catch (error) {
    if (error instanceof McpAuthorityError) return { ok: false, reason: error.message };
    throw error;
  }
}

/**
 * Everything one prepared pi launch needs, after both lanes' shared authority
 * checks have already passed.
 */
interface PreparedPiLaunchInput {
  nativeAssetRoot?: string;
  readonly scratch: ExecutionScratch;
  readonly mcpEnv: Readonly<Record<string, string>>;
  readonly runtimeLaunch: PiRuntimeLaunchResources;
  readonly preparation: RuntimePreparedLaunchV1;
  readonly manifest: RuntimeOperationManifest;
  readonly manifestCwd: string;
  readonly manifestSelection: HarnessSelection | undefined;
  readonly env: NodeJS.ProcessEnv;
  /**
   * The credential-custody launcher this operation must be parented by, and
   * the profile flags the adapter already resolved for it. Absent means no
   * BYOK profile was pinned, which is the declared built-in-provider entry —
   * not a fallback, and never a place to invent a launcher.
   */
  readonly launcher?: {
    readonly command: string;
    readonly args: readonly string[];
    readonly profileArgs: readonly string[];
  };
  readonly mcpServers?: Readonly<Record<string, McpServerConfig>>;
  readonly mcpToolsetTools?: McpToolsetToolObservation;
  /** The start's cancellation; see {@link untilStartAborted}. */
  readonly signal?: AbortSignal;
  /**
   * The task's `auto` gate. The prepared session has no native file tools, so
   * a file-scoped task needs only the gate: its scope floor asks for every
   * counted tool call. The grant never enters the prepared launch.
   */
  readonly toolAuthorization?: ToolAuthorizationGate;
  readonly spawnFn?: SpawnFn;
}

/**
 * Keep the SDK-owned memory helper outside the Host MCP projection. Its
 * descriptor lives on the prepared-memory branch; it cannot acquire a
 * synthetic Host toolset identity by entering the pool map.
 */
function splitPreparedSdkServers(
  servers: Readonly<Record<string, McpServerConfig>> | undefined,
  mode: RuntimePreparedLaunchV1['agentMemory'],
  terminalProjection: RuntimePreparedLaunchV1['terminalProjection'],
): {
  readonly hostServers: Readonly<Record<string, McpStdioServerConfig>>;
  readonly memoryCall: McpStdioServerConfig | null;
  readonly resultCall: McpStdioServerConfig | null;
} {
  const rawMemoryCall = servers?.[AGENT_MEMORY_MCP_SERVER_NAME] ?? null;
  if (rawMemoryCall !== null && isMcpHttpServerConfig(rawMemoryCall)) {
    throw authorityFailure('prepared pi operation requires a stdio Agent memory helper');
  }
  const memoryCall = rawMemoryCall;
  if (mode === 'none') {
    if (memoryCall !== null) throw authorityFailure('prepared pi operation received an Agent memory helper without a sealed memory selection');
  } else if (memoryCall === null) {
    throw authorityFailure('prepared pi operation received no task-bound Agent memory helper for its sealed memory selection');
  }
  const rawResultCall = servers?.[AGENT_RESULT_MCP_SERVER_NAME] ?? null;
  if (rawResultCall !== null && isMcpHttpServerConfig(rawResultCall)) {
    throw authorityFailure('prepared pi operation requires a stdio result helper');
  }
  const resultCall = rawResultCall;
  if (terminalProjection?.mode === 'result-document' ? resultCall === null : resultCall !== null) {
    throw authorityFailure('prepared pi result helper does not agree with its frozen result selection');
  }
  const hostServers: Record<string, McpStdioServerConfig> = {};
  for (const [name, server] of Object.entries(servers ?? {})) {
    if (name === AGENT_MEMORY_MCP_SERVER_NAME || name === AGENT_RESULT_MCP_SERVER_NAME) continue;
    if (isMcpHttpServerConfig(server)) throw authorityFailure('prepared pi operation requires stdio MCP servers');
    hostServers[name] = server;
  }
  return Object.freeze({ hostServers: Object.freeze(hostServers), memoryCall, resultCall });
}

function authorityFailure(reason: string, cause?: unknown): RuntimeExecutionFailure {
  return new RuntimeExecutionFailure(
    { phase: 'start', retry: 'non-retryable', reason },
    ...(cause === undefined ? [] : [{ cause }]),
  );
}

/**
 * Read the retained artifact this operation was counted for.
 *
 * The record's own identity is re-checked against the file: an artifact is
 * addressed by path here, and a path is not an identity. Nothing else about the
 * file is interpreted — the envelope crosses to the native session verbatim,
 * because the native compiler is the only authority on what those bytes mean.
 *
 * Asynchronous because this runs on the daemon's own loop: a retained artifact
 * carries D, P(D) and the whole native envelope, and reading megabytes of it
 * synchronously would stall every other task's cancel, approval and heartbeat
 * for the duration.
 */
async function readPreparedArtifact(preparation: RuntimePreparedLaunchV1): Promise<unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(preparation.artifactPath, 'utf8'));
  } catch (cause) {
    throw authorityFailure('prepared pi operation could not read its counted artifact', cause);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw authorityFailure('prepared pi operation read an artifact that is not an object');
  }
  const artifact = parsed as Record<string, unknown>;
  if (artifact.format !== INPUT_PREPARATION_ARTIFACT_FORMAT || artifact.version !== INPUT_PREPARATION_VERSION) {
    throw authorityFailure('prepared pi operation read an artifact of an unrecognized format');
  }
  if (artifact.recordId !== preparation.reference.recordId) {
    throw authorityFailure('prepared pi operation read an artifact belonging to a different preparation record');
  }
  if (artifact.envelopeDigest !== preparation.expected.envelopeDigest) {
    throw authorityFailure('prepared pi operation read an artifact whose envelope digest is not the recorded one');
  }
  if (artifact.toolManifestDigest !== preparation.expected.toolManifestDigest) {
    throw authorityFailure('prepared pi operation read an artifact whose tool manifest digest is not the recorded one');
  }
  if (artifact.envelope === undefined) {
    throw authorityFailure('prepared pi operation read an artifact that retains no native envelope');
  }
  return artifact.envelope;
}

/**
 * Launch one prepared Execution.
 *
 * The shape of this lane, and what each step is FOR:
 *
 * 1. Q2 — a prepared Execution never resumes. A `sessionRef` and a prepared
 *    reference together are refused here rather than reconciled: resuming binds
 *    the frozen request to a history that was not part of what was counted, and
 *    the native session would reject it as `prepared_context_drift` after the
 *    process, the servers and the session file already existed.
 * 2. The counted mode and the admitted mode must be the same mode, and the
 *    implementation identities this task resolved must be the ones the
 *    preparation bound. These are the adapter's own fail-closed
 *    re-checks, on the same shape as the MCP grant fingerprint the shared path
 *    already compares; the child re-derives the digests independently anyway,
 *    so a divergence that slips past here still fails closed — just later and
 *    with a less specific reason.
 * 3. The task-scoped configuration is written, the in-process host is spawned,
 *    and the frozen envelope is sent as ONE `prompt_prepared` command. The SDK
 *    asserts equality on the response (`sessionId`, `preparedDigest`) and never
 *    re-sends: no prepared failure code is retryable with different input, so
 *    there is no second attempt to write.
 */
async function startPreparedPiOperation(input: PreparedPiLaunchInput): Promise<Session> {
  const { preparation } = input;
  if (input.manifest.sessionRef !== undefined) {
    throw authorityFailure(
      'a prepared pi operation never resumes a session; a sealed sessionRef and a prepared reference are refused'
      + ' together',
    );
  }
  if (input.manifest.agentMemory !== preparation.agentMemory) {
    throw authorityFailure('prepared pi operation received a manifest whose Agent memory selection differs from its sealed preparation');
  }
  const memoryServer = splitPreparedSdkServers(input.mcpServers, preparation.agentMemory, preparation.terminalProjection);

  // The launch resources and the pinned selection must agree about where this
  // operation's credential comes from. `resolvePiRuntimeLaunch` derives
  // `keys-profile` from the keys session directory and the adapter passes that
  // directory for exactly the selections it resolved launcher flags for, so a
  // disagreement here is a wiring fault, not a configuration a caller chose —
  // and a prepared host started under the wrong source would either read the
  // device's Pi auth store or wait for a secret nobody is delivering.
  const credentialSource = input.runtimeLaunch.credentialSource;
  if ((credentialSource === 'keys-profile') !== (input.launcher !== undefined)) {
    throw authorityFailure(
      credentialSource === 'keys-profile'
        ? 'prepared pi BYOK operation requires a configured credential-custody launcher'
        : 'prepared pi operation resolved a credential-custody launcher for a launch that is not keys-profile',
    );
  }

  const envelope = await readPreparedArtifact(preparation);

  let configDir: string | undefined;
  let configPath: string;
  let configDigest: string;
  let scratch = input.scratch;
  try {
    const gate = input.toolAuthorization === undefined ? undefined : await startToolAuthorizationIpc(input.toolAuthorization);
    if (gate !== undefined) scratch = Object.freeze({ ...scratch, release: async () => {
      await gate.close();
      await input.scratch.release();
    } });
    configDir = input.scratch.sdkDir;
    configPath = path.join(configDir, 'prepared-launch.json');
    const serialized = serializePiHostConfig({
        format: 'byok.pi.prepared-launch',
        version: 8,
        // The host's single branch switch. It is not a second opinion about
        // the launch: it is `resolvePiRuntimeLaunch`'s own decision carried to
        // the process that must act on it, and it travels inside the
        // digest-bound configuration rather than as an argument the spawn
        // could be given separately.
        credentialSource,
        cwd: input.manifestCwd,
        expected: { model: preparation.expected.model },
        toolBindingDigest: preparation.toolBindingDigest,
        observationDigest: preparation.observationDigest,
        toolsetDefinitionRevisions: preparation.toolsetDefinitionRevisions,
        agentMemory: preparation.agentMemory,
        memory: preparation.memory,
        memoryCall: memoryServer.memoryCall,
        terminalProjection: preparation.terminalProjection ?? null,
        resultCall: memoryServer.resultCall,
        toolAuthorization: gate?.config ?? null,
        // The SAME task-scoped MCP shape the ordinary extension reads, written
        // by the same adapter from the same resources. The prepared host parses
        // it with the same parser and reaches the servers through the same pool.
        mcp: {
          mcpEnv: input.mcpEnv,
          mcpServers: memoryServer.hostServers,
          observation: input.mcpToolsetTools ?? {},
          launchCwd: input.manifestCwd,
        },
      });
    configDigest = serialized.digest;
    await fs.writeFile(configPath, serialized.bytes, { mode: 0o600 });
  } catch (cause) {
    await scratch.release();
    throw new RuntimeExecutionFailure({
      phase: 'start', retry: 'retryable',
      reason: 'pi prepared launch configuration could not be created',
    }, { cause });
  }

  let rpc: PiRpcClient;
  try {
    // Without a BYOK profile this is a direct spawn that reads the device's
    // own Pi auth store. With one, the keys launcher sits between this process
    // and the host: it is the only code that opens the device SecretStore.
    const launch = piLaunchCommand(input.runtimeLaunch, 'pi-prepared', configDigest, ['--config', configPath], input.launcher);
    rpc = new PiRpcClient({
      command: launch.command,
      args: launch.args,
      cwd: input.runtimeLaunch.cwd,
      env: input.runtimeLaunch.env,
      nativeAssetRoot: input.nativeAssetRoot,
      ...(input.spawnFn === undefined ? {} : { spawnFn: input.spawnFn }),
    });
  } catch (cause) {
    await disposePiStartup(undefined, scratch, cause);
    if (cause instanceof RuntimeExecutionFailure) throw cause;
    throw new RuntimeExecutionFailure({
      phase: 'start', retry: 'retryable',
      reason: 'pi prepared runtime process could not be spawned',
    }, { cause });
  }

  let response: PiRpcMessage;
  try {
    // The SAME builder the preparation service measured against the runtime's
    // RPC frame cap (`daemon/input-preparation-service.ts`). The id is stated,
    // not left to the transport, so the frame that was admitted is the frame
    // that is written.
    response = await untilStartAborted(rpc.send(buildPreparedPromptCommand(envelope, preparation.expected, PREPARED_PROMPT_COMMAND_ID)), input.signal);
  } catch (cause) {
    const failure = startupExit(rpc);
    await disposePiStartup(rpc, scratch);
    throw new RuntimeExecutionFailure({
      phase: 'start', retry: 'retryable',
      reason: `pi prepared request transport failed: ${errorMessage(cause)}`, failure,
    }, { cause });
  }
  if (response.success === false) {
    await disposePiStartup(rpc, scratch);
    // The native code is reported verbatim. Every one of them is terminal for
    // this artifact — nothing here retries, and nothing here may re-send a
    // DIFFERENT input under the same accounting.
    throw new RuntimeExecutionFailure({
      phase: 'start', retry: 'non-retryable',
      reason: `pi refused the prepared request (${typeof response.code === 'string' ? response.code : 'prepared_failed'})`
        + `: ${typeof response.error === 'string' ? response.error : 'no reason reported'}`,
    });
  }

  const data = response.data as { sessionId?: unknown; preparedDigest?: unknown } | undefined;
  if (typeof data?.sessionId !== 'string' || data.sessionId.length === 0) {
    await disposePiStartup(rpc, scratch);
    throw authorityFailure('pi admitted the prepared request without reporting an authoritative session id');
  }
  if (data.preparedDigest !== preparation.expected.envelopeDigest) {
    await disposePiStartup(rpc, scratch);
    throw authorityFailure('pi admitted a prepared request whose digest is not the one this operation counted');
  }
  const sessionRef = data.sessionId;

  let state: PiRpcMessage;
  try {
    state = await untilStartAborted(rpc.send({ type: 'get_state' }), input.signal);
  } catch (cause) {
    const failure = startupExit(rpc);
    await disposePiStartup(rpc, scratch);
    throw new RuntimeExecutionFailure({
      phase: 'start', retry: 'retryable',
      reason: `pi transport ended before confirming the prepared session id: ${errorMessage(cause)}`, failure,
    }, { cause });
  }
  const stateData = state.data as { sessionId?: unknown } | undefined;
  if (state.success === false || stateData?.sessionId !== sessionRef) {
    await disposePiStartup(rpc, scratch);
    throw authorityFailure('pi reported a different session id than the one that admitted the prepared request');
  }

  // The prepared host writes its own response and starts the run itself, so
  // every frame of this process belongs to the task.
  return new PiSession(sessionRef, rpc, input.manifestSelection, scratch, 0, preparation.expected.model.contextWindow, mcpEventIdentities(input.mcpToolsetTools, input.mcpServers));
}

/**
 * The shipped prepared launch entry.
 *
 * Used only for an explicitly unconfigured dev launch. Configured authorities
 * supply their measured SDK entry through the runtime launch description.
 */
function preparedPiLaunchBin(): string {
  return path.join(clientPackageRoot(), 'dist', 'bin', 'byok-pi-prepared.js');
}

async function validateProviderProfileBindingWithLauncher(
  binding: ProviderProfileBinding,
  launcher: PiByokLauncherConfig,
  modelId: string | undefined,
): Promise<void> {
  await execFileAsync(launcher.command, [
    ...(launcher.args ?? []),
    '--pi-bin', process.execPath,
    // Admission runs at prepare(), before either lane is chosen, and it never
    // spawns a child — so it asks the rpc entry's question, which is the
    // profile admission both lanes share. The prepared entry's additional
    // support-set refusals are stated by the launch invocation itself, which
    // passes `--runtime-entry pi-prepared` and refuses before any host exists.
    '--runtime-entry', 'pi-rpc',
    '--profile-db', launcher.profileDbPath,
    '--session-dir', launcher.sessionDir,
    '--provider', binding.profileRef,
    ...(modelId === undefined ? [] : ['--model', modelId]),
    '--profile-revision', binding.profileRevision,
    '--profile-hash', binding.profileHash,
    '--required-capabilities', JSON.stringify(binding.requiredCapabilities),
    '--validate-only', 'true',
    ...(launcher.macosKeychainPath !== undefined
      ? ['--macos-keychain-path', launcher.macosKeychainPath]
      : []),
    ...(launcher.secretServicePrefix
      ? ['--secret-service-prefix', launcher.secretServicePrefix]
      : []),
  ], { timeout: DETECT_TIMEOUT_MS });
}

function isPiCatalogRow(value: unknown): value is { provider: string; id: string; name: string } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const { provider, id, name } = value as Record<string, unknown>;
  return typeof provider === 'string' && provider.length > 0 && !provider.includes('/')
    && typeof id === 'string' && id.length > 0 && !id.startsWith('--')
    && [...`${provider}${id}`].every(character => character >= ' ' && character.charCodeAt(0) !== 127) && typeof name === 'string';
}

/** Compares every part of a prepared Pi profile binding. */
function samePiProfile(selection: HarnessSelection | undefined, profile: Readonly<Omit<ProviderProfileBinding, 'requiredCapabilities'> & {
  requiredCapabilities: readonly ProviderProfileBinding['requiredCapabilities'][number][];
}> | undefined, modelId: string | undefined): boolean {
  if (selection === undefined || profile === undefined) return selection === undefined && profile === undefined;
  if (selection.mode !== 'byok-profile') return false;
  const binding = selection.providerProfile;
  return binding.profileRef === profile.profileRef && binding.profileRevision === profile.profileRevision
    && binding.profileHash === profile.profileHash && selection.modelId === modelId
    && binding.requiredCapabilities.length === profile.requiredCapabilities.length
    && binding.requiredCapabilities.every((capability, index) => capability === profile.requiredCapabilities[index]);
}

function extractPiSubagentsToolConflict(message: string): string | undefined {
  const prefix = 'byok-pi-rpc: ';
  const start = message.indexOf(`${prefix}${PI_SUBAGENTS_TOOL_CONFLICT_PREFIX}`);
  if (start < 0) return undefined;
  const detail = message.slice(start + prefix.length);
  const end = detail.indexOf(' | ');
  return (end < 0 ? detail : detail.slice(0, end)).trim();
}

/**
 * Learn pi's own real session id for a freshly-started (non-resume) run, so
 * `Session.sessionRef` reports something a *future* follow-up can actually
 * resume via `--session <id>`. `get_state.data.sessionId` is populated from
 * the moment pi's RPC process boots (confirmed live: present even before
 * any prompt is sent, with `messageCount: 0`), so this is called
 * before the initial prompt. The host already holds its writer lease.
 *
 * Finding F8 (fabricated sessionRef): this used to fall back to
 * `crypto.randomUUID()` whenever `get_state` failed, timed out, or omitted
 * `sessionId` — minting an id pi itself never knew about, which could never
 * actually be resumed and silently looked like a legitimate, resumable
 * session to every caller (`TaskRunner`'s `AgentSessionHandoffStore`, a future
 * follow-up's `task.offer.sessionRef`, etc). Fail closed instead: if pi
 * doesn't hand back an authoritative session id, `start()` itself fails
 * with the real underlying error (stderr context is already folded in when
 * the rejection comes from the process exiting — see
 * `PiRpcClient.buildExitError`), exactly like any other adapter start()
 * failure `task-runner.ts` already knows how to report as `task.fail`.
 */
async function resolveAuthoritativeSessionId(rpc: PiRpcClient, signal: AbortSignal | undefined, effort: string | undefined): Promise<{ sessionRef: string; images: boolean }> {
  let state: PiRpcMessage;
  try {
    state = await untilStartAborted(rpc.send({ type: 'get_state' }), signal);
  } catch (err) {
    if (isRuntimeExecutionFailure(err)) throw err;
    if (rpc.processExited && errorMessage(err).includes(`byok-pi-rpc: ${PI_MODEL_UNAVAILABLE_REASON}`)) {
      throw new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable',
        reason: PI_MODEL_UNAVAILABLE_REASON, failure: { class: 'model_unavailable' } });
    }
    const subagentsConflict = rpc.processExited ? extractPiSubagentsToolConflict(errorMessage(err)) : undefined;
    if (subagentsConflict !== undefined) {
      throw new RuntimeExecutionFailure({
        phase: 'start',
        retry: 'non-retryable',
        reason: subagentsConflict,
      }, { cause: err });
    }
    throw new RuntimeExecutionFailure({
      phase: 'start',
      retry: 'retryable',
      reason: `pi transport ended before yielding an authoritative session id: ${errorMessage(err)}`,
      failure: startupExit(rpc),
    }, {
      cause: err,
    });
  }

  if (state.success === false) {
    const reason = typeof state.error === 'string' ? state.error : 'get_state reported failure';
    throw new RuntimeExecutionFailure({
      phase: 'start',
      retry: 'non-retryable',
      reason: `pi did not yield an authoritative session id: ${reason}`,
    });
  }

  const data = state.data as { sessionId?: unknown; thinkingLevel?: unknown; model?: { input?: unknown } } | undefined;
  if (effort !== undefined && data?.thinkingLevel !== effort) {
    throw new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable',
      reason: 'pi did not confirm the requested effort', failure: { class: 'invalid_request' } });
  }
  if (typeof data?.sessionId === 'string' && data.sessionId.length > 0) {
    return { sessionRef: data.sessionId, images: Array.isArray(data.model?.input) && data.model.input.includes('image') };
  }

  throw new RuntimeExecutionFailure({
    phase: 'start',
    retry: 'non-retryable',
    reason: 'pi get_state reported no authoritative session id',
  });
}

async function piImageFields(images: readonly RuntimeInputImage[] | undefined) {
  if (images === undefined) return {};
  return { images: await Promise.all(images.map(async image => ({
    type: 'image' as const,
    mimeType: image.mediaType,
    data: (await fs.readFile(image.path)).toString('base64'),
  }))) };
}

/** How Pi accepted a `prompt`; undefined for a response that names none of the three. */
function piPromptDisposition(response: PiRpcMessage): 'started' | 'queued' | 'handled' | undefined {
  const disposition = (response.data as { disposition?: unknown } | undefined)?.disposition;
  return disposition === 'started' || disposition === 'queued' || disposition === 'handled' ? disposition : undefined;
}

/**
 * One Pi process can carry runs this task did not start: an extension may
 * start one from `session_start`, a timer or its own hooks. Pi RPC events
 * name no run and no prompt, so a turn is the window from this task's own
 * `prompt` response to the first `agent_settled` read after it; frames outside
 * that window belong to another run and are not the task's.
 *
 * The window depends on the pinned Pi implementation order.
 * `pi-rpc-bootstrap.test.ts` verifies it against the installed Pi.
 * - `AgentSession.isStreaming` reads `_isAgentRunActive`. While active,
 *   `prompt()` queues into the run or refuses it. During settlement, `prompt()`
 *   and a triggering `sendCustomMessage` wait until after `agent_settled`.
 * - `AgentSession._startRun` marks the run active before the preflight
 *   callback writes the `started` response. The RPC host writes that response
 *   before `agent_start`, on the same stdout as the events.
 * - a `queued` response is written while the run it joined is active, so that
 *   run's settlement ends the turn, with the rest of that run's output.
 */
class PiSession implements Session {
  readonly capabilities: { readonly images: boolean };
  private pendingTurnEnd: boolean;
  private closeAttempt: Promise<void> | undefined;
  /** Whether the frames being read belong to one of this task's turns. */
  private turnOpen = false;
  /** Index in `rpc.events` of each accepted prompt's first frame, oldest first. */
  private readonly turnStarts: number[] = [];
  private framesRead = 0;
  /** Tool calls that started inside the current turn. */
  private readonly turnToolCalls = new Set<string>();

  constructor(
    public readonly sessionRef: string,
    private readonly rpc: PiRpcClient,
    private readonly selection: HarnessSelection | undefined,
    /** Task-scoped isolated MCP extension configuration, removed in close(). */
    private readonly scratch: ExecutionScratch,
    /** Where the first turn starts in `rpc.events`, or `handled` when Pi consumed the input without a run. */
    firstTurn: number | 'handled',
    private readonly hostContextWindow?: number,
    private readonly identities?: McpEventIdentities,
    private readonly abortMemoryLane?: () => Promise<void>,
    private readonly effort?: string,
    images = false,
  ) {
    this.capabilities = { images };
    this.pendingTurnEnd = firstTurn === 'handled';
    if (firstTurn !== 'handled') this.turnStarts.push(firstTurn);
  }

  /** Is the frame at `index` this task's? Opens the oldest accepted prompt's turn once its first frame is read. */
  private owns(index: number): boolean {
    const start = this.turnStarts[0];
    if (!this.turnOpen && start !== undefined && start <= index) {
      this.turnStarts.shift();
      this.turnOpen = true;
    }
    return this.turnOpen;
  }

  /** The task's run settled at `index`: prompts accepted before it were queued into that run. */
  private closeTurn(index: number): void {
    this.turnOpen = false;
    this.turnToolCalls.clear();
    while (this.turnStarts[0] !== undefined && this.turnStarts[0] <= index) this.turnStarts.shift();
  }

  get events(): AsyncIterable<AgentEvent> {
    const rpc = this.rpc;
    const hostContextWindow = this.hostContextWindow;
    const session = this;
    return {
      [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
        const inner = rpc.events[Symbol.asyncIterator]();
        let terminalFailure: RuntimeExecutionFailure | undefined;
        let providerError: string | undefined;
        return {
          async next(): Promise<IteratorResult<AgentEvent>> {
            for (;;) {
              if (session.pendingTurnEnd) { session.pendingTurnEnd = false; return { value: { type: 'turn_end' }, done: false }; }
              if (terminalFailure) throw terminalFailure;
              let result: IteratorResult<PiRpcMessage>;
              try {
                result = await inner.next();
              } catch (cause) {
                throw new RuntimeExecutionFailure({
                  phase: 'run',
                  retry: 'retryable',
                  reason: 'pi runtime event transport failed',
                }, { cause });
              }
              const { value, done } = result;
              const index = session.framesRead;
              if (!done) {
                session.framesRead += 1;
                // Pi names neither the prompt nor the run of an extension_error; one
                // from this task's own preflight (its input or before_agent_start
                // hooks) is written before the prompt response, so none is dropped.
                if (!session.owns(index) && value.type !== 'extension_error') continue; // another run's frame
              }
              if (done) {
                throw new RuntimeExecutionFailure({
                  phase: 'run',
                  retry: 'retryable',
                  reason: 'pi runtime process ended before agent_settled',
                  failure: { class: rpc.processExited ? 'runtime_exited' : 'unknown' },
                }, { cause: rpc.terminalError });
              }
              if (value.type === 'agent_settled') {
                session.closeTurn(index);
                // Native abort is terminal authority before optional statistics.
                // A failed statistics read must not make an aborted run retryable.
                const abortFailure = value.aborted === true ? new RuntimeExecutionFailure({
                  phase: 'run', retry: 'non-retryable',
                  reason: 'pi run aborted before completion',
                }) : undefined;
                terminalFailure = abortFailure ?? (providerError === undefined ? undefined : new RuntimeExecutionFailure({
                  phase: 'run', retry: 'non-retryable',
                  ...(session.selection?.mode === 'byok-profile' && isPiModelUnavailable(providerError)
                    ? { reason: PI_MODEL_UNAVAILABLE_REASON, failure: { class: 'model_unavailable' } }
                    : { reason: boundFailureReason(providerError) }),
                }));
                // Read after settlement and deliver before turn_end, where the consumer stops.
                let timer: ReturnType<typeof setTimeout> | undefined;
                let stats: PiRpcMessage | undefined;
                try {
                  stats = await Promise.race([rpc.send({ type: 'get_session_stats' }),
                    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RuntimeExecutionFailure({
                      phase: 'run', retry: 'retryable',
                      reason: 'pi get_session_stats response timed out',
                    })), 1000); }),
                  ]);
                } catch {
                  // Statistics are telemetry: a timeout or transport error leaves context usage
                  // unknown and never decides the settled run's outcome.
                } finally { if (timer !== undefined) clearTimeout(timer); }
                if (!terminalFailure) session.pendingTurnEnd = true;
                return { value: mapPiContextUsage(stats?.success === false ? undefined : stats?.data, hostContextWindow), done: false };
              }
              const mapped = mapPiMessageToAgentEvent(value, session.identities);
              if (mapped?.type === 'tool_use' && mapped.toolCallId !== undefined) session.turnToolCalls.add(mapped.toolCallId);
              // A queued prompt joins a run mid-way: a call that started before the
              // turn opened belongs to that run's earlier part, and so does its result.
              if (mapped?.type === 'tool_result' && mapped.toolCallId !== undefined && !session.turnToolCalls.has(mapped.toolCallId)) continue;
              if (value.type === 'message_end' && mapped?.type === 'usage') {
                providerError = piAssistantError(value);
                // A model refusal with no usage is not a metered prepared call.
                // Let the settled failure reach the daemon's terminal path.
                if (session.selection?.mode === 'byok-profile' && isPiModelUnavailable(providerError)
                  && (mapped.inputTokens ?? 0) === 0) continue;
              }
              if (value.type === 'auto_retry_end' && value.success === false) {
                terminalFailure = new RuntimeExecutionFailure({
                  phase: 'run',
                  retry: 'non-retryable',
                  ...(session.selection?.mode === 'byok-profile' && isPiModelUnavailable(value.finalError ?? providerError)
                    ? { reason: PI_MODEL_UNAVAILABLE_REASON, failure: { class: 'model_unavailable' } }
                    : { reason: 'pi exhausted its native retry policy' }),
                });
              }
              if (mapped) return { value: mapped, done: false };
              // Unmapped pi message: routine bookkeeping (compaction/retry/
              // session events — see ROUTINE_PI_EVENT_TYPES) is silently
              // ignored, same as before; anything else is genuinely
              // unexpected traffic worth flagging (see recordUnmappedFrame's
              // doc comment) — keep pulling either way, never surfaced.
              if (!ROUTINE_PI_EVENT_TYPES.has(value.type)) {
                rpc.recordUnmappedFrame(value.type);
              }
            }
          },
        };
      },
    };
  }

  async steer(text: string, options?: RuntimeInputOptions): Promise<void> {
    if (this.abortMemoryLane !== undefined) throw authorityFailure('memory lane cannot steer');
    requireImageInput(options?.images, this.capabilities.images);
    const response = await this.rpc.send({ type: 'steer', message: text, ...await piImageFields(options?.images) });
    if (response.success === false) throw new RuntimeExecutionFailure({ phase: 'run', retry: 'non-retryable', reason: 'pi rejected the steer' });
  }

  async followUp(task: RuntimeTaskInput): Promise<void> {
    if (typeof task.instruction !== 'string') {
      throw new PolicyUnsupportedError('pi adapter only supports string instructions in M0 (no blob-ref fetch yet)');
    }
    if (task.effort !== undefined && task.effort !== this.effort) {
      throw new PolicyUnsupportedError('pi persistent session cannot change effort');
    }
    const requestedSelection = offerSelection(task.target);
    const selection = this.selection;
    if (requestedSelection !== undefined) {
      const sameSelection = selection?.mode === 'byok-profile'
        ? samePiProfile(requestedSelection, selection.providerProfile, selection.modelId)
        : ((selection === undefined || selection.mode === 'device-default') && requestedSelection.mode === 'device-default')
          || (selection?.mode === 'adapter-model' && requestedSelection.mode === 'adapter-model' && requestedSelection.modelId === selection.modelId);
      if (!sameSelection) {
        throw new PolicyUnsupportedError(selection?.mode === 'byok-profile'
          ? 'pi persistent session cannot change its authoritative BYOK provider/model selection'
          : 'pi persistent session cannot change its native model selection');
      }
    }
    if (this.abortMemoryLane !== undefined) throw authorityFailure('memory lane cannot follow up');
    requireImageInput(task.images, this.capabilities.images);
    await this.rpc.send({ type: 'prompt', message: task.instruction, streamingBehavior: 'followUp', ...await piImageFields(task.images) },
      (count, message) => {
        // Recorded as the response is decoded, before any later frame is read. A
        // `handled` follow-up starts no run, so it opens no turn.
        const disposition = message.success === false ? undefined : piPromptDisposition(message);
        if (disposition === 'started' || disposition === 'queued') this.turnStarts.push(count);
      });
  }

  async interrupt(): Promise<void> {
    if (this.abortMemoryLane !== undefined) await this.abortMemoryLane();
    else await abortPiRpcAndSettle(this.rpc);
  }

  async close(): Promise<void> {
    if (!this.closeAttempt) {
      const attempt = (async () => {
        await this.rpc.dispose();
        await this.scratch.release();
      })();
      this.closeAttempt = attempt.catch((error: unknown) => {
        this.closeAttempt = undefined;
        throw error;
      });
    }
    await this.closeAttempt;
  }

  /** Pi reports every tool result itself; this adapter never makes one up. */
  evidence(): SessionEvidence {
    return { decodeDropped: this.rpc.decodeDropped, unmappedFrames: this.rpc.unmappedFrames, syntheticToolResults: 0 };
  }
}
