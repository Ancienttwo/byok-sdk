/** A room member as the composer names it. */
export interface RoomMember {
  readonly id: string;
  readonly name: string;
}

/** The words that address every member: `@all`, and its translations. */
const ALL_WORDS = ["all", "所有人", "全部"];

/**
 * The members a room post addresses (#2713): `@all` (or `@所有人`) addresses every member; `@<name>` addresses the
 * member of that name, the longest name first so `@Ann Lee` is not read as `@Ann`. Names match without case. A post
 * that names nobody is background: the Bots see it, and none is asked to reply.
 */
export function roomMentions(text: string, members: readonly RoomMember[]): string[] | "all" {
  const lower = text.toLocaleLowerCase();
  const byLength = [...members].sort((a, b) => b.name.length - a.name.length);
  const named = new Set<string>();
  for (let at = lower.indexOf("@"); at !== -1; at = lower.indexOf("@", at + 1)) {
    if (at > 0 && !/\s|[(（,，]/u.test(lower[at - 1]!)) continue;
    const rest = lower.slice(at + 1);
    if (ALL_WORDS.some((word) => startsWord(rest, word))) return "all";
    const member = byLength.find((candidate) => candidate.name !== "" && startsWord(rest, candidate.name.toLocaleLowerCase()));
    if (member !== undefined) named.add(member.id);
  }
  return members.filter((member) => named.has(member.id)).map((member) => member.id);
}

/** `rest` starts with `word`, and the word ends there (a space, punctuation, or the end). */
function startsWord(rest: string, word: string): boolean {
  if (!rest.startsWith(word)) return false;
  const next = rest[word.length];
  return next === undefined || !/[\p{L}\p{N}_-]/u.test(next);
}

/** The text with `@name ` appended, for a member chip: on a new word, without doubling a trailing space. */
export function withMention(text: string, name: string): string {
  const lead = text === "" || /\s$/u.test(text) ? text : `${text} `;
  return `${lead}@${name} `;
}
