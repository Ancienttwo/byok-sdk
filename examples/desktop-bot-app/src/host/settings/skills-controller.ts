import { createHash } from 'node:crypto';
import {
  SkillRegistry, SkillRegistryError, SkillRevisionConflictError,
  type Daemon, type SkillEntryStatus, type SkillRegistryErrorCode, type SkillRegistryStatus,
} from '@byok-sdk/client';
import { CONFIGURED_SKILLS_MAX_ITEMS } from '@byok-sdk/protocol';
import { SkillsDamagedError, type SkillsFile, type skillsStore } from './skills-store.ts';

export type SkillsDaemon = Pick<Daemon, 'reloadSkills'> & { status(): Pick<ReturnType<Daemon['status']>, 'skills'> };
type SkillsStore = ReturnType<typeof skillsStore>;

export interface SkillBot {
  readonly id: string;
  readonly name: string;
}

export interface SkillsUsePolicy {
  bots(): readonly (SkillBot & { readonly archived: boolean; readonly skills?: readonly string[] })[];
  active(): readonly { readonly botId: string; readonly skills: readonly string[] }[];
}

export interface BrokenSkill {
  readonly id: string;
  readonly status: 'missing' | 'invalid';
  readonly code: SkillRegistryErrorCode;
  readonly message: string;
}

export interface SkillsLibrary {
  readonly saved: SkillsFile;
  readonly verified: SkillsFile['skills'];
  readonly broken: readonly BrokenSkill[];
}

export interface SkillsLibraryView {
  readonly revision: string;
  readonly skills: readonly ((SkillEntryStatus | BrokenSkill) & {
    readonly source: SkillEntryStatus['source'];
    readonly usedByBots: readonly SkillBot[];
  })[];
}

const revisionConflict = {
  ok: false, code: 'skill_library_revision_conflict', message: 'The skills library changed. Reload it and try again.',
} as const;

type SkillRefusal<Code extends string> = { readonly ok: false; readonly code: Code; readonly message: string };
export type SkillsMutationResult =
  | { readonly ok: true; readonly library: SkillsLibraryView }
  | typeof revisionConflict
  | SkillRefusal<'skill_already_saved' | 'skill_not_saved' | 'skill_library_full' | SkillRegistryErrorCode>
  | (SkillRefusal<'skill_in_use'> & { readonly bots: readonly SkillBot[] });
export type SkillsSelectionRefusal = typeof revisionConflict
  | (SkillRefusal<'skill_not_verified'> & { readonly ids: readonly string[] });

type CheckBotSkills = (ids: readonly string[], expectedRevision?: string) => SkillsSelectionRefusal | undefined;
type InstallOperation = { readonly kind: 'add'; readonly id: string } | { readonly kind: 'remove' | 'reload' };

const probeFailure = {
  invalid_config: 'damaged',
  invalid_skill_id: 'damaged',
  invalid_revision: 'unexpected',
  path_not_absolute: 'damaged',
  path_not_found: 'missing',
  path_unsafe: 'invalid',
  symlink_forbidden: 'invalid',
  hardlink_forbidden: 'invalid',
  unsupported_file_type: 'invalid',
  entry_missing: 'invalid',
  frontmatter_invalid: 'invalid',
  file_count_over_cap: 'invalid',
  file_over_cap: 'invalid',
  pack_over_cap: 'invalid',
  pack_not_installed: 'missing',
  pack_corrupt: 'invalid',
  io_error: 'invalid',
} as const satisfies Record<SkillRegistryErrorCode, 'damaged' | 'missing' | 'invalid' | 'unexpected'>;

class AddSkillError extends Error {
  constructor(readonly code: SkillRegistryErrorCode | 'skill_library_full', message: string) {
    super(message);
  }
}

function probeLibrary(file: string, saved: SkillsFile, dataDir: string, addedId?: string): SkillsLibrary {
  const ids = Object.keys(saved.skills);
  if (ids.length > CONFIGURED_SKILLS_MAX_ITEMS) {
    const detail = `expected at most ${CONFIGURED_SKILLS_MAX_ITEMS} saved skills`;
    if (addedId !== undefined) throw new AddSkillError('skill_library_full', detail);
    throw new SkillsDamagedError(file, detail);
  }
  const verified: [string, SkillEntryStatus['source']][] = [];
  const broken: BrokenSkill[] = [];
  for (const id of ids.sort()) {
    const source = saved.skills[id]!;
    try {
      new SkillRegistry({ [id]: source }, { dataDir });
    } catch (error) {
      if (!(error instanceof SkillRegistryError)) throw error;
      const status = probeFailure[error.code];
      if (status === 'unexpected') throw error;
      if (id === addedId) throw new AddSkillError(error.code, error.message);
      if (status === 'damaged') throw new SkillsDamagedError(file, error.message, error);
      broken.push({ id, status, code: error.code, message: error.message });
      continue;
    }
    verified.push([id, source]);
  }
  return { saved, verified: Object.fromEntries(verified), broken };
}

export async function readSkillsLibrary(store: SkillsStore, dataDir: string): Promise<SkillsLibrary> {
  return probeLibrary(store.file, await store.read(), dataDir);
}

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Serializes library changes and Bot selections that depend on the committed registry. */
export class SkillsController {
  private pending: Promise<void> = Promise.resolve();
  private committedStatus: SkillRegistryStatus;

  constructor(
    private readonly daemon: SkillsDaemon,
    private readonly store: SkillsStore,
    private readonly dataDir: string,
    private readonly policy: SkillsUsePolicy,
    private current: SkillsLibrary,
  ) {
    this.committedStatus = daemon.status().skills;
  }

  /** Use the supplied check to admit a selection and persist the Bot under the same lock. */
  exclusive<T>(run: (check: CheckBotSkills) => T | Promise<T>): Promise<T> {
    const result = this.pending.then(() => run(this.selectionRefusal));
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  list(): Promise<SkillsLibraryView> {
    return this.exclusive(() => this.view());
  }

  checkBotSkills(ids: readonly string[], expectedRevision?: string): Promise<SkillsSelectionRefusal | undefined> {
    return this.exclusive(check => check(ids, expectedRevision));
  }

  add({ id, path, expectedRevision }: { id: string; path: string; expectedRevision: string }): Promise<SkillsMutationResult> {
    return this.exclusive(() => {
      const sdkRevision = this.daemon.status().skills.revision;
      if (this.hasConflict(expectedRevision, sdkRevision)) return revisionConflict;
      if (Object.hasOwn(this.current.saved.skills, id)) {
        return { ok: false, code: 'skill_already_saved', message: `Skill ${JSON.stringify(id)} is already saved` };
      }
      const skills = { ...this.current.saved.skills, [id]: { path } };
      return this.install({ schemaVersion: 1, skills }, sdkRevision, { kind: 'add', id });
    });
  }

  remove({ id, expectedRevision }: { id: string; expectedRevision: string }): Promise<SkillsMutationResult> {
    return this.exclusive(() => {
      const sdkRevision = this.daemon.status().skills.revision;
      if (this.hasConflict(expectedRevision, sdkRevision)) return revisionConflict;
      if (!Object.hasOwn(this.current.saved.skills, id)) {
        return { ok: false, code: 'skill_not_saved', message: `Skill ${JSON.stringify(id)} is not saved` };
      }
      const skills = { ...this.current.saved.skills };
      delete skills[id];
      return this.install({ schemaVersion: 1, skills }, sdkRevision, { kind: 'remove' });
    });
  }

  reload(): Promise<SkillsMutationResult> {
    return this.exclusive(async () => {
      const next = await this.store.read();
      const sdkRevision = this.daemon.status().skills.revision;
      return this.install(next, sdkRevision, { kind: 'reload' });
    });
  }

  private revision(): string {
    const { saved, broken } = this.current;
    const sources = Object.keys(saved.skills).sort().map(id => [id, saved.skills[id]]);
    const snapshot = JSON.stringify([this.committedStatus.revision, sources, broken]);
    return `sha256:${createHash('sha256').update(snapshot).digest('hex')}`;
  }

  private hasConflict(expectedRevision: string | undefined, sdkRevision: string): boolean {
    return sdkRevision !== this.committedStatus.revision
      || (expectedRevision !== undefined && expectedRevision !== this.revision());
  }

  private selectionRefusal: CheckBotSkills = (ids, expectedRevision) => {
    if (this.hasConflict(expectedRevision, this.daemon.status().skills.revision)) return revisionConflict;
    const unavailable = ids.filter(id => !Object.hasOwn(this.current.verified, id));
    if (unavailable.length === 0) return undefined;
    return { ok: false, code: 'skill_not_verified', ids: unavailable, message: 'The selected skills must verify.' };
  };

  private usersOfRemovedSkills(next: SkillsFile): SkillBot[] {
    const removed = new Set(Object.keys(this.current.saved.skills).filter(id => !Object.hasOwn(next.skills, id)));
    if (removed.size === 0) return [];
    const bots = this.policy.bots();
    const usesRemoved = (ids: readonly string[]) => ids.some(id => removed.has(id));
    const users = new Set(bots.filter(bot => !bot.archived && usesRemoved(bot.skills ?? [])).map(bot => bot.id));
    for (const { botId, skills } of this.policy.active()) {
      if (usesRemoved(skills)) users.add(botId);
    }
    const names = new Map(bots.map(({ id, name }) => [id, name]));
    return [...users].map(id => ({ id, name: names.get(id) ?? id }));
  }

  private view(): SkillsLibraryView {
    const bots = this.policy.bots().filter(bot => !bot.archived);
    const entries = new Map<string, SkillEntryStatus | BrokenSkill>();
    for (const entry of [...this.committedStatus.skills, ...this.current.broken]) entries.set(entry.id, entry);
    const { skills } = this.current.saved;
    return {
      revision: this.revision(),
      skills: Object.keys(skills).sort().map(id => ({
        ...entries.get(id)!,
        source: skills[id]!,
        usedByBots: bots.filter(bot => bot.skills?.includes(id)).map(({ id, name }) => ({ id, name })),
      })),
    };
  }

  private async install(next: SkillsFile, sdkRevision: string, operation: InstallOperation): Promise<SkillsMutationResult> {
    let candidate: SkillsLibrary;
    try {
      candidate = probeLibrary(this.store.file, next, this.dataDir, operation.kind === 'add' ? operation.id : undefined);
    } catch (error) {
      if (error instanceof AddSkillError) return { ok: false, code: error.code, message: error.message };
      throw error;
    }

    const bots = this.usersOfRemovedSkills(next);
    if (bots.length > 0) {
      return { ok: false, code: 'skill_in_use', bots, message: `Skills are in use by ${bots.map(bot => bot.name).join(', ')}` };
    }

    let receipt: ReturnType<SkillsDaemon['reloadSkills']>;
    try {
      receipt = this.daemon.reloadSkills(candidate.verified, sdkRevision);
    } catch (error) {
      if (error instanceof SkillRevisionConflictError) return revisionConflict;
      throw error;
    }
    if (operation.kind !== 'reload') {
      try {
        await this.store.write(next);
      } catch (writeError) {
        try {
          this.daemon.reloadSkills(this.current.verified, receipt.revision);
        } catch (rollbackError) {
          throw new AggregateError([writeError, rollbackError],
            `Skills library write failed: ${errorMessage(writeError)}. Rollback failed: ${errorMessage(rollbackError)}`);
        }
        throw writeError;
      }
    }
    this.current = candidate;
    this.committedStatus = receipt;
    return { ok: true, library: this.view() };
  }
}
