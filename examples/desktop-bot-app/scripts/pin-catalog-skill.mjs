#!/usr/bin/env node
/**
 * Prints the pinned file list of one skill folder for `src/host/tools/catalog.ts` (#2896): each file's path inside the
 * folder, its byte size and its sha256, sorted by path. Run it on a checkout of the upstream repository at the commit
 * the catalog pins, then paste the output into the entry's `files`:
 *
 *   git clone https://github.com/anthropics/skills /tmp/skills && git -C /tmp/skills checkout <commit>
 *   node scripts/pin-catalog-skill.mjs /tmp/skills skills/pdf
 *
 * The Host downloads exactly these files and refuses any byte that does not match, so a catalog change is always a
 * reviewed diff of this list.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const [checkout, folder] = process.argv.slice(2);
if (!checkout || !folder) {
  console.error('usage: node scripts/pin-catalog-skill.mjs <checkout> <folder inside it>');
  process.exit(2);
}
const root = path.resolve(checkout, folder);
const files = [];
const visit = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) visit(file);
    else if (entry.isFile()) {
      const bytes = readFileSync(file);
      files.push({
        path: path.relative(root, file).split(path.sep).join('/'),
        bytes: statSync(file).size,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    } else throw new Error(`not a regular file: ${file}`);
  }
};
visit(root);
files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
for (const file of files) console.log(`      { path: '${file.path}', bytes: ${file.bytes}, sha256: '${file.sha256}' },`);
