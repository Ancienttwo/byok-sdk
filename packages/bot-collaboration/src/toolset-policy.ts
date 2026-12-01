import { CONFIGURED_TOOLSETS_MAX_ITEMS, ToolsetIdSchema } from '@byok-sdk/protocol';

/** Host declaration, not a proof about the tools' behavior. Never accept model annotations here. */
export function ownReadOnlyToolsets(ids: readonly string[] = []): readonly string[] {
  if (!Array.isArray(ids)) throw new Error('readOnlyToolsets must be an array of logical toolset IDs');
  // A Host can admit all its configured toolsets and one reserved toolset.
  if (ids.length > CONFIGURED_TOOLSETS_MAX_ITEMS + 1 || new Set(ids).size !== ids.length) throw new Error('Invalid read-only toolset policy');
  for (const id of ids) ToolsetIdSchema.parse(id);
  return Object.freeze([...ids]);
}
