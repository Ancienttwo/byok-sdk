export const CURSOR_BLOCKED_INTERACTION_METHODS = ['cursor/create_plan', 'cursor/ask_question'] as const;

export type CursorBlockedInteractionMethod = (typeof CURSOR_BLOCKED_INTERACTION_METHODS)[number];

const BLOCKED_INTERACTION_METHODS = new Set<string>(CURSOR_BLOCKED_INTERACTION_METHODS);

export function isCursorBlockedInteractionMethod(method: unknown): method is CursorBlockedInteractionMethod {
  return typeof method === 'string' && BLOCKED_INTERACTION_METHODS.has(method);
}
