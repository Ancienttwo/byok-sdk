import { resolveInterruptTimeoutMs, resolveMaxRetainedBytes } from '../session-limits.js';
import { createRuntimeReaders } from '../../runtime/runtime-readers.js';
import type { RuntimeListModelsOptions, RuntimeModelCatalog, RuntimeReadOptions, RuntimeAccountUsage } from '../../runtime/runtime-reader-types.js';
import { antigravityVersionRefusal } from '../../runtime/oar-version-floors.js';
import type { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { oarStartClassifier, runtimeStartFailure } from '../runtime-start-failure.js';
import type { AgentEvent, TaskFailure } from '@byok-sdk/protocol';
import type { ExecutionScratch } from '../../daemon/retention/scratch.js';
import type { McpEventIdentities } from '../../mcp/event-identity.js';
import {
  freezeRuntimeAdapterDescriptor,
  PolicyUnsupportedError,
  type RuntimeAdapter,
  type RuntimeAdapterPrepareInput,
  type RuntimeAdapterPrepareResult,
  type RuntimeDetectResult,
  type RuntimeOperationManifest,
  type RuntimeOperationStartInput,
  type RuntimeVersionPolicy,
  type Session,
} from '../../types.js';
import { RuntimeExecutionFailure, runtimeFailureClassOf } from '../../runtime-failure.js';
import { assertRuntimeEnvironmentPolicy, buildRuntimeEnvironment, type RuntimeEnvironment, type RuntimeEnvironmentPolicy } from '../../runtime/environment.js';
import type { RuntimeInputImage, RuntimeInputOptions } from '../../types.js';
import type { AcpControl, AcpPermissionRequest, AcpPermissionResponse, AcpRecord } from '../../runtime/acp-session-runtime.js';
import { createOwnedLineProcessSpawn } from '../../runtime/owned-line-process.js';
import { sessionCredentialRedactor } from '../../runtime/claude-session-runtime.js';
import { resolveRuntimeApiKey } from '../resolve-runtime-api-key.js';
import { createOwnedTerminalSpawn } from '../../runtime/owned-terminal-process.js';
import { resolveRuntimeVersionPolicy, runtimeNativeVersionRefusal, runtimeVersionDetectionFields, runtimeVersionFloorRefusal } from '../../runtime-version-policy.js';
import { haltGate } from '../session-kit.js';
import { AcpBaseSession, startSessionWithCleanup, verifyAdapterDetection } from '../acp-dialect.js';
import { toOarMcpServers } from '../shared-rules.js';
import { comparablePath } from '../../util/comparable-path.js';
import { agentPersona } from '../agent-persona.js';
import { agyEndpointOf } from './agy-endpoint.js';
import { startAgyGeminiProxy, type AgyGeminiProxy } from './agy-gemini-proxy.js';
import { agyPermissionDecision, type AgyReaderScope } from './permissions.js';
import { acquireAgySessionRetention, brandAgySessionStore } from '../../util/agy-session-retention.js';
import { classifyDetectError, probeRuntimeVersion } from '../detect-outcome.js';
import { bindVerifiedDetection } from '../../runtime-detection.js';
import { resolveRuntimeCommand, runtimeExecutableFields } from '../runtime-executable.js';
import type { ResolvedBin } from '../codex/resolve-bin.js';
import { AGY_RUNTIME_CAPABILITIES } from './agy-capabilities.js';
import { agyEnvironment, agyNativeHome, agyStoreDir, ensureAgyHome } from './agy-profile.js';
import { AGY_VERSION_POLICY, agyVersionToken } from './agy-version.js';
import { AgyProjection, agyMcpEventIdentities, type AgyTurnOutcome } from './projection.js';
import { resolveAgyBin } from './resolve-bin.js';

/** Upstream's bound: the CLI can read its update state before it prints the version. */
const VERSION_TIMEOUT_MS = 30_000;
const AGY_PROVIDER_ID = 'google';
const AGY_NOT_CONFIGURED = 'agy is installed but not configured: set its home and Gemini key resolver (DaemonConfig.runtimes.agy)';

interface AgyExecution {
  readonly root: string;
  readonly resolveKey: () => Promise<string>;
}

export interface AgyAdapterOptions {
  /**
   * Absolute path of the OS home (`HOME`, `USERPROFILE`) this SDK owns for the
   * agy process and every tool it starts. It must persist across executions:
   * agy keeps its conversations below it, and resume reads them back. It must
   * not be the user's home or anything under the user's `~/.gemini`.
   *
   * `home` and `resolveKey` are set together or not at all. Without them the
   * adapter only detects the installation, in a fresh temporary home it
   * removes after each probe: it offers no selection mode, so the daemon
   * reports agy present and `runtime_not_configured`, and it runs nothing.
   */
  home?: string;
  /** Resolves the Gemini API key in the Host's credential scope just before each authenticated spawn. Set with `home`. */
  resolveKey?: () => Promise<string>;
  /** Model id for every session, set again on each resume. Absent: the CLI default. Requires `home` and `resolveKey`. */
  model?: string;
  /** Absolute product native asset directory; scoped to this adapter. */
  nativeAssetRoot?: string;
  /** The environment agy and its tools get (#1095). Default: the login-shell snapshot. */
  runtimeEnvironment?: RuntimeEnvironmentPolicy;
  /** A complete Host version policy that replaces the descriptor default wholesale (#1103). */
  versionPolicy?: RuntimeVersionPolicy;
  resolveBin?: () => ResolvedBin;
  spawnFn?: typeof nodeSpawn;
  maxRetainedBytes?: number;
  /** Deadline for a cancelled turn to settle before the session fails. Default 1 s. */
  interruptTimeoutMs?: number;
}

const authority = (reason: string) =>
  new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable', reason });
const infrastructure = (reason: string, failure?: TaskFailure) =>
  new RuntimeExecutionFailure({ phase: 'run', retry: 'non-retryable', reason, failure });
/** OAR's own class on a refusal (`input_too_large` past agy's input bound) is structured evidence, so it reaches `task.fail`. */
const refused = (body: AcpControl['response']['body'] | undefined, fallback: string) =>
  infrastructure(body?.reason ?? fallback, body?.failure === undefined ? undefined : { class: runtimeFailureClassOf(body.failure) });

/**
 * The Antigravity CLI over its native ACP
 * (`agy acp --dangerously-skip-permissions --process-per-session`), through
 * the vendored OAR Antigravity profile. The SDK owns the process, the OS home
 * it runs in, the record budget and the permission policy.
 *
 * `agy` is not a frozen wire runtime id, so a task reaches this adapter by the
 * custom-harness identity (`harnessId: 'agy'`).
 */
export class AgyAdapter implements RuntimeAdapter {
  #runtimeReaders?: ReturnType<typeof createRuntimeReaders>;

  private get readers() {
    return this.#runtimeReaders ??= createRuntimeReaders(this, {
      nativeAssetRoot: this.options.nativeAssetRoot,
      spawnFn: this.options.spawnFn,
      command: (env) => resolveRuntimeCommand(this.options.resolveBin, () => resolveAgyBin(env)).bin.command,
      version: agyVersionToken,
      versionRefusal: antigravityVersionRefusal,
      environment: env => ({ env: agyEnvironment(env, this.configured().root) }),
      authenticate: async (env, signal) => {
        await ensureAgyHome(this.configured().root);
        const { env: authenticated, proxy, credentials } = await this.authenticatedEnvironment(env, signal);
        return { env: authenticated, credentials, close: proxy.close };
      },
    });
  }

  listModels(options: RuntimeListModelsOptions = {}): Promise<RuntimeModelCatalog> {
    return this.readers.listModels(options, async (installation, _reader, withAuthentication) => {
      const { antigravityListModels } = await import('#byok-acp-runtime');
      return withAuthentication(reader => antigravityListModels(installation, reader));
    });
  }

  accountUsage(options: RuntimeReadOptions = {}): Promise<RuntimeAccountUsage> {
    return this.readers.accountUsage(options, async (installation, reader) => {
      const { antigravityAccountUsage } = await import('#byok-oar-readers');
      return antigravityAccountUsage(installation, reader);
    });
  }

  /** The owned home and key resolver; absent on a detection-only adapter. */
  private readonly execution: AgyExecution | undefined;
  private readonly options: AgyAdapterOptions;
  private readonly environmentPolicy: RuntimeEnvironmentPolicy;
  private readonly effectiveVersionPolicy: RuntimeVersionPolicy | undefined;
  private readonly interruptTimeoutMs: number;
  private readonly maxRetainedBytes: number;

  get descriptor() {
    return freezeRuntimeAdapterDescriptor({
      id: 'agy',
      ...(this.execution === undefined ? { selectionModes: [] } : { selectionModes: ['byok'] as const, byokProviderId: AGY_PROVIDER_ID }),
      supportsEffort: true,
      requiresMcpToolsetToolObservation: true,
      mcpLoopbackGateway: true,
      platforms: ['darwin', 'linux', 'win32'],
      capabilities: AGY_RUNTIME_CAPABILITIES,
      ...(this.effectiveVersionPolicy === undefined ? {} : { versionPolicy: this.effectiveVersionPolicy }),
    });
  }

  constructor(options: AgyAdapterOptions = {}) {
    if (options.home === undefined && options.resolveKey === undefined) {
      if (options.model !== undefined) throw new TypeError('AgyAdapterOptions.model requires home and resolveKey');
      this.execution = undefined;
    } else {
      if (typeof options.home !== 'string' || !path.isAbsolute(options.home)) throw new TypeError('AgyAdapterOptions.home must be an absolute path');
      const root = path.resolve(options.home);
      const candidate = comparablePath(root);
      const userNative = comparablePath(agyNativeHome(os.homedir()));
      if (candidate === comparablePath(os.homedir()) || candidate === userNative || candidate.startsWith(`${userNative}${path.sep}`))
        throw new TypeError('AgyAdapterOptions.home must not be the user\'s home or ~/.gemini');
      if (typeof options.resolveKey !== 'function') throw new TypeError('AgyAdapterOptions.resolveKey must be a function');
      if (options.model !== undefined && options.model.trim() === '') throw new TypeError('AgyAdapterOptions.model must not be blank');
      this.execution = { root, resolveKey: options.resolveKey };
    }
    this.maxRetainedBytes = resolveMaxRetainedBytes(options.maxRetainedBytes, 'agy');
    this.interruptTimeoutMs = resolveInterruptTimeoutMs(options.interruptTimeoutMs, 'agy');
    this.environmentPolicy = assertRuntimeEnvironmentPolicy(options.runtimeEnvironment, 'AgyAdapterOptions.runtimeEnvironment');
    this.effectiveVersionPolicy = resolveRuntimeVersionPolicy(AGY_VERSION_POLICY, options.versionPolicy);
    this.options = { ...options };
    if (this.execution !== undefined) brandAgySessionStore(this, agyStoreDir(this.execution.root));
  }

  /** The owned home and key resolver, which every read and run needs. */
  private configured(): AgyExecution {
    if (this.execution === undefined) throw new Error(AGY_NOT_CONFIGURED);
    return this.execution;
  }

  runtimeEnvironment(): Promise<RuntimeEnvironment> {
    return buildRuntimeEnvironment(this.environmentPolicy);
  }

  private async authenticatedEnvironment(base: Readonly<NodeJS.ProcessEnv>, signal?: AbortSignal) {
    const { root, resolveKey } = this.configured();
    const apiKey = await resolveRuntimeApiKey('agy', resolveKey, signal);
    const proxy = await startAgyGeminiProxy({ apiKey, environment: base, upstreamOrigin: agyEndpointOf(this) });
    return { env: agyEnvironment(base, root, proxy), proxy, credentials: [apiKey, proxy.token] };
  }

  /**
   * Reads the installation version without resolving credentials. A caller
   * abort rethrows its reason, before the home is written. An `available`
   * observation carries the probed command for this adapter's `prepare()`.
   * A detection-only adapter probes in a fresh temporary home and removes it.
   */
  async detect(signal?: AbortSignal): Promise<RuntimeDetectResult> {
    signal?.throwIfAborted();
    let probeHome: string | undefined;
    try {
      const { env: base } = await this.runtimeEnvironment();
      const resolved = resolveRuntimeCommand(this.options.resolveBin, () => resolveAgyBin(base));
      const command = resolved.bin.command;
      let home = this.execution?.root;
      if (home === undefined) home = probeHome = await mkdtemp(path.join(os.tmpdir(), 'byok-agy-detect-'));
      await ensureAgyHome(home);
      const version = await probeRuntimeVersion(command, VERSION_TIMEOUT_MS, agyEnvironment(base, home), [], signal);
      if (version.kind !== 'available') return version;
      const token = agyVersionToken(version.stdout);
      const floorRefusal = runtimeVersionFloorRefusal(this.effectiveVersionPolicy, token);
      if (floorRefusal !== undefined) return floorRefusal;
      const unsupported = antigravityVersionRefusal(token);
      if (unsupported !== null) return runtimeNativeVersionRefusal(this.effectiveVersionPolicy, unsupported);
      return bindVerifiedDetection(this, {
        kind: 'available' as const,
        sessionCapabilities: (await import('#byok-acp-runtime')).antigravitySessionCapabilities(),
        version: token,
        ...runtimeExecutableFields(resolved, command),
        ...runtimeVersionDetectionFields(this.effectiveVersionPolicy, token),
      }, command);
    } catch (error) {
      signal?.throwIfAborted();
      return classifyDetectError(error);
    } finally {
      if (probeHome !== undefined) await rm(probeHome, { recursive: true, force: true });
    }
  }

  async prepare(input: RuntimeAdapterPrepareInput): Promise<RuntimeAdapterPrepareResult> {
    const { effort, target } = input.offer;
    if (this.execution === undefined) return { kind: 'reject', reason: AGY_NOT_CONFIGURED, retryable: false };
    if (target.lane !== 'harness' || target.harnessId !== 'agy' || target.selection.mode !== 'byok' || target.selection.providerId !== AGY_PROVIDER_ID) {
      return { kind: 'reject', reason: 'agy requires the google BYOK provider', retryable: false };
    }
    const { modelId } = target.selection;
    if (modelId === undefined || modelId.trim() === '') {
      return { kind: 'reject', code: 'invalid_request', reason: 'AGY requires an explicit BYOK model ID', retryable: false };
    }
    input.signal?.throwIfAborted();
    const verified = await verifyAdapterDetection<string>(this, input.detected, () => this.detect(input.signal), 'agy');
    if (!verified.ok) return verified.rejection;
    const { value: command, detected: { version, executableSource, versionVerdict } } = verified;
    return { kind: 'prepared', detected: { version, executableSource, versionVerdict }, operation: {
      acquireSessionLease: (sessionRef) => acquireAgySessionRetention(agyStoreDir(this.configured().root), sessionRef),
      start: (start) => this.start(start, command, modelId, effort),
    } };
  }

  private async start(input: RuntimeOperationStartInput, command: string, model: string | undefined, effort: string | undefined): Promise<Session> {
    if (input.kind !== 'instruction' || typeof input.instruction !== 'string') throw authority('agy requires a resolved instruction');
    const selection = input.manifest.selection;
    if (selection?.mode !== 'byok' || selection.providerId !== AGY_PROVIDER_ID || selection.modelId !== model || input.manifest.effort !== effort) {
      throw authority('agy manifest differs from the admitted provider, model or effort');
    }
    const cwd = input.manifest.cwd;
    if (!cwd) throw authority('agy manifest has no sealed cwd');
    const resume = input.manifest.sessionRef;
    const persona = input.manifest.homeAccess === 'memory-reader'
      ? await agentPersona('agy', input.manifest, { reappliesOnResume: true })
      : undefined;
    const session = new AgySession(input.scratch, this.interruptTimeoutMs, agyMcpEventIdentities(input.mcpToolsetTools), resume, readerScope(input.manifest));
    const acp = await import('#byok-acp-runtime');
    return startSessionWithCleanup(session, async () => {
      await ensureAgyHome(this.configured().root);
      const { env, proxy, credentials } = await this.authenticatedEnvironment({ ...input.env, ...input.scratch.env }, input.signal);
      session.useProxy(proxy);
      if (input.signal?.aborted) throw infrastructure('agy start was aborted');
      const mcpServers = toOarMcpServers(input.mcpServers);
      const redactor = sessionCredentialRedactor({ env, mcpServers });
      for (const value of credentials) redactor.addExplicit(value);
      const spawnAgent = createOwnedLineProcessSpawn({ nativeAssetRoot: this.options.nativeAssetRoot, spawnFn: this.options.spawnFn, label: 'agy acp', stderrRedactor: redactor });
      const raw = await acp.antigravitySession(
        (bin, args, options) => {
          const child = spawnAgent(bin, args, options);
          session.own(child);
          void child.exited.then(() => session.exited(), (error) => session.fail(redactor.redactValue(error)));
          return haltGate(child, () => session.halted !== undefined);
        },
        createOwnedTerminalSpawn({ nativeAssetRoot: this.options.nativeAssetRoot, spawnFn: this.options.spawnFn }),
        { kind: 'available', via: 'executable', command },
        {
          cwd, env, retainedBytes: this.maxRetainedBytes, launchArgs: ['--disable-telemetry'],
          ...(persona === undefined ? {} : { appendSystemPrompt: persona }),
          ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
          ...(mcpServers.length === 0 ? {} : { mcpServers }),
          ...(resume === undefined ? {} : { resume }),
        },
        { credentialsForRedaction: credentials, onReady: id => session.ready(id), onRecord: record => session.record(record), onPermission: request => session.permission(request) },
      );
      session.bind(raw);
      if (input.signal?.aborted) throw infrastructure('agy start was aborted');
      await session.prompt(input.instruction, input.images);
    }, thrown => {
      throw runtimeStartFailure(session.halted ?? thrown, { classify: oarStartClassifier(acp), exitedOnItsOwn: session.exitedOnItsOwn, runtime: 'agy' });
    });
  }
}

function readerScope(manifest: RuntimeOperationManifest): AgyReaderScope | undefined {
  if (manifest.homeAccess !== 'memory-reader') return undefined;
  const home = manifest.lease?.canonicalHome;
  if (!home || !manifest.cwd) throw authority('agy reader requires a sealed home and run directory');
  return { home, run: manifest.cwd };
}

class AgySession extends AcpBaseSession<AgentEvent> {
  private proxy?: AgyGeminiProxy;
  private refused?: { readonly toolCallId: string; readonly reason: string };
  private projection?: AgyProjection;

  constructor(
    scratch: ExecutionScratch,
    interruptMs: number,
    private readonly identities: McpEventIdentities,
    private readonly expectedSessionRef?: string,
    private readonly reader?: AgyReaderScope,
  ) { super('agy', scratch, interruptMs); }

  useProxy(proxy: AgyGeminiProxy): void { this.proxy = proxy; }

  protected override async afterChildDispose(): Promise<void> {
    await this.proxy?.close();
    this.proxy = undefined;
  }

  protected override onCloseReset(): void { this.projection = undefined; }

  ready(id: string): void {
    if (this.expectedSessionRef !== undefined && id !== this.expectedSessionRef) throw authority('agy resume returned a different session id');
    this.sessionRef = id;
    this.projection = new AgyProjection(id, this.identities);
  }

  record(record: AcpRecord): void {
    if (this.halted !== undefined) return;
    try { this.projection?.consume(record, event => this.emit(event), turn => this.turnEnded(turn)); }
    catch (error) { this.fail(error); this.halted = this.failure; throw error; }
  }

  permission(request: AcpPermissionRequest): AcpPermissionResponse {
    const decision = agyPermissionDecision(request, this.reader);
    const option = request.options.find(candidate => candidate.kind === decision);
    const { toolCallId } = request.toolCall;
    if (option === undefined) {
      const reason = `agy offered no ${decision} option`;
      this.refused = { toolCallId, reason };
      throw new Error(reason);
    }
    if (decision === 'reject_once') this.refused = { toolCallId, reason: 'agy ended the turn on a refused write below the Agent home' };
    return { outcome: { outcome: 'selected', optionId: option.optionId } };
  }

  private emit(event: AgentEvent): void {
    if (event.type === 'progress' || (event.type === 'tool_use' && event.toolCallId !== this.refused?.toolCallId)) this.refused = undefined;
    this.queue.push(event);
  }

  private turnEnded(turn: AgyTurnOutcome): void {
    this.active = false;
    const refused = this.refused;
    void this.stopRuntime().then(() => {
      if (turn.kind === 'failed') {
        this.fail(new RuntimeExecutionFailure({
          phase: 'run',
          retry: !turn.fromText && turn.failure === 'rate_limited' ? 'retryable' : 'non-retryable',
          reason: turn.reason,
          failure: !turn.fromText && turn.failure === 'quota' && turn.resetsAt !== undefined
            ? { class: 'quota', resetsAt: turn.resetsAt } : { class: turn.fromText ? 'unknown' : turn.failure },
        }));
      } else if (turn.kind === 'completed' && refused !== undefined) {
        this.fail(this.runError(refused.reason));
      } else {
        this.queue.push({ type: 'turn_end' });
      }
    }, (error: unknown) => this.fail(error)).finally(() => this.turnWaiters.settleAll());
  }

  async prompt(input: string, images?: readonly RuntimeInputImage[]): Promise<void> {
    if (!this.raw) throw infrastructure('agy session is not open');
    this.requireImages(images);
    if (this.active) throw infrastructure('agy turn is already active');
    this.active = true;
    try {
      const result = await this.raw.prompt(input, { images });
      if (result.response.body.kind !== 'accepted') throw refused(result.response.body, 'agy prompt refused');
    } catch (error) {
      this.active = false;
      throw error;
    }
  }
  async followUp(): Promise<void> {
    throw new PolicyUnsupportedError('agy runs one turn per process; a later turn resumes the session');
  }
  async steer(text: string, options?: RuntimeInputOptions): Promise<void> {
    const result = await this.raw?.steer?.(text, options);
    if (result?.response.body.kind !== 'accepted') throw refused(result?.response.body, 'agy steer refused');
  }
  interrupt(): Promise<void> { return this.interruptActive(); }
}
