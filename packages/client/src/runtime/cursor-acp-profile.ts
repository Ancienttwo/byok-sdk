import { RequestError } from '@agentclientprotocol/sdk';
import { ModelConfirmationError, acpReportedModel, acpSession, asRecord, type AcpSessionProfile, type StartAcpSession } from './acp-vendor.js';

export const CURSOR_ACP_ARGS = ['--force', 'acp'] as const;
export const CURSOR_ACP_CLIENT_META = Object.freeze({ parameterizedModelPicker: true });
export const CURSOR_BLOCKED_INTERACTION_METHODS = ['cursor/create_plan', 'cursor/ask_question'] as const;
const BLOCKED_INTERACTION_METHODS = new Set<string>(CURSOR_BLOCKED_INTERACTION_METHODS);
export const CURSOR_NEGATIVE_EXTENSION_REPLY = Object.freeze({
  code: -32_601,
  message: 'Method not found',
});

const cursorProfile: AcpSessionProfile = {
  args: CURSOR_ACP_ARGS,
  capabilities: { queue: { durable: false }, attribution: 'opaque' },
  requestTimeoutMs: 30_000,
  terminalCapability: false,
  extensionNotifications: CURSOR_BLOCKED_INTERACTION_METHODS,
  clientCapabilitiesMeta: () => CURSOR_ACP_CLIENT_META,
  // ACP startup discovers existing CLI login. Sending authenticate can start browser login.
  // Blocking plan/question requests are intercepted and refused in cursorSession so they enter the record stream;
  // other Cursor vendor requests remain unregistered and get method-not-found from the protocol SDK.
  modelViaConfigOption: true,
  async configureModel({ options, setModel, setEffort }) {
    const response = options.model === undefined ? undefined : await setModel(options.model);
    if (options.model !== undefined) {
      const reported = acpReportedModel(response ?? null);
      if (reported !== options.model) {
        throw new ModelConfirmationError('Cursor ACP returned a different model', { requested: options.model, reported });
      }
    }
    if (options.effort !== undefined) await setEffort(options.effort, response);
    return response;
  },
};

const start = acpSession(cursorProfile);

type StartArgs = Parameters<StartAcpSession>;

function interceptBlockedExtensionRequest(line: string): { readonly reply: string; readonly notification: string } | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return undefined; }
  const frame = asRecord(parsed);
  if (frame === null || typeof frame.method !== 'string' || !BLOCKED_INTERACTION_METHODS.has(frame.method)) return undefined;
  if (!Object.hasOwn(frame, 'id') || frame.id === undefined) return undefined;
  const params = asRecord(frame.params) ?? {};
  return {
    reply: `${JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: CURSOR_NEGATIVE_EXTENSION_REPLY })}\n`,
    notification: JSON.stringify({ jsonrpc: '2.0', method: frame.method, params }),
  };
}

/** Cursor runs shell tools itself. A reverse terminal request cannot start a Host process. */
export function cursorSession(spawn: StartArgs[0], installation: StartArgs[2], options: StartArgs[3], hooks?: StartArgs[4]): ReturnType<StartAcpSession> {
  const wrappedSpawn: StartArgs[0] = (command, args, spawnOptions) => {
    const child = spawn(command, args, spawnOptions);
    return {
      ...child,
      onLine(handler) {
        child.onLine((line) => {
          const intercepted = interceptBlockedExtensionRequest(line);
          if (intercepted === undefined) {
            handler(line);
            return;
          }
          handler(intercepted.notification);
          try {
            void child.writeAcknowledged(intercepted.reply).catch(() => {});
          } catch {
            // Child may already be closed/unwritable when a trailing line drains.
          }
        });
      },
    };
  };
  return start(wrappedSpawn, () => { throw RequestError.methodNotFound('terminal/create'); }, installation, options, hooks);
}
