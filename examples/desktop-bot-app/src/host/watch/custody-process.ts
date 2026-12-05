/**
 * The Host's side of the `byok-cloudflare-custody` role (ADR-058 D5, D7): one child per operation, the Host executable
 * re-entered under the role's argv command. The request goes on stdin and holds no secret; the one receipt line on stdout
 * holds none either. The child is the Host's own, so it never outlives the Host.
 */
import { spawn } from 'node:child_process';
import {
  CloudflareCustodyError, type CloudflareCustodyReceipt, type CloudflareCustodyRequest, type CloudflareCustodyResults,
} from '../../watch/custody/protocol.ts';

/** How the Host starts the role: its own executable (and entry, in dev), then the role's argv command. */
export interface CustodyCommand {
  readonly command: string;
  readonly args: readonly string[];
}

/** One custody operation: resolves with the role's result, or rejects with its coded refusal. */
export type AskCustody = <R extends CloudflareCustodyRequest>(request: R) => Promise<CloudflareCustodyResults[R['op']]>;

/** A deploy uploads the template and waits for Cloudflare; past this the operation's outcome is unknown. */
export const CUSTODY_ROLE_DEADLINE_MS = 120_000;
const RECEIPT_MAX_BYTES = 64 * 1024;

export function custodyProcess(command: CustodyCommand, options: { readonly deadlineMs?: number; readonly env?: NodeJS.ProcessEnv } = {}): AskCustody {
  const deadlineMs = options.deadlineMs ?? CUSTODY_ROLE_DEADLINE_MS;
  return request => new Promise((resolve, reject) => {
    const child = spawn(command.command, [...command.args], { stdio: ['pipe', 'pipe', 'inherit'], env: options.env ?? process.env, windowsHide: true });
    let text = '';
    let done = false;
    const finish = (outcome: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      outcome();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new CloudflareCustodyError('custody_timeout',
        `Cloudflare did not answer within ${Math.round(deadlineMs / 1000)} seconds; the ${request.op} may or may not have happened`)));
    }, deadlineMs);
    child.on('error', error => finish(() => reject(new CloudflareCustodyError('custody_exited', `The custody role did not start: ${error.message}`))));
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      text += chunk;
      if (text.length > RECEIPT_MAX_BYTES) {
        child.kill('SIGKILL');
        finish(() => reject(new CloudflareCustodyError('custody_exited', 'The custody role wrote an oversized receipt')));
      }
    });
    child.on('exit', code => finish(() => {
      const line = text.split('\n', 1)[0] ?? '';
      let receipt: CloudflareCustodyReceipt;
      try {
        receipt = JSON.parse(line) as CloudflareCustodyReceipt;
      } catch {
        reject(new CloudflareCustodyError('custody_exited', `The custody role exited with code ${code} and no receipt`));
        return;
      }
      if (receipt.ok !== true) {
        reject(new CloudflareCustodyError(typeof receipt.code === 'string' ? receipt.code : 'custody_failed', String(receipt.message)));
        return;
      }
      if (code !== 0) {
        reject(new CloudflareCustodyError('custody_exited', `The custody role exited with code ${code} after a receipt`));
        return;
      }
      resolve(receipt.result as never);
    }));
    child.stdin!.end(JSON.stringify(request));
  });
}
