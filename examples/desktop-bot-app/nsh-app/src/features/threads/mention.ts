/** A thread the composer can `@`: one of the Bot's other open threads, by its shown name. */
export interface MentionTarget {
  readonly threadId: string;
  readonly name: string;
}

/** The longest query an `@` takes: K8's limit of a thread title (ADR-057, `THREAD_TITLE_MAX_LENGTH`). */
const QUERY_MAX = 80;

/**
 * The `@` query the text ends with (DESIGN.md §25): the last `@` at the start of a word (the text's start, or after a
 * space or an opening bracket), followed by up to 80 characters on the same line. Titles hold spaces, so the query
 * may too; `null` when the text ends with no such `@`. `start` is the position of the `@`.
 */
export function threadQuery(text: string): { readonly start: number; readonly query: string } | null {
  const start = text.lastIndexOf("@");
  if (start === -1) return null;
  if (start > 0 && !/\s|[(（]/u.test(text[start - 1]!)) return null;
  const query = text.slice(start + 1);
  if (query.length > QUERY_MAX || /[\r\n]/u.test(query)) return null;
  return { start, query };
}

/**
 * The targets a query names, case ignored: names that start with it first, then names that contain it, each in the
 * order given (the Host's, most recent first). An empty query names every target.
 */
export function matchThreads(targets: readonly MentionTarget[], query: string): MentionTarget[] {
  const needle = query.toLocaleLowerCase();
  const starts: MentionTarget[] = [];
  const contains: MentionTarget[] = [];
  for (const target of targets) {
    const name = target.name.toLocaleLowerCase();
    if (name.startsWith(needle)) starts.push(target);
    else if (name.includes(needle)) contains.push(target);
  }
  return [...starts, ...contains];
}
