import { canonical } from '@byok-sdk/server/execution-core/canonical';

/** Bound of one canonical metadata line in the Request section, asserted when the line is built. */
export const REPLY_META_MAX_BYTES = 2048;
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');
/** One length-framed block of raw UTF-8: a header with the body size, one canonical metadata line, the body and an end line. */
export function frame(label: string, meta: Record<string, unknown>, body: string): string {
  const line = canonical(meta);
  if (bytes(line) > REPLY_META_MAX_BYTES) throw new Error(`Delegation metadata exceeds ${REPLY_META_MAX_BYTES} bytes`);
  return `--- ${label} (${bytes(body)} bytes) ---\n${line}\n${body}\n--- end ${label} ---`;
}

export interface FrameBlock {
  readonly label: string;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly body: string;
}

const FRAME_HEADER = /^--- ([^\n]+?) \((\d+) bytes\) ---\n/;

/** Parses a request built exclusively from {@link frame} blocks joined by single newlines, or undefined otherwise. */
export function readFrames(request: string): FrameBlock[] | undefined {
  const buf = Buffer.from(request, 'utf8');
  const blocks: FrameBlock[] = [];
  let at = 0;
  while (at < buf.length) {
    if (blocks.length > 0) {
      if (buf[at] !== 0x0a) return undefined;
      at += 1;
    }
    const header = FRAME_HEADER.exec(buf.subarray(at).toString('utf8'));
    if (!header) return undefined;
    const [line, label, sizeText] = header as unknown as [string, string, string];
    const size = Number(sizeText);
    let cursor = at + Buffer.byteLength(line, 'utf8');
    const newline = buf.indexOf(0x0a, cursor);
    if (newline < 0) return undefined;
    let meta: unknown;
    try {
      meta = JSON.parse(buf.subarray(cursor, newline).toString('utf8'));
    } catch {
      return undefined;
    }
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
    cursor = newline + 1;
    if (cursor + size > buf.length) return undefined;
    const body = buf.subarray(cursor, cursor + size).toString('utf8');
    cursor += size;
    const footer = `\n--- end ${label} ---`;
    const footerBytes = Buffer.byteLength(footer, 'utf8');
    if (buf.subarray(cursor, cursor + footerBytes).toString('utf8') !== footer) return undefined;
    blocks.push({ label, meta: meta as Record<string, unknown>, body });
    at = cursor + footerBytes;
  }
  return blocks.length > 0 ? blocks : undefined;
}
