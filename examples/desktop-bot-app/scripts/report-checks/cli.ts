/**
 * The report-check runner (ADR-056 D14.4) and ADR-068 S0b surface smoke runner. `run.mjs` loads this file.
 *
 * It composes a real Host (`composeHost`: embedded server, daemon, K8, store, the UI toolset and the real runtime
 * adapters) in a new temporary data root, attaches the fixture data toolset, and checks every chosen engine through
 * the Host's own detection. Without --execute it stops there. With --execute it runs every chosen scenario, locale
 * and round as full Turns in new Bots and writes redacted JSON records, per-engine summaries and tools/list bytes
 * to --out.
 *
 * In `--mode surface` (ADR-068 S0b), the S0b stub surface MCP server (`test/s0b/stub-mcp-server.ts`) replaces the
 * legacy widget toolset via `productToolsets`, serving the four catalog-projected tools without strict mode and
 * judging every call solely with `validate-catalog.ts`.
 *
 * The engine runs with the Host's runtime environment: the user's login-shell environment and the engine's own login,
 * as in the app. This runner reads no credential and sets none.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { InMemoryDeviceCredentialBackend } from '@byok-sdk/client/testing';
import manifest from '../../package.json' with { type: 'json' };
import { composeHost, type ComposedHost, type HostCompositionOptions } from '../../src/host/compose.ts';
import { EFFECTS_RUNNER_COMMAND } from '../../src/effects/protocol.ts';
import {
  attachFixtureToolset, CHECK_MODES, ENGINES, failedRunRecord, fixtureMcpToolRules, isCheckMode, isEngine, LOCALES, preflight,
  redactArchive, runScenario, SCENARIOS, SECTION_13_BASELINES, summarizeRuns, summarizeSurfaceRuns,
  surfaceProductToolset, surfaceServerCommand, widgetServerCommand,
  type CheckMode, type EngineId, type Locale, type Preflight, type RunRecord, type SurfaceEngineSummary,
} from './harness.ts';
import { measureToolsList } from './tools-list.ts';
import { offlineFetch } from '../../src/host/effects/fake-tools.ts';

const ALL_ENGINES: readonly EngineId[] = ['claude', 'codex', 'pi'];

const USAGE = `Usage: node scripts/report-checks/run.mjs [--mode <widget|surface>] --engine <claude|codex|pi|all> [options]

Options:
  --mode <widget|surface>     widget (default, D14.4) or surface (ADR-068 S0b 4-tool smoke)
  --engine <id|all>           Repeatable; claude, codex, pi, or all (default all in surface mode)
  --scenario <id>             Repeatable; default every scenario (${SCENARIOS.map(({ id }) => id).join(', ')})
  --locale <en|zh-Hans|all>   Repeatable; default en (widget mode) or en + zh-Hans (surface mode)
  --rounds <n>                Number of rounds per engine (default 1; use --rounds 2 for S0b smoke)
  --execute                   Run the Turns. Without it the runner composes the Host, checks engines and stops.
  --out <dir>                 Where --execute writes redacted records and summaries (required with --execute)
  --turn-timeout-ms <n>       Cancel a Turn after this long (default 900000)
  --label <key=value>         Repeatable; recorded in every record (surface mode sets §13 model labels by default)
  --keep-host                 Keep the temporary Host data root
`;

export class UsageError extends Error {}

export interface CliOptions {
  readonly mode: CheckMode;
  readonly engines: readonly EngineId[];
  readonly scenarios: typeof SCENARIOS;
  readonly locales: readonly Locale[];
  readonly rounds: number;
  readonly execute: boolean;
  readonly out?: string;
  readonly turnTimeoutMs: number;
  readonly labels: Readonly<Record<string, string>>;
  readonly keepHost: boolean;
}

function dedupe<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export function parseCliOptions(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: [...argv], strict: true, allowPositionals: false,
    options: {
      mode: { type: 'string', default: 'widget' },
      engine: { type: 'string', multiple: true },
      scenario: { type: 'string', multiple: true },
      locale: { type: 'string', multiple: true },
      rounds: { type: 'string' },
      execute: { type: 'boolean', default: false },
      out: { type: 'string' },
      'turn-timeout-ms': { type: 'string' },
      label: { type: 'string', multiple: true },
      'keep-host': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) throw new UsageError('');
  const rawMode = values.mode ?? 'widget';
  if (!isCheckMode(rawMode)) throw new UsageError(`--mode must be one of ${CHECK_MODES.join(', ')}`);
  const mode: CheckMode = rawMode;

  const rawEngines = values.engine ?? (mode === 'surface' ? ['all'] : []);
  if (rawEngines.length === 0) throw new UsageError(`--engine must be one of ${Object.keys(ENGINES).join(', ')}, all`);
  const engines = dedupe(rawEngines.flatMap((token): EngineId[] => {
    if (token === 'all') return [...ALL_ENGINES];
    if (!isEngine(token)) throw new UsageError(`--engine must be one of ${Object.keys(ENGINES).join(', ')}, all`);
    return [token];
  }));

  const scenarios = values.scenario === undefined ? SCENARIOS : values.scenario.map(id => {
    const found = SCENARIOS.find(scenario => scenario.id === id);
    if (found === undefined) throw new UsageError(`Unknown scenario ${id}`);
    return found;
  });

  const rawLocales = values.locale ?? (mode === 'surface' ? [...LOCALES] : ['en']);
  const locales = dedupe(rawLocales.flatMap((token): Locale[] => {
    if (token === 'all') return [...LOCALES];
    if (!(LOCALES as readonly string[]).includes(token)) throw new UsageError(`--locale must be one of ${LOCALES.join(', ')}, all`);
    return [token as Locale];
  }));

  const rounds = Number(values.rounds ?? 1);
  if (!Number.isSafeInteger(rounds) || rounds < 1) throw new UsageError('--rounds must be an integer of at least 1');

  const timeout = Number(values['turn-timeout-ms'] ?? 900_000);
  if (!Number.isSafeInteger(timeout) || timeout < 1_000) throw new UsageError('--turn-timeout-ms must be an integer of at least 1000');
  if (values.execute && values.out === undefined) throw new UsageError('--execute needs --out');
  const labels = Object.fromEntries((values.label ?? []).map(label => {
    const at = label.indexOf('=');
    if (at < 1) throw new UsageError('--label takes key=value');
    return [label.slice(0, at), label.slice(at + 1)];
  }));
  return {
    mode, engines, scenarios, locales, rounds, execute: values.execute,
    ...(values.out === undefined ? {} : { out: path.resolve(values.out) }),
    turnTimeoutMs: timeout, labels, keepHost: values['keep-host'],
  };
}

const log = (line: string) => process.stderr.write(`${line}\n`);

function formatSurfaceSummaryLine(summary: SurfaceEngineSummary): string {
  const rate = summary.validationPassRate === null ? 'n/a' : summary.validationPassRate.toFixed(4);
  const firstRate = summary.firstCall.passRate === null ? 'n/a' : `${summary.firstCall.passed}/${summary.firstCall.turnsWithSurfaceCall} (${summary.firstCall.passRate.toFixed(4)})`;
  const versions = summary.engineVersions.length > 0 ? summary.engineVersions.join(',') : 'unknown';
  return `  ${summary.engine} (${summary.model}, v=${versions}): passRate=${rate} vs §13 ${summary.baseline.passRate.toFixed(2)} (${summary.baseline.calls - summary.baseline.failures}/${summary.baseline.calls}) -> ${summary.verdict} | calls=${summary.calls.total} (ok=${summary.calls.ok}, catalogRefusals=${summary.calls.catalogRefusals}, engineErrors=${summary.calls.engineErrors}, excluded=${summary.calls.excludedRefusals}) | firstCall=${firstRate}`;
}

/** Mode-specific `composeHost` options: surface mode replaces widgets, drops effects toolsets, and excludes user Pi extensions. */
export function hostModeOptions(
  mode: CheckMode,
  surfaceStateFile: string,
): Pick<HostCompositionOptions, 'widgetServer' | 'productToolsets' | 'attachEffectsToolsets' | 'piAgentUserContext'> {
  return mode === 'widget'
    ? { widgetServer: widgetServerCommand() }
    : { productToolsets: [surfaceProductToolset(surfaceStateFile)], attachEffectsToolsets: false, piAgentUserContext: 'excluded' };
}

/** Exit codes: 0 done (and all engines PASS in surface mode), 1 a failure or gate FAIL, 2 usage, 3 an engine or login is not ready. */
export async function main(argv: readonly string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseCliOptions(argv);
  } catch (error) {
    if (!(error instanceof UsageError) && !(error instanceof TypeError)) throw error;
    if (error.message !== '') log(error.message);
    log(USAGE);
    return 2;
  }
  // Short and real: the daemon's mutex socket path must fit the platform limit.
  const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'byok-rc-')));
  const surfaceStateFile = path.join(root, 'surface-state.json');
  let host: ComposedHost | undefined;
  try {
    log(`Mode: ${options.mode} | Host data root: ${root}`);
    host = await composeHost({
      productId: 'byok-report-checks', productName: 'BYOK Report Checks', releaseVersion: manifest.version,
      storeDir: path.join(root, 'store'), hostStorageRoot: path.join(root, 'home'),
      // The Host pairs only with its own embedded server; in-memory custody keeps this throwaway enrollment out of the OS store.
      deviceCredentials: new InMemoryDeviceCredentialBackend(),
      ...hostModeOptions(options.mode, surfaceStateFile),
      mcpToolRules: fixtureMcpToolRules,
      effectsToolsFetch: offlineFetch,
      effectsRunner: { command: process.execPath, args: [fileURLToPath(new URL('../../src/host/supervise.ts', import.meta.url)), EFFECTS_RUNNER_COMMAND] },
      onChanged: () => {},
    });
    await host.daemon.whenOpen({ signal: AbortSignal.timeout(60_000) });
    const { handlers } = host.domains;

    const measured = await measureToolsList(options.mode === 'widget' ? widgetServerCommand() : surfaceServerCommand());
    for (const tool of measured.tools) log(`tools/list ${tool.name}: ${tool.toolBytes} bytes (inputSchema ${tool.inputSchemaBytes}, description ${tool.descriptionBytes})`);

    const toolsetsRevision = await attachFixtureToolset(handlers);

    // Preflight every selected engine before any Turn starts; surface mode fails closed on missing or unverified login.
    const preflights: { readonly engine: EngineId; readonly checked: Preflight }[] = [];
    for (const engine of options.engines) {
      const checked = await preflight(handlers, engine, { requireVerifiedAuth: options.mode === 'surface' });
      const runtime = checked.runtime;
      log(`Engine ${engine}: ${runtime?.present ? `present, version ${runtime.version ?? 'unknown'}, verdict ${runtime.verdict ?? 'none'}, login ${runtime.authPresent === undefined ? 'not probed' : runtime.authPresent ? 'present' : 'absent'}` : 'absent'}`);
      for (const note of checked.unverified) log(`Unverified (${engine}): ${note}`);
      preflights.push({ engine, checked });
    }
    const failingPreflights = preflights.filter(({ checked }) => !checked.ok);
    if (failingPreflights.length > 0) {
      for (const { engine, checked } of failingPreflights) {
        for (const problem of checked.problems) log(`Not ready (${engine}): ${problem}`);
      }
      return 3;
    }

    const plan = options.scenarios.flatMap(scenario => options.locales.map(locale => ({ scenario, locale })));
    const turnsPerRoundPerEngine = plan.reduce((sum, { scenario }) => sum + scenario.turns.length, 0);
    const totalTurns = options.engines.length * options.rounds * turnsPerRoundPerEngine;
    const engineList = options.engines.map(e => options.mode === 'surface' ? `${e} (${options.labels.model ?? SECTION_13_BASELINES[e].model})` : e).join(', ');
    log(`Plan: ${options.engines.length} engine(s) [${engineList}] x ${options.rounds} round(s) x ${plan.length} run(s) = ${totalTurns} Turn(s): ${plan.map(({ scenario, locale }) => `${scenario.id}/${locale}`).join(', ')}`);
    if (!options.execute || options.out === undefined) {
      log('Dry plan only: pass --execute --out <dir> to run the Turns. Each Turn makes real model requests on the engine\'s own account.');
      return 0;
    }

    await mkdir(options.out, { recursive: true });
    await writeFile(path.join(options.out, 'tools-list.json'), `${JSON.stringify(redactArchive(measured), null, 2)}\n`);

    const allRuns: RunRecord[] = [];
    const surfaceSummaries: SurfaceEngineSummary[] = [];

    for (const { engine, checked } of preflights) {
      const runtime = checked.runtime;
      const engineLabels = options.mode === 'surface'
        ? { model: SECTION_13_BASELINES[engine].model, ...options.labels }
        : options.labels;
      const engineRuns: RunRecord[] = [];
      let abortedEngine = false;

      for (let round = 1; round <= options.rounds && !abortedEngine; round++) {
        for (const { scenario, locale } of plan) {
          log(`Run ${engine} round ${round}/${options.rounds} ${scenario.id}/${locale}`);
          const runStartedAt = new Date();
          let run: RunRecord;
          try {
            run = await runScenario({
              handlers, daemon: host.daemon, engine, ...(runtime === undefined ? {} : { runtime }), toolsetsRevision, scenario, locale,
              mode: options.mode,
              ...(options.mode === 'surface' || options.rounds > 1 ? { round } : {}),
              ...(options.mode === 'surface' ? { surfaceStateFile } : {}),
              timeoutMs: options.turnTimeoutMs, labels: engineLabels,
              onTurn: turn => {
                if (options.mode === 'surface') {
                  const sc = turn.surfaceCalls ?? [];
                  const okCount = sc.filter(c => c.outcome === 'ok').length;
                  const refCount = sc.filter(c => c.outcome === 'refused').length;
                  const errCount = sc.filter(c => c.outcome === 'error').length;
                  log(`  Turn ${turn.turn}: ${turn.conclusion}${turn.reason === undefined ? '' : ` (${turn.reason})`}, ${turn.mcpCalls.length} MCP call(s), ${sc.length} surface call(s) [ok=${okCount}, refused=${refCount}, error=${errCount}], ${Math.round(turn.elapsedMs / 1000)} s`);
                } else {
                  log(`  Turn ${turn.turn}: ${turn.conclusion}${turn.reason === undefined ? '' : ` (${turn.reason})`}, ${turn.mcpCalls.length} MCP call(s), ${turn.reports.length} report(s), ${turn.refusals.length} refusal(s), ${Math.round(turn.elapsedMs / 1000)} s`);
                }
              },
            });
          } catch (error) {
            run = failedRunRecord({
              engine, ...(runtime === undefined ? {} : { runtime }), scenario, locale, mode: options.mode,
              ...(options.mode === 'surface' || options.rounds > 1 ? { round } : {}),
              labels: engineLabels, startedAt: runStartedAt, error,
            });
            log(`  Run error (${engine} ${scenario.id}/${locale}): ${run.error}`);
          }
          engineRuns.push(run);
          allRuns.push(run);
          const recordFile = options.rounds > 1
            ? `${engine}-r${round}-${scenario.id}-${locale}.json`
            : `${engine}-${scenario.id}-${locale}.json`;
          await writeFile(path.join(options.out, recordFile), `${JSON.stringify(redactArchive(run), null, 2)}\n`);
          const first = run.turns[0];
          if (run.error === undefined && first !== undefined && first.mcpCalls.length === 0 && first.conclusion !== 'replied') {
            log(`The engine ${engine} ended its first Turn without a tool call: ${first.conclusion}${first.reason === undefined ? '' : `: ${first.reason}`}. Check ${ENGINES[engine].credential}.`);
            abortedEngine = true;
            break;
          }
        }
      }

      if (options.mode === 'surface') {
        const summary = redactArchive(summarizeSurfaceRuns(engine, engineRuns, measured));
        surfaceSummaries.push(summary);
        await writeFile(path.join(options.out, `${engine}-summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
        log(formatSurfaceSummaryLine(summary));
      } else {
        const summary = redactArchive(summarizeRuns(engine, engineRuns, measured));
        await writeFile(path.join(options.out, `${engine}-summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
        log(`Summary (${engine}): ${JSON.stringify(summary)}`);
      }
    }

    if (options.mode === 'surface') {
      const overallVerdict = surfaceSummaries.length > 0 && surfaceSummaries.every(s => s.verdict === 'PASS') ? 'PASS' : 'FAIL';
      const combined = redactArchive({
        format: 'byok-surface-smoke-report/v1',
        mode: 'surface',
        rounds: options.rounds,
        overallVerdict,
        engines: surfaceSummaries,
        toolsList: {
          responseBytes: measured.responseBytes,
          tools: Object.fromEntries(measured.tools.map(({ name, toolBytes, inputSchemaBytes, descriptionBytes }) => [name, { toolBytes, inputSchemaBytes, descriptionBytes }])),
        },
      });
      await writeFile(path.join(options.out, 'surface-summary.json'), `${JSON.stringify(combined, null, 2)}\n`);
      log(`Surface smoke overall: ${overallVerdict}`);
      return overallVerdict === 'PASS' ? 0 : 1;
    }

    return allRuns.some(run => run.turns.some(turn => turn.mcpCalls.length > 0)) ? 0 : 1;
  } finally {
    await host?.close();
    if (!options.keepHost) await rm(root, { recursive: true, force: true });
  }
}
