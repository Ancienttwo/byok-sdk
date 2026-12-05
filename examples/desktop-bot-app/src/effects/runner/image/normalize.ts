/**
 * Screenshot normalization in the `byok-effects-runner` role (ADR-058 D8). A tool's screenshot is untrusted bytes: it is
 * decoded here, in the runner, by memory-safe pure TypeScript/JavaScript, and only the canonical PNG this module encodes
 * ever leaves the runner. The Shell decodes nothing else.
 *
 * - Input: PNG or JPEG only, decided by magic bytes, and the tool's `mimeType` must agree. SVG, GIF, WebP and every other
 *   format are dropped.
 * - Limits are checked on the header before any pixel memory is allocated: at most `INPUT_MAX_BYTES` of input, at most
 *   `DIMENSION_MAX` per side and `PIXELS_MAX` pixels.
 * - PNG is decoded by the strict decoder below (node:zlib inflate bounded by the header's exact raw size, every chunk
 *   CRC verified). Interlaced (Adam7) PNGs are dropped: screenshot tools do not emit them, and refusing them keeps the
 *   decoder small.
 * - JPEG is decoded by `jpeg-js` (BSD-3-Clause, pure JavaScript, pinned), bounded by its resolution and memory limits.
 * - The image is scaled down (never up) to fit `SHOT_MAX_WIDTH`×`SHOT_MAX_HEIGHT` by an alpha-weighted box average and
 *   encoded with fixed parameters: 8-bit RGBA, non-interlaced, IHDR + IDAT* + IEND only, deflate level 9, adaptive
 *   (minimum sum of absolute differences) row filters. An encoding over `SHOT_MAX_BYTES` is scaled down by 3/4 and
 *   encoded again, a bounded number of times.
 *
 * Equal input gives equal output; nothing here throws to the caller.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { decode as decodeJpeg } from 'jpeg-js';
import { SHOT_MAX_BYTES, SHOT_MAX_HEIGHT, SHOT_MAX_WIDTH } from '../../protocol.ts';

export interface CanonicalShot { readonly png: Uint8Array; readonly width: number; readonly height: number }

/** Inputs larger than this are dropped unread. */
const INPUT_MAX_BYTES = 16 * 1024 * 1024;
/** A header declaring a side longer than this, or more pixels than `PIXELS_MAX`, is dropped before decoding. */
const DIMENSION_MAX = 8192;
const PIXELS_MAX = 40_000_000;
/** The JPEG decoder's own accounting limit (jpeg-js `maxMemoryUsageInMB`). */
const JPEG_MEMORY_MAX_MB = 512;
/** Re-encodings at 3/4 scale tried when the canonical PNG is over `SHOT_MAX_BYTES`. */
const SHRINK_ATTEMPTS = 4;
const SHRINK_NUMERATOR = 3;
const SHRINK_DENOMINATOR = 4;
const DEFLATE_LEVEL = 9;
const IDAT_CHUNK_BYTES = 64 * 1024;

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const PNG_MIME = 'image/png';
const JPEG_MIME = 'image/jpeg';

/** Decodes a tool's screenshot with a memory-safe decoder, scales it to fit SHOT_MAX_WIDTH×SHOT_MAX_HEIGHT and re-encodes it as the canonical PNG; undefined when the input must be dropped. Never throws. */
export function normalizeShot(bytes: Uint8Array, mimeType: string): CanonicalShot | undefined {
  try {
    if (!(bytes instanceof Uint8Array) || typeof mimeType !== 'string' || bytes.length > INPUT_MAX_BYTES) return undefined;
    const mime = mimeType.trim().toLowerCase();
    const source = isPng(bytes) ? (mime === PNG_MIME ? decodePng(bytes) : undefined)
      : isJpeg(bytes) ? (mime === JPEG_MIME ? decodeJpegShot(bytes) : undefined)
      : undefined;
    return source === undefined ? undefined : canonicalize(source);
  } catch {
    return undefined;
  }
}

/** A decoded image read one row at a time as 8-bit RGBA, so a PNG never needs a second full-size pixel buffer. */
interface SourceImage {
  readonly width: number;
  readonly height: number;
  /** Writes row `y` as `width` RGBA pixels into `out`; throws on pixel data the format forbids. */
  readonly row: (y: number, out: Uint8Array) => void;
}

function withinPixelLimits(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1
    && width <= DIMENSION_MAX && height <= DIMENSION_MAX && width * height <= PIXELS_MAX;
}

function canonicalize(source: SourceImage): CanonicalShot | undefined {
  const fit = Math.min(1, SHOT_MAX_WIDTH / source.width, SHOT_MAX_HEIGHT / source.height);
  let width = Math.min(source.width, SHOT_MAX_WIDTH, Math.max(1, Math.round(source.width * fit)));
  let height = Math.min(source.height, SHOT_MAX_HEIGHT, Math.max(1, Math.round(source.height * fit)));
  for (let attempt = 0; attempt <= SHRINK_ATTEMPTS; attempt += 1) {
    const png = encodeCanonicalPng(resample(source, width, height), width, height);
    if (png.length <= SHOT_MAX_BYTES) return { png, width, height };
    width = Math.max(1, Math.floor(width * SHRINK_NUMERATOR / SHRINK_DENOMINATOR));
    height = Math.max(1, Math.floor(height * SHRINK_NUMERATOR / SHRINK_DENOMINATOR));
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------
// Scaling

/**
 * Box-averages `source` down to `width`×`height` (each no larger than the source's): every source pixel falls into
 * exactly one target pixel, and colour is averaged weighted by alpha so transparent pixels do not darken edges. All
 * sums are integers well below 2^53, so the result is exact and deterministic.
 */
function resample(source: SourceImage, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const line = new Uint8Array(source.width * 4);
  if (width === source.width && height === source.height) {
    for (let y = 0; y < height; y += 1) {
      source.row(y, line);
      out.set(line, y * width * 4);
    }
    return out;
  }
  const column = new Int32Array(source.width);
  const columnCount = new Uint32Array(width);
  for (let x = 0; x < source.width; x += 1) {
    const target = Math.floor(x * width / source.width);
    column[x] = target;
    columnCount[target]! += 1;
  }
  const sums = new Float64Array(width * 4);
  let targetRow = 0;
  let rowCount = 0;
  const flush = (): void => {
    const base = targetRow * width * 4;
    for (let x = 0; x < width; x += 1) {
      const s = x * 4;
      const alpha = sums[s + 3]!;
      if (alpha > 0) {
        out[base + s] = Math.round(sums[s]! / alpha);
        out[base + s + 1] = Math.round(sums[s + 1]! / alpha);
        out[base + s + 2] = Math.round(sums[s + 2]! / alpha);
        out[base + s + 3] = Math.round(alpha / (columnCount[x]! * rowCount));
      }
    }
    sums.fill(0);
    rowCount = 0;
  };
  for (let y = 0; y < source.height; y += 1) {
    const target = Math.floor(y * height / source.height);
    if (target !== targetRow) {
      flush();
      targetRow = target;
    }
    source.row(y, line);
    for (let x = 0; x < source.width; x += 1) {
      const p = x * 4;
      const s = column[x]! * 4;
      const alpha = line[p + 3]!;
      sums[s]! += line[p]! * alpha;
      sums[s + 1]! += line[p + 1]! * alpha;
      sums[s + 2]! += line[p + 2]! * alpha;
      sums[s + 3]! += alpha;
    }
    rowCount += 1;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Canonical PNG encoder

function encodeCanonicalPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4;
  const filtered = new Uint8Array(height * (stride + 1));
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    let bestType = 0;
    let bestCost = Infinity;
    for (let type = 0; type <= 4; type += 1) {
      let cost = 0;
      for (let i = 0; i < stride; i += 1) {
        const raw = rgba[row + i]!;
        const left = i >= 4 ? rgba[row + i - 4]! : 0;
        const up = y > 0 ? rgba[row - stride + i]! : 0;
        const upLeft = y > 0 && i >= 4 ? rgba[row - stride + i - 4]! : 0;
        const value = (raw - predictor(type, left, up, upLeft)) & 0xff;
        candidate[i] = value;
        cost += value < 128 ? value : 256 - value;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestType = type;
        best.set(candidate);
      }
    }
    const at = y * (stride + 1);
    filtered[at] = bestType;
    filtered.set(best, at + 1);
  }
  const compressed = deflateSync(filtered, { level: DEFLATE_LEVEL, memLevel: 9, windowBits: 15 });
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);
  const chunks: Array<[string, Uint8Array]> = [['IHDR', header]];
  for (let at = 0; at < compressed.length; at += IDAT_CHUNK_BYTES) {
    chunks.push(['IDAT', compressed.subarray(at, Math.min(compressed.length, at + IDAT_CHUNK_BYTES))]);
  }
  chunks.push(['IEND', new Uint8Array(0)]);
  const total = chunks.reduce((sum, [, data]) => sum + 12 + data.length, PNG_SIGNATURE.length);
  const png = new Uint8Array(total);
  const out = new DataView(png.buffer);
  png.set(PNG_SIGNATURE, 0);
  let at = PNG_SIGNATURE.length;
  for (const [type, data] of chunks) {
    out.setUint32(at, data.length);
    for (let i = 0; i < 4; i += 1) png[at + 4 + i] = type.charCodeAt(i);
    png.set(data, at + 8);
    out.setUint32(at + 8 + data.length, crc32(png.subarray(at + 4, at + 8 + data.length)));
    at += 12 + data.length;
  }
  return png;
}

function predictor(type: number, left: number, up: number, upLeft: number): number {
  switch (type) {
    case 0: return 0;
    case 1: return left;
    case 2: return up;
    case 3: return (left + up) >>> 1;
    default: {
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// PNG decoder

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte);
}

/** Allowed bit depths per colour type (PNG spec table 11.1). */
const BIT_DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

class PngError extends Error {}

function fail(message: string): never {
  throw new PngError(message);
}

/**
 * Strict PNG decoding: signature, IHDR first and once, every chunk's CRC, PLTE/tRNS rules per colour type, consecutive
 * IDATs, unknown critical chunks refused, IEND last with nothing after it. Undefined for a well-formed PNG this module
 * does not accept (interlaced, or over the pixel limits); throws on a malformed one.
 */
function decodePng(bytes: Uint8Array): SourceImage | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = PNG_SIGNATURE.length;
  let header: { width: number; height: number; depth: number; colorType: number } | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  let idatClosed = false;
  let ended = false;
  while (!ended) {
    if (at + 12 > bytes.length) fail('truncated chunk');
    const length = view.getUint32(at);
    if (length > 0x7fffffff || at + 12 + length > bytes.length) fail('truncated chunk');
    const typeBytes = bytes.subarray(at + 4, at + 8);
    if (!typeBytes.every(c => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a))) fail('bad chunk type');
    const type = String.fromCharCode(...typeBytes);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length)) fail('bad CRC');
    at += 12 + length;
    if (header === undefined && type !== 'IHDR') fail('IHDR not first');
    if (idat.length > 0 && type !== 'IDAT') idatClosed = true;
    switch (type) {
      case 'IHDR': {
        if (header !== undefined) fail('duplicate IHDR');
        if (length !== 13) fail('bad IHDR');
        const fields = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const width = fields.getUint32(0);
        const height = fields.getUint32(4);
        const [depth, colorType, compression, filter, interlace] = [data[8]!, data[9]!, data[10]!, data[11]!, data[12]!];
        if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff) fail('bad dimensions');
        if (!BIT_DEPTHS[colorType]?.includes(depth) || compression !== 0 || filter !== 0 || interlace > 1) fail('bad IHDR');
        if (interlace !== 0 || !withinPixelLimits(width, height)) return undefined;
        header = { width, height, depth, colorType };
        break;
      }
      case 'PLTE': {
        if (palette !== undefined || transparency !== undefined || idat.length > 0) fail('misplaced PLTE');
        if (header!.colorType === 0 || header!.colorType === 4) fail('PLTE in greyscale');
        if (length === 0 || length % 3 !== 0 || length / 3 > 256) fail('bad PLTE');
        if (header!.colorType === 3 && length / 3 > 2 ** header!.depth) fail('bad PLTE');
        palette = data;
        break;
      }
      case 'tRNS': {
        if (transparency !== undefined || idat.length > 0) fail('misplaced tRNS');
        const { colorType } = header!;
        if (colorType === 3 ? (palette === undefined || length > palette.length / 3)
          : colorType === 0 ? length !== 2 : colorType === 2 ? length !== 6 : true) fail('bad tRNS');
        transparency = data;
        break;
      }
      case 'IDAT':
        if (idatClosed) fail('IDAT not consecutive');
        idat.push(data);
        break;
      case 'IEND':
        if (length !== 0) fail('bad IEND');
        ended = true;
        break;
      default:
        if ((typeBytes[0]! & 0x20) === 0) fail(`unknown critical chunk ${type}`);
    }
  }
  if (at !== bytes.length) fail('data after IEND');
  if (header === undefined || idat.length === 0) fail('no image data');
  if (header.colorType === 3 && palette === undefined) fail('missing PLTE');
  const { width, height, depth, colorType } = header;
  const bitsPerPixel = CHANNELS[colorType]! * depth;
  const stride = Math.ceil(width * bitsPerPixel / 8);
  const rawLength = height * (stride + 1);
  const compressed = idat.length === 1 ? idat[0]! : concat(idat);
  const raw = inflateSync(compressed, { maxOutputLength: rawLength });
  if (raw.length !== rawLength) fail('image data size mismatch');
  unfilter(raw, stride, height, Math.max(1, bitsPerPixel >>> 3));
  return { width, height, row: pngRowReader(raw, header, stride, palette, transparency) };
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Reverses the per-row filters in place; each row keeps its leading filter-type byte. */
function unfilter(raw: Uint8Array, stride: number, height: number, bpp: number): void {
  for (let y = 0; y < height; y += 1) {
    const row = y * (stride + 1) + 1;
    const prior = row - stride - 1;
    const type = raw[row - 1]!;
    if (type > 4) fail('bad filter type');
    if (type === 0) continue;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= bpp ? raw[row + i - bpp]! : 0;
      const up = y > 0 ? raw[prior + i]! : 0;
      const upLeft = y > 0 && i >= bpp ? raw[prior + i - bpp]! : 0;
      raw[row + i] = (raw[row + i]! + predictor(type, left, up, upLeft)) & 0xff;
    }
  }
}

function pngRowReader(
  raw: Uint8Array,
  header: { width: number; depth: number; colorType: number },
  stride: number,
  palette: Uint8Array | undefined,
  transparency: Uint8Array | undefined,
): (y: number, out: Uint8Array) => void {
  const { width, depth, colorType } = header;
  const maxSample = (1 << Math.min(depth, 8)) - 1;
  // A sample at `depth` bits, read at index `i` of the row's samples.
  const sample = depth === 16
    ? (row: number, i: number): number => (raw[row + 2 * i]! << 8) | raw[row + 2 * i + 1]!
    : depth === 8
      ? (row: number, i: number): number => raw[row + i]!
      : (row: number, i: number): number => {
        const bit = i * depth;
        return (raw[row + (bit >>> 3)]! >>> (8 - depth - (bit & 7))) & maxSample;
      };
  // 8-bit value of a sample: the high byte of 16-bit samples, low depths scaled up exactly (e.g. 4-bit 0xa -> 0xaa).
  const to8 = depth === 16 ? (v: number): number => v >>> 8 : depth === 8 ? (v: number): number => v : (v: number): number => (v * 255) / maxSample;
  const key = transparency !== undefined && colorType !== 3
    ? Array.from({ length: transparency.length / 2 }, (_, i) => (transparency[2 * i]! << 8) | transparency[2 * i + 1]!)
    : undefined;
  const entries = palette === undefined ? 0 : palette.length / 3;
  return (y, out) => {
    const row = y * (stride + 1) + 1;
    for (let x = 0; x < width; x += 1) {
      const o = x * 4;
      switch (colorType) {
        case 0: {
          const v = sample(row, x);
          out[o] = out[o + 1] = out[o + 2] = to8(v);
          out[o + 3] = key !== undefined && v === key[0] ? 0 : 255;
          break;
        }
        case 2: {
          const r = sample(row, 3 * x);
          const g = sample(row, 3 * x + 1);
          const b = sample(row, 3 * x + 2);
          out[o] = to8(r);
          out[o + 1] = to8(g);
          out[o + 2] = to8(b);
          out[o + 3] = key !== undefined && r === key[0] && g === key[1] && b === key[2] ? 0 : 255;
          break;
        }
        case 3: {
          const index = sample(row, x);
          if (index >= entries) fail('palette index out of range');
          out[o] = palette![3 * index]!;
          out[o + 1] = palette![3 * index + 1]!;
          out[o + 2] = palette![3 * index + 2]!;
          out[o + 3] = transparency !== undefined && index < transparency.length ? transparency[index]! : 255;
          break;
        }
        case 4:
          out[o] = out[o + 1] = out[o + 2] = to8(sample(row, 2 * x));
          out[o + 3] = to8(sample(row, 2 * x + 1));
          break;
        default:
          out[o] = to8(sample(row, 4 * x));
          out[o + 1] = to8(sample(row, 4 * x + 1));
          out[o + 2] = to8(sample(row, 4 * x + 2));
          out[o + 3] = to8(sample(row, 4 * x + 3));
      }
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// JPEG

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Start-of-frame markers: SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** The frame size from the first SOF segment, read by walking the marker segments before any entropy-coded data. */
function jpegFrameSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    while (at < bytes.length && bytes[at] === 0xff) at += 1;
    if (at >= bytes.length) return undefined;
    const marker = bytes[at]!;
    at += 1;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0xda || marker === 0x00) return undefined;
    if (at + 2 > bytes.length) return undefined;
    const length = (bytes[at]! << 8) | bytes[at + 1]!;
    if (length < 2 || at + length > bytes.length) return undefined;
    if (isStartOfFrame(marker)) {
      if (length < 8) return undefined;
      return { height: (bytes[at + 3]! << 8) | bytes[at + 4]!, width: (bytes[at + 5]! << 8) | bytes[at + 6]! };
    }
    at += length;
  }
  return undefined;
}

function decodeJpegShot(bytes: Uint8Array): SourceImage | undefined {
  const frame = jpegFrameSize(bytes);
  if (frame === undefined || !withinPixelLimits(frame.width, frame.height)) return undefined;
  const image = decodeJpeg(bytes, {
    useTArray: true,
    formatAsRGBA: true,
    tolerantDecoding: false,
    maxResolutionInMP: PIXELS_MAX / 1_000_000,
    maxMemoryUsageInMB: JPEG_MEMORY_MAX_MB,
  });
  const { width, height, data } = image;
  if (width !== frame.width || height !== frame.height || data.length !== width * height * 4) return undefined;
  return { width, height, row: (y, out) => out.set(data.subarray(y * width * 4, (y + 1) * width * 4)) };
}
