import { cleanup, resource, signal } from "nsh";
import { Speech, type SpeechErrorCode, type SpeechSession } from "nsh-extra";

/**
 * Voice input for the message box (ADR-0074): the system's own recognizer (Apple's dictation engine on macOS, Windows'
 * speech recognition) through NSH's `Speech`. This is the one module that touches `Speech`.
 *
 * A session writes what the person says into the draft as it is recognized, after the text that was there when it
 * started. It never sends: the person looks at the text and sends it. "Done" lets the recognizer finish the last words;
 * "Cancel" (or Escape) puts the draft back as it was. Typing during a session ends it and keeps the field as it is.
 */

/** Why a session could not listen or ended without words, in the terms the message box explains it in. */
export type VoiceProblem = "permission" | "noSpeech" | "noMicrophone" | "network" | "language" | "unavailable";

const PROBLEMS: Readonly<Record<SpeechErrorCode, VoiceProblem>> = {
  "not-allowed": "permission",
  "no-speech": "noSpeech",
  "audio-capture": "noMicrophone",
  network: "network",
  "language-not-supported": "language",
  unavailable: "unavailable",
  failed: "unavailable",
};

/** Whether this computer recognizes speech (a recognizer, and on Windows a dictation language and a microphone). */
let availability: Promise<boolean> | undefined;
const recognizes = (): Promise<boolean> => (availability ??= Speech.available());

/** Text that ends in a space or in CJK writing takes the transcript as is; Latin text gets a space before it. */
const joiner = (before: string): string => (before === "" || /[\s　-鿿＀-￯]$/u.test(before) ? "" : " ");

export interface VoiceDraft {
  read(): string;
  write(text: string): void;
}

export interface VoiceInput {
  /** The mic button shows: this computer can recognize speech. */
  readonly available: () => boolean;
  /** A session runs: from the press until its end. */
  readonly listening: () => boolean;
  /** Whole seconds since the recognizer started listening. */
  readonly seconds: () => number;
  /** Why the last session failed, until the next one starts or the person dismisses it. */
  readonly problem: () => VoiceProblem | null;
  start(): void;
  /** Stops listening; the recognizer finishes the words it heard. */
  finish(): void;
  /** Ends the session and puts the draft back as it was before it. */
  cancel(): void;
  /** The person typed: end the session and keep the field as it is. */
  release(): void;
  dismissProblem(): void;
}

export function createVoiceInput(draft: VoiceDraft): VoiceInput {
  const available = resource(recognizes);
  const listening = signal(false);
  const seconds = signal(0);
  const problem = signal<VoiceProblem | null>(null);
  let session: SpeechSession | undefined;
  /** The draft the running session started from: what Cancel puts back. */
  let startedFrom = "";
  let ticker: ReturnType<typeof setInterval> | undefined;

  const stopTicker = () => {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
  };
  /** Forgets the running session: its later events change nothing. */
  const drop = () => {
    session = undefined;
    stopTicker();
    listening.set(false);
  };

  const start = () => {
    if (session !== undefined) return;
    const before = draft.read();
    startedFrom = before;
    const lead = before + joiner(before);
    problem.set(null);
    seconds.set(0);
    let current: SpeechSession;
    try {
      current = Speech.start();
    } catch {
      problem.set("unavailable");
      return;
    }
    session = current;
    listening.set(true);
    current.on("start", () => {
      if (session !== current) return;
      const started = Date.now();
      ticker = setInterval(() => seconds.set(Math.floor((Date.now() - started) / 1000)), 1000);
    });
    current.on("result", ({ text }) => {
      if (session === current) draft.write(lead + text);
    });
    current.on("end", ({ text, error }) => {
      if (session !== current) return;
      drop();
      if (error === null || error === undefined) return;
      problem.set(PROBLEMS[error]);
      if (text === "") draft.write(before);
    });
  };

  /** Ends the running session at once; its last words are dropped. */
  const abort = () => {
    const current = session;
    if (current === undefined) return;
    drop();
    current.abort();
  };
  cleanup(abort);

  return {
    available: () => available() === true,
    listening,
    seconds,
    problem,
    start,
    finish: () => session?.stop(),
    cancel: () => {
      if (session === undefined) return;
      abort();
      draft.write(startedFrom);
    },
    release: abort,
    dismissProblem: () => problem.set(null),
  };
}
