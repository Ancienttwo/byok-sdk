/**
 * The runner's argv dispatch as `src/host/supervise.ts` does it, for tests that drive the real role as a process
 * under Node's type stripping (the whole Host graph does not strip).
 */
import { EFFECTS_RUNNER_COMMAND } from '../../protocol.ts';
import { runEffectsRunner } from '../main.ts';

const [command, ...rest] = process.argv.slice(2);
if (command !== EFFECTS_RUNNER_COMMAND) process.exit(64);
const toolTimeoutMs = process.env.BYOK_TEST_TOOL_TIMEOUT_MS;
const code = await runEffectsRunner(rest, toolTimeoutMs === undefined ? {} : { toolTimeoutMs: Number(toolTimeoutMs) });
process.stdout.write('', () => process.exit(code));
