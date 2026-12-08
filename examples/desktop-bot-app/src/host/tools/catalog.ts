import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EMAIL_REPLY, MEETING_MINUTES, WEEKLY_REPORT, XIAOHONGSHU_WRITING } from './catalog-skills.ts';
import { missingFor, type CatalogNeeds, type NeedsCheck } from './needs.ts';
import type { CatalogCategory, CatalogEntryView, CatalogProgram, CatalogPublisher } from './types.ts';

/**
 * The Tools catalog (#2896, owner 2026-12-08: "我们自己维护一份目录"): the 精选 / 新上架 shelves of Settings › Tools.
 * This file is its single source; a change to it is a reviewed diff. No usage counts are shown, because none are known.
 *
 * An entry is a skill from one of two places:
 * - `github`: an open-source skill folder pinned to one commit, every file by size and sha256
 *   (`scripts/pin-catalog-skill.mjs` prints the list). The Host downloads exactly these files and refuses any other byte.
 * - `bundled`: a skill this app writes itself (`catalog-skills.ts`), shipped inside the Host.
 *
 * Only skills that need no key, no sign-in and no extra program are listed: the SDK's user toolsets cannot take a key
 * yet, and the app does not install runtimes for a tool. Every skill must fit the SDK's skill pack rules (64 files,
 * 1 MiB, plain file names), which today leaves out Anthropic's Excel, Word and PowerPoint skills.
 */
export interface CatalogFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export type CatalogSource =
  | { readonly kind: 'github'; readonly repo: string; readonly commit: string; readonly folder: string; readonly files: readonly CatalogFile[] }
  | { readonly kind: 'bundled'; readonly files: Readonly<Record<string, string>> };

export interface CatalogEntry {
  readonly id: string;
  readonly category: CatalogCategory;
  readonly publisher: CatalogPublisher;
  readonly verified: boolean;
  readonly featured: boolean;
  readonly addedOn: string;
  readonly source: CatalogSource;
  /** What the skill runs on this computer beyond its own files; checked before it shows as addable. */
  readonly needs?: CatalogNeeds;
}

/** anthropics/skills, Apache-2.0 per skill (each folder below carries its LICENSE.txt). */
const ANTHROPIC_SKILLS = { kind: 'github', repo: 'anthropics/skills', commit: 'c82f95bc9d46711013adb11f692bcd915f559ce0' } as const;

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: 'pdf', category: 'docs', publisher: 'anthropic', verified: true, featured: true, addedOn: '2026-12-08',
    // SKILL.md reads and merges with pypdf and pulls tables with pdfplumber.
    needs: { python: [{ module: 'pypdf', package: 'pypdf' }, { module: 'pdfplumber', package: 'pdfplumber' }] },
    source: {
      ...ANTHROPIC_SKILLS,
      folder: 'skills/pdf',
      files: [
        { path: 'FORMS.md', bytes: 11857, sha256: 'd5df5757e23634cd8a1a37e092af6c3b3b63afb3fd3ce86337fce9017cc3ee9f' },
        { path: 'LICENSE.txt', bytes: 11357, sha256: '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd' },
        { path: 'REFERENCE.md', bytes: 16724, sha256: '07af9a8f59e77e88fe9b238a403348244f38a4771c54911c412716d8f88f0ea9' },
        { path: 'SKILL.md', bytes: 8058, sha256: 'd1c7caf5f35eb7d37877dd7fc33a095037be2b34fb5d2f7f4d43bde3165bb4ee' },
        { path: 'scripts/check_bounding_boxes.py', bytes: 2774, sha256: '0ced522402dd7b3c82a0be9518cf4e485fa9cc0467d7beab6ddb04cb36fcc3e1' },
        { path: 'scripts/check_fillable_fields.py', bytes: 268, sha256: '1fe10b9980a5493c9bbec8c20630c603eaa475b45403751c08f26738736647b8' },
        { path: 'scripts/convert_pdf_to_images.py', bytes: 1008, sha256: '7f58e292a67e18a8ff000d30bad2469389546731f7e8a698cc1d0aed001ea15d' },
        { path: 'scripts/create_validation_image.py', bytes: 1258, sha256: '8fa9fd7962c9f940045b81cf6b991e7c1057c1838e3f9cc6d305007a222ffebf' },
        { path: 'scripts/extract_form_field_info.py', bytes: 4300, sha256: 'bb235b36f497bbb1c7c6821cecf527bbba7213520de11219da99f7b13a38c109' },
        { path: 'scripts/extract_form_structure.py', bytes: 3945, sha256: '6814e3fe8f78c2b16d766c132b5a727ff7a31b71d76a7d46bd6e40fe50bc97c5' },
        { path: 'scripts/fill_fillable_fields.py', bytes: 3819, sha256: 'd140872c2e92e41b1e05370ae8d270c5b7f5ebdf55d9905f03bc974a9c708ff5' },
        { path: 'scripts/fill_pdf_form_with_annotations.py', bytes: 3235, sha256: '8a56e063a49ed53c0b0e1d312ecf8023af76816ed139486ec3b539873de202fd' },
      ],
    },
  },
  {
    id: 'xiaohongshu-writing', category: 'writing', publisher: 'app', verified: true, featured: true, addedOn: '2026-12-08',
    source: { kind: 'bundled', files: { 'SKILL.md': XIAOHONGSHU_WRITING } },
  },
  {
    id: 'weekly-report', category: 'writing', publisher: 'app', verified: true, featured: true, addedOn: '2026-12-08',
    source: { kind: 'bundled', files: { 'SKILL.md': WEEKLY_REPORT } },
  },
  {
    id: 'meeting-minutes', category: 'docs', publisher: 'app', verified: true, featured: false, addedOn: '2026-12-08',
    source: { kind: 'bundled', files: { 'SKILL.md': MEETING_MINUTES } },
  },
  {
    id: 'email-reply', category: 'calendar', publisher: 'app', verified: true, featured: false, addedOn: '2026-12-08',
    source: { kind: 'bundled', files: { 'SKILL.md': EMAIL_REPLY } },
  },
  {
    id: 'theme-factory', category: 'design', publisher: 'anthropic', verified: true, featured: false, addedOn: '2026-12-08',
    source: {
      ...ANTHROPIC_SKILLS,
      folder: 'skills/theme-factory',
      files: [
        { path: 'LICENSE.txt', bytes: 11345, sha256: 'bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362' },
        { path: 'SKILL.md', bytes: 3124, sha256: 'c35893e221e28895c52143cc11bf30e41a44817796b39d4b15727dadc9796552' },
        { path: 'theme-showcase.pdf', bytes: 124310, sha256: '3e126eca9fe99088051f7cb984c97cedb31c7d9e09ce0ba5d61bd01e70a0d253' },
        { path: 'themes/arctic-frost.md', bytes: 544, sha256: '868a75a8fb5b2a61d0f0ab87c437fe632d3cbab6371c418f06aa2816ac109ae0' },
        { path: 'themes/botanical-garden.md', bytes: 519, sha256: '222cb8e7496abc9b75b29453c809fb9839e7e4b01fa45deecdd896b38d087765' },
        { path: 'themes/desert-rose.md', bytes: 496, sha256: 'bd065b8629be3b64655183927e248e3d892a27b8d184b009cfba89c96102744f' },
        { path: 'themes/forest-canopy.md', bytes: 506, sha256: 'ecb722efa24688e808b5bf323c334ca2349e989cfddd72ce8400ce5d4c4bd3e7' },
        { path: 'themes/golden-hour.md', bytes: 528, sha256: '3444a00df971d3c2f06b665e21a2e9eb5d7d7d6f6281f2758773b8345776a139' },
        { path: 'themes/midnight-galaxy.md', bytes: 513, sha256: '0e134c4c0324df41e34ac314269aa6829cd378cf3c304b31858d0cd158d2f944' },
        { path: 'themes/modern-minimalist.md', bytes: 549, sha256: 'b8bc572b75948d4df69c401af703b9262ed6820a3ceb270da30a529e92763614' },
        { path: 'themes/ocean-depths.md', bytes: 555, sha256: 'a7ad8eec85341dbfcb2665da827a4b6a4baee08ab3335ac02421f18e6b46b2e2' },
        { path: 'themes/sunset-boulevard.md', bytes: 558, sha256: '658af11ab04be4923692571081ffb42a428141ae537703117b9236d9f8ee22a3' },
        { path: 'themes/tech-innovation.md', bytes: 547, sha256: '183648163026dd5eeba3df5effa335b55ba333c3ee1fe215278605e55f40a52a' },
      ],
    },
  },
];

const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Why adding a catalog entry stopped before the skill library saw it. */
export class CatalogInstallError extends Error {
  constructor(readonly code: 'catalog_download_failed' | 'catalog_content_mismatch', message: string) {
    super(message);
    this.name = 'CatalogInstallError';
  }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The folder's content identity: every file's path and hash, so a new pin lands in a new folder. */
function revisionOf(entry: CatalogEntry): string {
  const files = entry.source.kind === 'github'
    ? entry.source.files.map(file => `${file.path}\0${file.sha256}`)
    : Object.entries(entry.source.files).map(([file, text]) => `${file}\0${sha256(Buffer.from(text, 'utf8'))}`);
  return sha256(Buffer.from(files.sort().join('\n'), 'utf8')).slice(0, 16);
}

/** `<root>/<id>`: every revision of an entry lives below it, so a library skill there came from this entry. */
export function catalogEntryRoot(root: string, entry: CatalogEntry): string {
  return path.join(root, entry.id);
}

/** Where an entry's current revision lives once added. */
export function catalogEntryFolder(root: string, entry: CatalogEntry): string {
  return path.join(catalogEntryRoot(root, entry), revisionOf(entry));
}

async function exists(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

async function download(fetchImpl: typeof fetch, url: string, file: CatalogFile, signal?: AbortSignal): Promise<Buffer> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    response = await fetchImpl(url, { signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]), redirect: 'follow' });
  } catch (error) {
    throw new CatalogInstallError('catalog_download_failed', `Could not download ${file.path}: ${(error as Error).message}`);
  }
  if (!response.ok) throw new CatalogInstallError('catalog_download_failed', `Could not download ${file.path}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256) {
    throw new CatalogInstallError('catalog_content_mismatch', `${file.path} is not the file the catalog pins`);
  }
  return bytes;
}

/**
 * Puts an entry's skill folder on disk and returns it: an existing folder of the same revision is reused, otherwise
 * every file is fetched (or taken from the Host) and checked first, written to a fresh folder, then renamed into place,
 * so the library never sees a half-written skill.
 */
export async function materializeCatalogEntry(root: string, entry: CatalogEntry, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const folder = catalogEntryFolder(root, entry);
  if (await exists(folder)) return folder;
  const contents = new Map<string, Buffer>();
  if (entry.source.kind === 'github') {
    const { repo, commit, folder: inside } = entry.source;
    for (const file of entry.source.files) {
      contents.set(file.path, await download(fetchImpl, `https://raw.githubusercontent.com/${repo}/${commit}/${inside}/${file.path}`, file, signal));
    }
  } else {
    for (const [file, text] of Object.entries(entry.source.files)) contents.set(file, Buffer.from(text, 'utf8'));
  }
  const parent = catalogEntryRoot(root, entry);
  const staging = path.join(parent, `.staging-${randomUUID()}`);
  try {
    for (const [file, bytes] of contents) {
      const target = path.join(staging, ...file.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { mode: 0o644 });
    }
    signal?.throwIfAborted();
    await rename(staging, folder);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    if (await exists(folder)) return folder;
    throw error;
  }
  return folder;
}

/** Every program and Python module the catalog's entries need, for one check of this computer. */
function allNeeds(entries: readonly CatalogEntry[]): { programs: CatalogProgram[]; modules: string[] } {
  const programs = new Set<CatalogProgram>();
  const modules = new Set<string>();
  for (const entry of entries) {
    for (const program of entry.needs?.programs ?? []) programs.add(program);
    for (const python of entry.needs?.python ?? []) {
      programs.add('python3');
      modules.add(python.module);
    }
  }
  return { programs: [...programs], modules: [...modules] };
}

/**
 * The renderer's view of each entry, given the folders the skill library holds and this computer's programs.
 * A registered skill can need a program again if that program is uninstalled.
 */
export async function catalogView(root: string, skillPaths: ReadonlySet<string>, check: NeedsCheck, entries = CATALOG): Promise<CatalogEntryView[]> {
  const wanted = allNeeds(entries);
  const found = await check(wanted.programs, wanted.modules);
  return entries.map((entry) => {
    const added = catalogEntryIsAdded(root, entry, skillPaths);
    const missing = missingFor(entry.needs, found);
    return {
      id: entry.id,
      kind: 'skill',
      category: entry.category,
      publisher: entry.publisher,
      verified: entry.verified,
      featured: entry.featured,
      addedOn: entry.addedOn,
      status: missing.length > 0 ? 'needs_program' : added ? 'added' : 'addable',
      missing,
    };
  });
}

export function catalogEntryIsAdded(root: string, entry: CatalogEntry, skillPaths: ReadonlySet<string>): boolean {
  const prefix = catalogEntryRoot(root, entry) + path.sep;
  return [...skillPaths].some(folder => folder.startsWith(prefix));
}
