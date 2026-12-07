/**
 * Reads named regular files out of an npm package tarball (`.tgz`): ustar headers, with pax `path` records and GNU long
 * names. Only the files asked for are kept; links, directories and every other entry are skipped, so nothing in the
 * archive decides where a byte lands on disk.
 */
import { gunzipSync } from 'node:zlib';

const BLOCK = 512;

function text(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

function octal(block: Buffer, start: number, length: number): number {
  const value = text(block, start, length).trim();
  if (!/^[0-7]*$/.test(value)) throw new Error('The package archive has a damaged entry size');
  return value === '' ? 0 : Number.parseInt(value, 8);
}

/** `path` of a pax extended header, when it has one. */
function paxPath(body: Buffer): string | undefined {
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(body.subarray(offset, space).toString('utf8'), 10);
    if (!Number.isSafeInteger(length) || length <= 0) break;
    const record = body.subarray(space + 1, offset + length - 1).toString('utf8');
    const equals = record.indexOf('=');
    if (equals !== -1 && record.slice(0, equals) === 'path') return record.slice(equals + 1);
    offset += length;
  }
  return undefined;
}

/** The contents of each wanted path found in the gzipped tarball, by path. Paths missing from it are absent. */
export function readTarballFiles(tgz: Uint8Array, wanted: ReadonlySet<string>): Map<string, Buffer> {
  const tar = gunzipSync(tgz);
  const found = new Map<string, Buffer>();
  let offset = 0;
  let nextName: string | undefined;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every(byte => byte === 0)) break;
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const prefix = text(header, 257, 6) === 'ustar' ? text(header, 345, 155) : '';
    const name = nextName ?? (prefix === '' ? text(header, 0, 100) : `${prefix}/${text(header, 0, 100)}`);
    const start = offset + BLOCK;
    const body = tar.subarray(start, start + size);
    if (body.length !== size) throw new Error('The package archive ends inside an entry');
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
    if (type === 'x') {
      nextName = paxPath(body) ?? nextName;
      continue;
    }
    if (type === 'L') {
      nextName = text(body, 0, body.length);
      continue;
    }
    nextName = undefined;
    if ((type === '0' || type === '\0') && wanted.has(name)) found.set(name, Buffer.from(body));
  }
  return found;
}
