# CHANGELOG fragments

Each PR writes its CHANGELOG entries in a file of its own, so merging one PR
never makes another conflict on `CHANGELOG.md`:
`docs/changelog.d/<name>.<category>.md`.

- `<name>` is the issue number of the change, or a lowercase slug when it has
  none (`[a-z0-9][a-z0-9-]*`).
- `<category>` is one of `breaking`, `added`, `changed`, `fixed`, `removed`.
- The file holds one or more `- ` entry lines and no other text, in the
  CHANGELOG's style: `- **Fixed (client, #2917).** …`.
- A link to Host steps points at the next-release file, as
  `docs/releases/next/<name>.md#<anchor>`; the release rewrites it.

`CHANGELOG.md` has no `Unreleased` section. The release preparation runs
`node scripts/release/check-upgrade-manifest.mjs --assemble <x.y.z> --date <YYYY-MM-DD>`,
which writes the release section from these files and deletes them. This file stays,
so git keeps the directory. See [docs/releases/README.md](../releases/README.md#next-release-files).
