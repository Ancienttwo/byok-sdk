import { errorText } from "../../statusCopy.ts";
import { signal } from "nsh";
import { toBridgeCallError, type BridgeCallError } from "../../bridge.ts";

export interface Command {
  readonly busy: () => boolean;
  readonly error: () => string | null;
  /** Runs one bridge command; true once it succeeded. Its failure shows through `error`, never dropped. */
  readonly run: (command: () => Promise<unknown>) => Promise<boolean>;
}

/**
 * The busy and failure state of one control's bridge commands (`useCommand` of the Electron renderer). `describe` says a
 * failure in words; the bridge error's code by default (a thread command passes `threadErrorText`).
 */
export function createCommand(describe: (error: BridgeCallError) => string = (error) => errorText(error.code)): Command {
  const busy = signal(false);
  const error = signal<BridgeCallError | null>(null);
  return {
    busy: () => busy(),
    error: () => {
      const failure = error();
      return failure === null ? null : describe(failure);
    },
    run: async (command) => {
      busy.set(true);
      error.set(null);
      try {
        await command();
        return true;
      } catch (cause) {
        error.set(toBridgeCallError(cause));
        return false;
      } finally {
        busy.set(false);
      }
    },
  };
}
