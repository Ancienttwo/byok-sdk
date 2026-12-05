import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const LC_UUID = 0x1b;
const LC_UUID_SIZE = 24;
const MACHO_HEADER_64_SIZE = 32;
const FAT_HEADER_SIZE = 8;
const FAT_ARCH_SIZE = 20;
const UUID_DOMAIN_TAG = 'byok-macho-lc-uuid.v1';

function validateIdentity({ bundleId, executableName }) {
  if (typeof bundleId !== 'string' || bundleId.trim().length === 0) {
    throw new Error('Mach-O LC_UUID derivation requires a non-empty bundleId');
  }
  if (typeof executableName !== 'string' || executableName.trim().length === 0) {
    throw new Error('Mach-O LC_UUID derivation requires a non-empty executableName');
  }
}

function asBuffer(image) {
  if (Buffer.isBuffer(image)) return image;
  if (image instanceof Uint8Array) return Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  throw new Error('Mach-O image must be a Buffer or Uint8Array');
}

function formatUuid(bytes) {
  const hex = bytes.toString('hex').toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function locateThin64UuidSlice(buf, sliceOffset, sliceSize) {
  if (sliceSize < MACHO_HEADER_64_SIZE || sliceOffset + sliceSize > buf.length) {
    throw new Error('Truncated 64-bit Mach-O header');
  }
  const magic = buf.readUInt32LE(sliceOffset);
  if (magic !== MH_MAGIC_64) {
    throw new Error(`Unsupported Mach-O slice magic: 0x${magic.toString(16)}`);
  }
  const cpuType = buf.readInt32LE(sliceOffset + 4);
  const cpuSubtype = buf.readInt32LE(sliceOffset + 8);
  const ncmds = buf.readUInt32LE(sliceOffset + 16);
  const sizeofcmds = buf.readUInt32LE(sliceOffset + 20);
  const commandsStart = sliceOffset + MACHO_HEADER_64_SIZE;
  const commandsEnd = commandsStart + sizeofcmds;
  if (commandsEnd > sliceOffset + sliceSize) {
    throw new Error('Mach-O load commands exceed image bounds');
  }

  let cmdOffset = commandsStart;
  let uuidOffset = -1;
  for (let i = 0; i < ncmds; i++) {
    if (cmdOffset + 8 > commandsEnd) {
      throw new Error('Truncated Mach-O load command header');
    }
    const cmd = buf.readUInt32LE(cmdOffset);
    const cmdsize = buf.readUInt32LE(cmdOffset + 4);
    if (cmdsize < 8 || cmdOffset + cmdsize > commandsEnd) {
      throw new Error(`Invalid Mach-O load command size: ${cmdsize}`);
    }
    if (cmd === LC_UUID) {
      if (cmdsize !== LC_UUID_SIZE) {
        throw new Error(`Invalid LC_UUID load command size: ${cmdsize}`);
      }
      if (uuidOffset !== -1) {
        throw new Error('Mach-O slice contains multiple LC_UUID load commands');
      }
      uuidOffset = cmdOffset + 8;
    }
    cmdOffset += cmdsize;
  }

  if (uuidOffset === -1) {
    throw new Error('Mach-O slice is missing LC_UUID load command');
  }
  return { cpuType, cpuSubtype, uuidOffset };
}

function locateMachoUuidSlices(buf) {
  if (buf.length < 4) {
    throw new Error('Truncated Mach-O image');
  }
  if (buf.readUInt32LE(0) === MH_MAGIC_64) {
    return [locateThin64UuidSlice(buf, 0, buf.length)];
  }
  if (buf.readUInt32BE(0) === FAT_MAGIC) {
    if (buf.length < FAT_HEADER_SIZE) {
      throw new Error('Truncated fat Mach-O header');
    }
    const nfatArch = buf.readUInt32BE(4);
    if (nfatArch === 0) {
      throw new Error('Fat Mach-O header declares zero architectures');
    }
    const tableEnd = FAT_HEADER_SIZE + nfatArch * FAT_ARCH_SIZE;
    if (tableEnd > buf.length) {
      throw new Error('Truncated fat Mach-O architecture table');
    }

    const slices = [];
    const ranges = [];
    for (let i = 0; i < nfatArch; i++) {
      const entryOffset = FAT_HEADER_SIZE + i * FAT_ARCH_SIZE;
      const fatCpuType = buf.readInt32BE(entryOffset);
      const offset = buf.readUInt32BE(entryOffset + 8);
      const size = buf.readUInt32BE(entryOffset + 12);
      if (offset < tableEnd || size < MACHO_HEADER_64_SIZE || offset + size > buf.length) {
        throw new Error(`Fat Mach-O slice ${i} is out of bounds`);
      }
      if (ranges.some(([start, end]) => offset < end && start < offset + size)) {
        throw new Error(`Fat Mach-O slice ${i} overlaps another slice`);
      }
      ranges.push([offset, offset + size]);
      const slice = locateThin64UuidSlice(buf, offset, size);
      if (slice.cpuType !== fatCpuType) {
        throw new Error(`Fat Mach-O slice ${i} cpuType mismatch: fat=${fatCpuType}, thin=${slice.cpuType}`);
      }
      slices.push(slice);
    }
    return slices;
  }

  throw new Error(
    `Unsupported Mach-O magic: LE=0x${buf.readUInt32LE(0).toString(16)}, BE=0x${buf.readUInt32BE(0).toString(16)}`,
  );
}

/** Derives a deterministic RFC 4122 v5 UUID from bundle identity, executable name, and Mach-O CPU tuple (TN3179). */
export function deriveDeterministicMachoUuid({ bundleId, executableName, cpuType, cpuSubtype }) {
  validateIdentity({ bundleId, executableName });
  if (!Number.isInteger(cpuType) || !Number.isInteger(cpuSubtype)) {
    throw new Error('Mach-O LC_UUID derivation requires integer cpuType and cpuSubtype');
  }
  const digest = createHash('sha256')
    .update(`${UUID_DOMAIN_TAG}\0${bundleId}\0${executableName}\0${cpuType}:${cpuSubtype}`, 'utf8')
    .digest();
  const uuid = Buffer.from(digest.subarray(0, 16));
  uuid[6] = (uuid[6] & 0x0f) | 0x50;
  uuid[8] = (uuid[8] & 0x3f) | 0x80;
  return uuid;
}

/** Reads every Mach-O slice's LC_UUID from a thin 64-bit or universal fat Mach-O image. */
export function readMachoLcUuids(image) {
  const buf = asBuffer(image);
  return locateMachoUuidSlices(buf).map(({ cpuType, cpuSubtype, uuidOffset }) => ({
    cpuType,
    cpuSubtype,
    uuid: formatUuid(buf.subarray(uuidOffset, uuidOffset + 16)),
  }));
}

/** Returns a copy of a thin 64-bit or universal fat Mach-O image with deterministic LC_UUID values per slice. */
export function rewriteMachoLcUuid(image, { bundleId, executableName }) {
  validateIdentity({ bundleId, executableName });
  const out = Buffer.from(asBuffer(image));
  for (const { cpuType, cpuSubtype, uuidOffset } of locateMachoUuidSlices(out)) {
    deriveDeterministicMachoUuid({ bundleId, executableName, cpuType, cpuSubtype }).copy(out, uuidOffset);
  }
  return out;
}

/** Atomically rewrites a Mach-O file's LC_UUID load commands in place while preserving file permissions. */
export function rewriteMachoLcUuidFile(filePath, { bundleId, executableName }) {
  const original = readFileSync(filePath);
  const mode = statSync(filePath).mode & 0o7777;
  const rewritten = rewriteMachoLcUuid(original, { bundleId, executableName });
  const tmpPath = `${filePath}.lcuuid-${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, rewritten, { mode, flag: 'wx' });
    chmodSync(tmpPath, mode);
    renameSync(tmpPath, filePath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
  return readMachoLcUuids(rewritten);
}
