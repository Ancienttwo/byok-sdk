import assert from 'node:assert/strict';
import { closeSync, openSync, readSync } from 'node:fs';

const ELF_HEADER_SIZE = 64;
const PROGRAM_HEADER_SIZE = 56;
const SECTION_HEADER_SIZE = 64;
const ET_EXEC = 2;
const ET_DYN = 3;
const EM_X86_64 = 62;
const PT_LOAD = 1;
const PT_DYNAMIC = 2;
const PT_INTERP = 3;
const PF_X = 1;
const SHT_PROGBITS = 1;
const SHF_EXECINSTR = 4n;
const METADATA_SECTIONS = ['.digest_md5', '.sha256_sig', '.sig_key'];

function fileRange(bytes, offset, size, label) {
  assert.ok(offset <= bytes.length && size <= bytes.length - offset, `AppImage runtime ${label} is out of bounds`);
  return [offset, offset + size];
}

function table(bytes, offset, count, stride, label) {
  const range = fileRange(bytes, offset, count * stride, label);
  const entries = Array.from({ length: count }, (_, index) => bytes.subarray(offset + index * stride, offset + (index + 1) * stride));
  return { range, entries };
}

function sectionRange(bytes, header, name) {
  return fileRange(bytes, Number(header.readBigUInt64LE(24)), Number(header.readBigUInt64LE(32)), name);
}

function digestSection(bytes, sections, namesIndex, protectedRanges) {
  if (sections.length === 0) return undefined;
  assert.ok(namesIndex > 0 && namesIndex < sections.length, 'AppImage runtime has no ELF section name table');
  const namesRange = sectionRange(bytes, sections[namesIndex], 'section name table');
  const names = bytes.subarray(...namesRange);
  const ranges = new Map();
  for (const section of sections) {
    const nameOffset = section.readUInt32LE(0);
    const end = names.indexOf(0, nameOffset);
    assert.ok(end >= nameOffset, 'AppImage runtime has an invalid ELF section name');
    const name = names.toString('utf8', nameOffset, end);
    if (!METADATA_SECTIONS.includes(name)) continue;
    const [start, stop] = sectionRange(bytes, section, name);
    assert.equal(section.readUInt32LE(4), SHT_PROGBITS, `AppImage runtime ${name} must be a data section`);
    const blocked = [...ranges.values()];
    if (name === '.digest_md5') {
      assert.ok((section.readBigUInt64LE(8) & SHF_EXECINSTR) === 0n, 'AppImage runtime .digest_md5 must be non-executable');
      assert.equal(stop - start, 16, 'AppImage runtime .digest_md5 must be 16 bytes');
      blocked.push(...protectedRanges, namesRange);
    }
    assert.ok(!ranges.has(name) && !blocked.some(([from, to]) => start < to && from < stop),
      `AppImage runtime ${name} overlaps ELF headers, executable or loader data, or another metadata section`);
    ranges.set(name, [start, stop]);
  }
  return ranges.get('.digest_md5');
}

/** Read the executable identity and digest range from the same bytes that will be embedded. */
export function appImageRuntimeLayout(bytes) {
  assert.ok(bytes.length >= ELF_HEADER_SIZE && bytes.subarray(0, 7).equals(Buffer.from([127, 69, 76, 70, 2, 1, 1])),
    'AppImage runtime must be a little-endian ELF64 executable');
  assert.ok(bytes.subarray(8, 11).equals(Buffer.from([65, 73, 2])), 'AppImage runtime must carry the Type 2 marker');
  assert.equal(bytes.readUInt16LE(18), EM_X86_64, 'AppImage runtime must target x86-64 (EM_X86_64)');
  const type = bytes.readUInt16LE(16);
  assert.ok(type === ET_EXEC || type === ET_DYN, 'AppImage runtime must be an ELF executable');
  assert.equal(bytes.readUInt16LE(52), ELF_HEADER_SIZE, 'AppImage runtime has an invalid ELF64 header size');
  assert.equal(bytes.readUInt16LE(54), PROGRAM_HEADER_SIZE, 'AppImage runtime has an invalid program header size');
  const programs = table(bytes, Number(bytes.readBigUInt64LE(32)), bytes.readUInt16LE(56), PROGRAM_HEADER_SIZE, 'program headers');
  const sections = table(bytes, Number(bytes.readBigUInt64LE(40)), bytes.readUInt16LE(60), SECTION_HEADER_SIZE, 'section headers');
  if (sections.entries.length > 0) assert.equal(bytes.readUInt16LE(58), SECTION_HEADER_SIZE, 'AppImage runtime has an invalid section header size');

  const segmentRange = header => fileRange(bytes, Number(header.readBigUInt64LE(8)), Number(header.readBigUInt64LE(32)), 'segment');
  const interp = programs.entries.filter(header => header.readUInt32LE(0) === PT_INTERP);
  assert.equal(interp.length, 1, 'AppImage runtime needs exactly one PT_INTERP');
  const interpreterRange = segmentRange(interp[0]);
  const loader = bytes.subarray(...interpreterRange);
  assert.ok(loader[0] === 47 && loader.indexOf(0) === loader.length - 1, 'AppImage runtime has an invalid ELF interpreter');
  assert.ok(programs.entries.some(header => header.readUInt32LE(0) === PT_LOAD), 'AppImage runtime needs a load segment');
  const dynamic = programs.entries.filter(header => header.readUInt32LE(0) === PT_DYNAMIC);
  assert.equal(dynamic.length, 1, 'AppImage runtime needs exactly one PT_DYNAMIC');
  const executable = programs.entries.filter(header => (header.readUInt32LE(4) & PF_X) !== 0).map(segmentRange);
  const protectedRanges = [[0, ELF_HEADER_SIZE], programs.range, sections.range, interpreterRange, segmentRange(dynamic[0]), ...executable];
  const digestRange = digestSection(bytes, sections.entries, bytes.readUInt16LE(62), protectedRanges);
  return { pie: type === ET_DYN, digestRange };
}

export function verifyAppImagePrefix(file, bytes, digestRange) {
  const fd = openSync(file, 'r');
  try {
    const prefix = Buffer.alloc(bytes.length);
    assert.equal(readSync(fd, prefix, 0, prefix.length, 0), bytes.length, 'Finished AppImage has a truncated runtime prefix');
    // appimagetool stamps the reserved checksum after copying the runtime. Its current checksum
    // implementation reads uninitialized bytes, so only the validated 16-byte field may differ.
    const [start, end] = digestRange ?? [prefix.length, prefix.length];
    assert.ok(bytes.subarray(0, start).equals(prefix.subarray(0, start)) && bytes.subarray(end).equals(prefix.subarray(end)),
      'Finished AppImage runtime prefix differs from the audited runtime');
  } finally {
    closeSync(fd);
  }
}
