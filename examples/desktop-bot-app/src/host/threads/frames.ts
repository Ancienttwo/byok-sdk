/**
 * K8's length-framed blocks (`frame` in bot-collaboration): `--- <label> (<n> bytes) ---`, one canonical metadata line,
 * the body of exactly n UTF-8 bytes, and `--- end <label> ---`. The Host reads them back only to show a request in plain
 * words; the model sees the request as K8 wrote it.
 */
export interface Frame {
  readonly label: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly body: string;
  /** The byte offset just past the end line. */
  readonly end: number;
}

const HEADER = /^--- ([^\n]+?) \((\d+) bytes\) ---\n/;

/** The block that starts at byte `at` of `bytes`, or undefined when no whole block starts there. */
export function frameAt(bytes: Buffer, at: number): Frame | undefined {
  const header = HEADER.exec(bytes.subarray(at).toString('utf8'));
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
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  cursor = newline + 1;
  const body = bytes.subarray(cursor, cursor + Number(size)).toString('utf8');
  cursor += Number(size);
  const footer = `\n--- end ${label} ---`;
  if (bytes.subarray(cursor, cursor + Buffer.byteLength(footer)).toString('utf8') !== footer) return undefined;
  return { label, meta: meta as Record<string, unknown>, body, end: cursor + Buffer.byteLength(footer) };
}

/** Every block of a request made only of blocks joined by one newline, or undefined when anything else is in it. */
export function frames(request: string): Frame[] | undefined {
  const bytes = Buffer.from(request, 'utf8');
  const result: Frame[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (result.length > 0) {
      if (bytes[at] !== 0x0a) return undefined;
      at += 1;
    }
    const block = frameAt(bytes, at);
    if (block === undefined) return undefined;
    result.push(block);
    at = block.end;
  }
  return result.length > 0 ? result : undefined;
}
