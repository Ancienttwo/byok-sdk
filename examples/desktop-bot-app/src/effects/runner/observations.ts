/**
 * Observation bookkeeping of the effects runner (ADR-058 D2, D5): ids, the UTF-8 bounds on the text a run returns, and
 * which refs the model was shown. A ref is usable only when it appeared in the bounded text the model received, so the
 * refs are read from that text, never from the backend's full response.
 */
import { randomBytes } from 'node:crypto';
import { OBSERVATION_RUN_MAX_BYTES, OBSERVATION_STEP_MAX_BYTES } from '../protocol.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** `obs-` and 16 hex digits: unguessable, so a draft cannot name a future observation. */
export function newObservationId(): string {
  return `obs-${randomBytes(8).toString('hex')}`;
}

/** `text` cut to at most `maxBytes` of UTF-8 on a code point boundary. */
export function truncateUtf8(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let end = Math.max(0, maxBytes);
  // Step back over continuation bytes (10xxxxxx) so the cut never splits a code point.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: decoder.decode(bytes.subarray(0, end)), truncated: true };
}

/** The per-run budget of observation text: each step gets at most its own cap of what is left. */
export class ObservationBudget {
  #left = OBSERVATION_RUN_MAX_BYTES;

  take(text: string): { readonly text: string; readonly truncated: boolean } {
    const bounded = truncateUtf8(text, Math.min(OBSERVATION_STEP_MAX_BYTES, this.#left));
    this.#left -= encoder.encode(bounded.text).length;
    return bounded;
  }
}

/**
 * The refs a bounded observation shows, written `ref=<ref>` inside a bracketed attribute list (`[ref=e3]`,
 * `[checked=false, ref=e2]`). The closing `]` or `,` is required, so a ref cut by truncation (`e1` of `e12`) is not read.
 */
export function visibleRefs(text: string): ReadonlySet<string> {
  const refs = new Set<string>();
  for (const match of text.matchAll(/ref=([^\s,\]]+)(?=[\],])/g)) refs.add(match[1]!);
  return refs;
}
