/**
 * Test-only PNG tooling for `normalize.ts`: an independent encoder for every colour type and bit depth (with every
 * filter type, so the decoder's unfiltering is exercised), and a strict reader of the canonical PNG that checks the
 * output's container shape. Neither is used outside tests.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

export const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

export interface Chunk { readonly type: string; readonly data: Uint8Array }

export function chunk(type: string, data: Uint8Array | readonly number[] = []): Chunk {
  return { type, data: Uint8Array.from(data) };
}

/** Serialises chunks after the signature; `crc` overrides a chunk's CRC by index. */
export function pngFile(chunks: readonly Chunk[], crc: Readonly<Record<number, number>> = {}): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + 12 + c.data.length, SIGNATURE.length);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(SIGNATURE);
  let at = SIGNATURE.length;
  chunks.forEach((c, index) => {
    view.setUint32(at, c.data.length);
    for (let i = 0; i < 4; i += 1) out[at + 4 + i] = c.type.charCodeAt(i);
    out.set(c.data, at + 8);
    view.setUint32(at + 8 + c.data.length, crc[index] ?? crc32(out.subarray(at + 4, at + 8 + c.data.length)));
    at += 12 + c.data.length;
  });
  return out;
}

/** Splits a PNG file back into chunks without validation (for mutation). */
export function chunksOf(png: Uint8Array): Chunk[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Chunk[] = [];
  let at = SIGNATURE.length;
  while (at + 12 <= png.length) {
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) break;
    chunks.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), data: png.slice(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return chunks;
}

export function ihdr(width: number, height: number, depth: number, colorType: number, interlace = 0): Chunk {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data.set([depth, colorType, 0, 0, interlace], 8);
  return chunk('IHDR', data);
}

export const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Deterministic PRNG (mulberry32). */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TestImage {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly colorType: number;
  /** Sample values in row-major, channel-interleaved order, each below 2^depth. */
  readonly samples: Uint32Array;
  readonly palette?: Uint8Array;
  readonly transparency?: Uint8Array;
}

/** Samples for an image: palette indices for colour type 3, otherwise channel values; pseudo-random but seeded. */
export function testImage(width: number, height: number, depth: number, colorType: number, seed = 1): TestImage {
  const random = prng(seed);
  const max = 2 ** depth;
  const channels = CHANNELS[colorType]!;
  const samples = new Uint32Array(width * height * channels);
  if (colorType === 3) {
    const entries = Math.min(max, 7);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.floor(random() * entries);
    const palette = Uint8Array.from({ length: entries * 3 }, () => Math.floor(random() * 256));
    const transparency = Uint8Array.from({ length: Math.min(entries, 3) }, (_, i) => i * 100);
    return { width, height, depth, colorType, samples, palette, transparency };
  }
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.floor(random() * max);
  if (colorType === 0) return { width, height, depth, colorType, samples, transparency: u16s([samples[0]!]) };
  if (colorType === 2) return { width, height, depth, colorType, samples, transparency: u16s([samples[0]!, samples[1]!, samples[2]!]) };
  return { width, height, depth, colorType, samples };
}

function u16s(values: readonly number[]): Uint8Array {
  return Uint8Array.from(values.flatMap(v => [v >>> 8, v & 0xff]));
}

/** Packs samples into scanlines and filters row y with filter type (y + filterSeed) % 5. */
export function rawScanlines(image: TestImage, filterSeed = 0): Uint8Array {
  const { width, height, depth, colorType, samples } = image;
  const channels = CHANNELS[colorType]!;
  const stride = Math.ceil(width * channels * depth / 8);
  const bpp = Math.max(1, (channels * depth) >>> 3);
  const packed = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    for (let i = 0; i < width * channels; i += 1) {
      const v = samples[y * width * channels + i]!;
      if (depth === 16) {
        packed[y * stride + 2 * i] = v >>> 8;
        packed[y * stride + 2 * i + 1] = v & 0xff;
      } else {
        const bit = i * depth;
        packed[y * stride + (bit >>> 3)]! |= v << (8 - depth - (bit & 7));
      }
    }
  }
  const out = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const type = (y + filterSeed) % 5;
    out[y * (stride + 1)] = type;
    for (let i = 0; i < stride; i += 1) {
      const raw = packed[y * stride + i]!;
      const a = i >= bpp ? packed[y * stride + i - bpp]! : 0;
      const b = y > 0 ? packed[(y - 1) * stride + i]! : 0;
      const c = y > 0 && i >= bpp ? packed[(y - 1) * stride + i - bpp]! : 0;
      out[y * (stride + 1) + 1 + i] = (raw - paethLike(type, a, b, c)) & 0xff;
    }
  }
  return out;
}

function paethLike(type: number, a: number, b: number, c: number): number {
  if (type === 0) return 0;
  if (type === 1) return a;
  if (type === 2) return b;
  if (type === 3) return Math.floor((a + b) / 2);
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** The PNG of a test image; `idatParts` splits the zlib stream over that many IDAT chunks. */
export function encodeTestPng(image: TestImage, { idatParts = 1, filterSeed = 0 } = {}): Uint8Array {
  const zlib = deflateSync(rawScanlines(image, filterSeed));
  const chunks: Chunk[] = [ihdr(image.width, image.height, image.depth, image.colorType)];
  chunks.push(chunk('tEXt', new TextEncoder().encode('Comment\0ancillary chunks are skipped')));
  if (image.palette) chunks.push(chunk('PLTE', image.palette));
  if (image.transparency) chunks.push(chunk('tRNS', image.transparency));
  const size = Math.ceil(zlib.length / idatParts);
  for (let at = 0; at < zlib.length; at += size) chunks.push(chunk('IDAT', zlib.subarray(at, at + size)));
  chunks.push(chunk('IEND'));
  return pngFile(chunks);
}

/** The 8-bit RGBA a viewer shows for a test image (PNG spec: high byte of 16-bit samples, low depths scaled to 0–255). */
export function expectedRgba(image: TestImage): Uint8Array {
  const { width, height, depth, colorType, samples, palette, transparency } = image;
  const channels = CHANNELS[colorType]!;
  const to8 = (v: number): number => depth === 16 ? v >>> 8 : Math.round(v * 255 / (2 ** depth - 1));
  const key = transparency && colorType !== 3
    ? Array.from({ length: transparency.length / 2 }, (_, i) => transparency[2 * i]! * 256 + transparency[2 * i + 1]!)
    : [];
  const out = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p += 1) {
    const s = Array.from(samples.subarray(p * channels, (p + 1) * channels));
    let rgba: number[];
    if (colorType === 3) {
      const index = s[0]!;
      rgba = [palette![3 * index]!, palette![3 * index + 1]!, palette![3 * index + 2]!, transparency && index < transparency.length ? transparency[index]! : 255];
    } else if (colorType === 0) {
      rgba = [to8(s[0]!), to8(s[0]!), to8(s[0]!), key.length && s[0] === key[0] ? 0 : 255];
    } else if (colorType === 2) {
      rgba = [to8(s[0]!), to8(s[1]!), to8(s[2]!), key.length && s.every((v, i) => v === key[i]) ? 0 : 255];
    } else if (colorType === 4) {
      rgba = [to8(s[0]!), to8(s[0]!), to8(s[0]!), to8(s[1]!)];
    } else {
      rgba = s.map(to8);
    }
    out.set(rgba, p * 4);
  }
  return out;
}

export interface Decoded { readonly width: number; readonly height: number; readonly rgba: Uint8Array; readonly chunkTypes: readonly string[] }

/**
 * Reads a canonical PNG, throwing unless it is exactly: signature, IHDR (8-bit RGBA, non-interlaced), one or more
 * consecutive IDATs, IEND, all CRCs valid, nothing else, and pixel data of exactly the declared size.
 */
export function decodeCanonicalPng(png: Uint8Array): Decoded {
  if (!SIGNATURE.every((b, i) => png[i] === b)) throw new Error('signature');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunkTypes: string[] = [];
  const idat: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let at = SIGNATURE.length;
  while (at < png.length) {
    if (at + 12 > png.length) throw new Error('truncated');
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) throw new Error('truncated');
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (crc32(png.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length)) throw new Error(`CRC ${type}`);
    const data = png.subarray(at + 8, at + 8 + length);
    chunkTypes.push(type);
    if (type === 'IHDR') {
      const fields = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = fields.getUint32(0);
      height = fields.getUint32(4);
      if (length !== 13 || Array.from(data.subarray(8)).join() !== '8,6,0,0,0') throw new Error('IHDR');
    }
    if (type === 'IDAT') idat.push(data);
    at += 12 + length;
  }
  if (!/^IHDR(,IDAT)+,IEND$/.test(chunkTypes.join())) throw new Error(`chunks ${chunkTypes.join()}`);
  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: height * (stride + 1) });
  if (raw.length !== height * (stride + 1)) throw new Error('size');
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const type = raw[y * (stride + 1)]!;
    if (type > 4) throw new Error('filter');
    for (let i = 0; i < stride; i += 1) {
      const a = i >= 4 ? rgba[y * stride + i - 4]! : 0;
      const b = y > 0 ? rgba[(y - 1) * stride + i]! : 0;
      const c = y > 0 && i >= 4 ? rgba[(y - 1) * stride + i - 4]! : 0;
      rgba[y * stride + i] = (raw[y * (stride + 1) + 1 + i]! + paethLike(type, a, b, c)) & 0xff;
    }
  }
  return { width, height, rgba, chunkTypes };
}

/** An 8-bit RGBA test image (colour type 6) as a PNG. */
export function rgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const samples = Uint32Array.from(rgba);
  return encodeTestPng({ width, height, depth: 8, colorType: 6, samples });
}
