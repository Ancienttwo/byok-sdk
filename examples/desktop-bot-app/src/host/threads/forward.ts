/**
 * The parts of a forward Turn's request (ADR-057 D4b). K8 writes the quoted message and the optional note each as one
 * length-framed block (`forwardRequest`): `--- <label> (<n> bytes) ---`, one canonical metadata line, the body of exactly
 * n UTF-8 bytes, and `--- end <label> ---`. The Host reads the blocks back only to show them; the model sees the request
 * as K8 wrote it.
 */
export interface ForwardParts {
  readonly text: string;
  readonly author: 'owner' | 'bot';
  readonly note?: string;
}

const HEADER = /^--- (forwarded message|forward note) \((\d+) bytes\) ---\n/;

function block(bytes: Buffer, at: number): { label: string; author: string; body: string; end: number } | undefined {
  const rest = bytes.subarray(at).toString('utf8');
  const header = HEADER.exec(rest);
  if (!header) return undefined;
  const [line, label, size] = header as unknown as [string, string, string];
  let cursor = at + Buffer.byteLength(line);
  const newline = bytes.indexOf(0x0a, cursor);
  if (newline < 0) return undefined;
  let meta: unknown;
  try {
    meta = JSON.parse(bytes.subarray(cursor, newline).toString('utf8'));
  } catch {
    return undefined;
  }
  cursor = newline + 1;
  const body = bytes.subarray(cursor, cursor + Number(size)).toString('utf8');
  cursor += Number(size);
  const footer = `\n--- end ${label} ---`;
  if (bytes.subarray(cursor, cursor + Buffer.byteLength(footer)).toString('utf8') !== footer) return undefined;
  const author = (meta as { author?: unknown } | null)?.author;
  return typeof author === 'string' ? { label, author, body, end: cursor + Buffer.byteLength(footer) } : undefined;
}

/** The quoted message and note of a forward request, or undefined when the request is not in K8's forward form. */
export function forwardParts(request: string): ForwardParts | undefined {
  const bytes = Buffer.from(request, 'utf8');
  const message = block(bytes, 0);
  if (message?.label !== 'forwarded message' || (message.author !== 'owner' && message.author !== 'bot')) return undefined;
  if (message.end === bytes.length) return { text: message.body, author: message.author };
  if (bytes[message.end] !== 0x0a) return undefined;
  const note = block(bytes, message.end + 1);
  if (note?.label !== 'forward note' || note.end !== bytes.length) return undefined;
  return { text: message.body, author: message.author, note: note.body };
}
