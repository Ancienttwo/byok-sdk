/**
 * Rules of the bot-turn-outcome.v3 contract that the K7 schema subset cannot
 * express. `validateResultOutcome` runs them after the schema check when the
 * projection names this contract. Only type imports from result-schema, so
 * result-schema can dispatch here without an import cycle.
 */
import type { ResultIssue } from './result-schema.js';
import { isReactionEmoji } from './reaction-emoji.js';
import { checkRoutineSchedule, type RoutineSchedule } from './routine-schedule.js';

export const BOT_TURN_OUTCOME_CONTRACT = 'bot-turn-outcome.v3';
/** Every version of the SDK Bot Turn outcome contract shares this prefix. */
export const BOT_TURN_OUTCOME_CONTRACT_PREFIX = 'bot-turn-outcome.';

/**
 * A result contract id in the SDK's `bot-turn-outcome.` namespace that this build does not implement. A party refuses such
 * an offer before it claims or validates anything: its rules would not run, so the outcome could pass the schema alone.
 * Any other contract id is opaque to the SDK and gets the schema check only.
 */
export function unknownSdkResultContract(contract: string): boolean {
  return contract.startsWith(BOT_TURN_OUTCOME_CONTRACT_PREFIX) && contract !== BOT_TURN_OUTCOME_CONTRACT;
}

const token = (key: string | number): string => String(key).replace(/~/g, '~0').replace(/\//g, '~1');
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function blankText(value: unknown, pointer: string, issues: ResultIssue[]): void {
  if (typeof value === 'string') {
    if (value.trim() === '') issues.push({ pointer, keyword: 'blank-text', message: 'Blank text' });
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => blankText(item, `${pointer}/${index}`, issues));
  } else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      // The Host defines the draft schema; its strings are outside this rule.
      if (key === 'draft' && /^\/confirmable_action\/\d+$/.test(pointer)) continue;
      blankText(child, `${pointer}/${token(key)}`, issues);
    }
  }
}

const items = (value: unknown): [Record<string, unknown>, number][] =>
  Array.isArray(value) ? value.flatMap((item: unknown, index) => isObject(item) ? [[item, index] as [Record<string, unknown>, number]] : []) : [];

/** Each later repeat of a string in `values` (at `pointer/<index><suffix>`) is `keyword`. */
function repeats(values: [unknown, string][], keyword: string, message: string, issues: ResultIssue[]): void {
  const seen = new Set<string>();
  for (const [value, pointer] of values) {
    if (typeof value !== 'string') continue;
    if (seen.has(value)) issues.push({ pointer, keyword, message });
    seen.add(value);
  }
}
const repeatedField = (outcome: Record<string, unknown>, kind: string, field: string, keyword: string, message: string, issues: ResultIssue[]) =>
  repeats(items(outcome[kind]).map(([item, index]) => [item[field], `/${kind}/${index}/${field}`]), keyword, message, issues);
const repeatedMember = (members: unknown, pointer: string, issues: ResultIssue[]) => {
  if (Array.isArray(members)) repeats(members.map((id: unknown, index) => [id, `${pointer}/${index}`]), 'duplicate-member', 'Duplicate member', issues);
};
/** An update item with no field besides its id is `empty-update`. */
function emptyUpdates(outcome: Record<string, unknown>, kind: string, id: string, issues: ResultIssue[]): void {
  for (const [item, index] of items(outcome[kind])) {
    if (Object.keys(item).every(key => key === id)) issues.push({ pointer: `/${kind}/${index}`, keyword: 'empty-update', message: 'An update must change a field' });
  }
}

/**
 * Any JSON value; a part of the wrong shape is skipped. Messages never echo
 * a model-written value. The caller caps the list. Each repeat is reported
 * at the later occurrence.
 * - `blank-text`: a string that is empty after trim(), outside
 *   confirmable_action[*].draft.
 * - `duplicate-option-id`: an option id repeated within ask_user.
 * - `recommended-not-option`: an ask_user single_choice recommended id outside options[].id.
 * - `duplicate-target`: a delegate `to` repeated, this Bot included.
 * - `duplicate-local-id`: a create_bot or open_thread localId repeated.
 * - `duplicate-thread-id`: a threadId repeated within message_thread, resolve_thread, retitle_thread, or retarget_thread.
 * - `duplicate-forward`: a forward_to_thread item that repeats the messageRef and threadId of an earlier one.
 * - `invalid-emoji`: a react emoji that is not one RGI emoji grapheme of at most REACTION_EMOJI_MAX_BYTES UTF-8 bytes.
 * - `duplicate-reaction`: a react item that repeats the messageRef and emoji of an earlier one.
 * - `duplicate-id`: a cancel_routine routineId or cancel_delegation
 *   delegationId repeated.
 * - `duplicate-member`: a member repeated within room_call, or within one
 *   create_room or update_room item.
 * - `admin-not-member`: a create_room admin outside its members.
 * - `empty-update`: an update_routine with neither schedule nor prompt, or an
 *   update_bot or update_room item with no field besides its id.
 * - `schedule-invalid`, `schedule-unreachable`, `schedule-beyond-horizon`,
 *   `tz-invalid`: a create_routine or update_routine schedule that
 *   checkRoutineSchedule refuses, with its code.
 */
export function botTurnOutcomeRuleIssues(outcome: unknown): ResultIssue[] {
  const issues: ResultIssue[] = [];
  blankText(outcome, '', issues);
  if (!isObject(outcome)) return issues;
  if (isObject(outcome.ask_user)) {
    const options = outcome.ask_user.options;
    if (Array.isArray(options)) {
      repeats(options.map((option: unknown, index) => [isObject(option) ? option.id : undefined, `/ask_user/options/${index}/id`]),
        'duplicate-option-id', 'Duplicate option id', issues);
      if (typeof outcome.ask_user.recommended === 'string') {
        const optionIds = new Set(options.flatMap((option: unknown) => (isObject(option) && typeof option.id === 'string' ? [option.id] : [])));
        if (!optionIds.has(outcome.ask_user.recommended)) {
          issues.push({ pointer: '/ask_user/recommended', keyword: 'recommended-not-option', message: 'Recommended must be an option id' });
        }
      }
    }
  }
  repeatedField(outcome, 'delegate', 'to', 'duplicate-target', 'Duplicate delegation target', issues);
  repeatedField(outcome, 'create_bot', 'localId', 'duplicate-local-id', 'Duplicate localId', issues);
  repeatedField(outcome, 'open_thread', 'localId', 'duplicate-local-id', 'Duplicate localId', issues);
  for (const kind of ['message_thread', 'resolve_thread', 'retitle_thread', 'retarget_thread'] as const) {
    repeatedField(outcome, kind, 'threadId', 'duplicate-thread-id', 'Duplicate threadId', issues);
  }
  repeats(items(outcome.forward_to_thread).map(([item, index]) => [
    typeof item.messageRef === 'string' && typeof item.threadId === 'string' ? JSON.stringify([item.messageRef, item.threadId]) : undefined,
    `/forward_to_thread/${index}`]), 'duplicate-forward', 'Duplicate forward', issues);
  for (const [item, index] of items(outcome.react)) {
    if (typeof item.emoji === 'string' && !isReactionEmoji(item.emoji)) {
      issues.push({ pointer: `/react/${index}/emoji`, keyword: 'invalid-emoji', message: 'Reaction must be one RGI emoji grapheme' });
    }
  }
  repeats(items(outcome.react).map(([item, index]) => [
    typeof item.messageRef === 'string' && typeof item.emoji === 'string' ? JSON.stringify([item.messageRef, item.emoji]) : undefined,
    `/react/${index}`]), 'duplicate-reaction', 'Duplicate reaction', issues);
  repeatedField(outcome, 'cancel_routine', 'routineId', 'duplicate-id', 'Duplicate routineId', issues);
  repeatedField(outcome, 'cancel_delegation', 'delegationId', 'duplicate-id', 'Duplicate delegationId', issues);
  if (isObject(outcome.room_call)) repeatedMember(outcome.room_call.members, '/room_call/members', issues);
  for (const kind of ['create_room', 'update_room']) {
    for (const [item, index] of items(outcome[kind])) repeatedMember(item.members, `/${kind}/${index}/members`, issues);
  }
  for (const [item, index] of items(outcome.create_room)) {
    if (typeof item.admin === 'string' && Array.isArray(item.members) && !item.members.includes(item.admin)) {
      issues.push({ pointer: `/create_room/${index}/admin`, keyword: 'admin-not-member', message: 'Admin must be a room member' });
    }
  }
  for (const [item, index] of items(outcome.update_routine)) {
    if (item.schedule === undefined && item.prompt === undefined) {
      issues.push({ pointer: `/update_routine/${index}`, keyword: 'empty-update', message: 'An update must change schedule or prompt' });
    }
  }
  emptyUpdates(outcome, 'update_bot', 'botId', issues);
  emptyUpdates(outcome, 'update_room', 'roomId', issues);
  for (const kind of ['create_routine', 'update_routine']) {
    for (const [item, index] of items(outcome[kind])) {
      if (!isObject(item.schedule)) continue;
      const check = checkRoutineSchedule(item.schedule as unknown as RoutineSchedule);
      if (!check.ok) issues.push({ pointer: `/${kind}/${index}/schedule`, keyword: check.code.replace(/_/g, '-'), message: check.message });
    }
  }
  return issues;
}
