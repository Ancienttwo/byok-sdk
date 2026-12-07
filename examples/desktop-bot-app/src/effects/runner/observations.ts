/**
 * Text bounding and element-label extraction for the effects runner (ADR-058 D1, D3).
 * External page and accessibility content is bounded on UTF-8 code-point boundaries and inspected only to describe
 * targeted elements for high-risk confirmation prompts.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** `text` cut to at most `maxBytes` of UTF-8 on a code-point boundary. */
export function truncateUtf8(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let end = Math.max(0, maxBytes);
  // Step back over continuation bytes (10xxxxxx) so the cut never splits a code point.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: decoder.decode(bytes.subarray(0, end)), truncated: true };
}

/** Matches `- role "name" ... [..., ref=e12]` lines in an agent-browser snapshot. */
const SNAPSHOT_NODE_LINE = /^\s*-\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/;
const QUOTED_SEGMENT = /"(?:[^"\\]|\\.)*"/g;
const REF_ATTR = /ref=([^\s,\]]+)(?=[\],])/g;

/** Extracts `{ role, name }` for a ref selector (`@e5` or `e5`) from the latest browser snapshot, if shown. */
export function findBrowserSnapshotTarget(
  snapshot: string,
  selector: string,
): { readonly role: string; readonly name?: string } | undefined {
  const ref = selector.startsWith('@') ? selector.slice(1) : selector;
  if (!/^e[1-9][0-9]{0,8}$/.test(ref)) return undefined;
  for (const line of snapshot.split('\n')) {
    const match = SNAPSHOT_NODE_LINE.exec(line);
    if (!match) continue;
    const [, role, rawName, rest] = match;
    const unquotedRest = (rest ?? '').replace(QUOTED_SEGMENT, '');
    for (const [, found] of unquotedRest.matchAll(REF_ATTR)) {
      if (found === ref) {
        const name = rawName === undefined ? undefined : rawName.replace(/\\(.)/g, '$1').trim();
        return { role: role!, ...(name ? { name } : {}) };
      }
    }
  }
  return undefined;
}
