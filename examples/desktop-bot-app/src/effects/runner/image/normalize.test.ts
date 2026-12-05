import { deflateSync } from 'node:zlib';
import { encode as encodeJpeg } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { SHOT_MAX_BYTES, SHOT_MAX_HEIGHT, SHOT_MAX_WIDTH } from '../../protocol.ts';
import { normalizeShot } from './normalize.ts';
import {
  type Chunk, chunk, chunksOf, decodeCanonicalPng, encodeTestPng, expectedRgba, ihdr, pngFile, prng, rawScanlines, rgbaPng, testImage,
} from './png.test-support.ts';

const PNG = 'image/png';
const JPEG = 'image/jpeg';

function canonical(bytes: Uint8Array, mimeType = PNG) {
  const shot = normalizeShot(bytes, mimeType);
  expect(shot).toBeDefined();
  const decoded = decodeCanonicalPng(shot!.png);
  expect([decoded.width, decoded.height]).toEqual([shot!.width, shot!.height]);
  expect(shot!.png.length).toBeLessThanOrEqual(SHOT_MAX_BYTES);
  return decoded;
}

function solid(width: number, height: number, rgba: readonly number[]): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p += 1) out.set(rgba, p * 4);
  return out;
}

/** A tiny valid PNG whose IHDR is rewritten to declare other dimensions (the IDAT is never reached). */
function declaring(width: number, height: number): Uint8Array {
  const chunks = chunksOf(encodeTestPng(testImage(2, 2, 8, 6)));
  chunks[0] = ihdr(width, height, 8, 6);
  return pngFile(chunks);
}

describe('normalizeShot: PNG decoding', () => {
  const cases: Array<[number, number]> = [
    [0, 1], [0, 2], [0, 4], [0, 8], [0, 16],
    [2, 8], [2, 16],
    [3, 1], [3, 2], [3, 4], [3, 8],
    [4, 8], [4, 16],
    [6, 8], [6, 16],
  ];
  it.each(cases)('round-trips colour type %i at bit depth %i exactly', (colorType, depth) => {
    // Odd widths leave partial bytes at the end of low-depth rows; ten rows cycle every filter type twice.
    for (const [width, height] of [[13, 10], [1, 1], [7, 3]] as const) {
      const image = testImage(width, height, depth, colorType, width * 31 + depth);
      for (const idatParts of [1, 3]) {
        const decoded = canonical(encodeTestPng(image, { idatParts, filterSeed: width }));
        expect([decoded.width, decoded.height]).toEqual([width, height]);
        expect(decoded.rgba).toEqual(expectedRgba(image));
      }
    }
  });

  it('applies tRNS colour keys and palette alpha', () => {
    const gray = { width: 2, height: 1, depth: 16, colorType: 0, samples: Uint32Array.of(0x1234, 0x1235), transparency: Uint8Array.of(0x12, 0x34) };
    expect(Array.from(canonical(encodeTestPng(gray)).rgba)).toEqual([0x12, 0x12, 0x12, 0, 0x12, 0x12, 0x12, 255]);
    const indexed = { width: 2, height: 1, depth: 8, colorType: 3, samples: Uint32Array.of(0, 1), palette: Uint8Array.of(1, 2, 3, 4, 5, 6), transparency: Uint8Array.of(77) };
    expect(Array.from(canonical(encodeTestPng(indexed)).rgba)).toEqual([1, 2, 3, 77, 4, 5, 6, 255]);
  });

  it('is deterministic and accepts a MIME type in any case', () => {
    const input = encodeTestPng(testImage(40, 30, 8, 2, 9));
    expect(normalizeShot(input, PNG)).toEqual(normalizeShot(Uint8Array.from(input), 'Image/PNG'));
  });
});

describe('normalizeShot: JPEG decoding', () => {
  const width = 64;
  const height = 48;
  const original = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) original.set([x * 4, y * 5, 128, 255], (y * width + x) * 4);
  }
  const jpeg = Uint8Array.from(encodeJpeg({ width, height, data: original }, 90).data);

  it('decodes a JPEG into an opaque canonical PNG close to the source', () => {
    const decoded = canonical(jpeg, JPEG);
    expect([decoded.width, decoded.height]).toEqual([width, height]);
    let error = 0;
    for (let i = 0; i < original.length; i += 4) {
      for (let c = 0; c < 3; c += 1) error += Math.abs(decoded.rgba[i + c]! - original[i + c]!);
      expect(decoded.rgba[i + 3]).toBe(255);
    }
    expect(error / (width * height * 3)).toBeLessThan(4);
    expect(normalizeShot(jpeg, JPEG)).toEqual(normalizeShot(jpeg, JPEG));
  });

  it('drops a JPEG whose frame header declares too many pixels, and a truncated JPEG', () => {
    const huge = Uint8Array.from(jpeg);
    // The SOF0 segment: FF C0, length, precision, height, width.
    const sof = huge.findIndex((b, i) => b === 0xff && huge[i + 1] === 0xc0);
    huge.set([0x20, 0x00, 0x20, 0x00], sof + 5);
    expect(normalizeShot(huge, JPEG)).toBeUndefined();
    huge.set([0x1f, 0x40, 0x1f, 0x40], sof + 5); // 8000 × 8000: 64 MP, over the pixel limit
    expect(normalizeShot(huge, JPEG)).toBeUndefined();
    expect(normalizeShot(jpeg.subarray(0, sof + 4), JPEG)).toBeUndefined();
    expect(normalizeShot(jpeg.subarray(0, Math.floor(jpeg.length * 0.6)), JPEG)).toBeUndefined();
  });
});

describe('normalizeShot: scaling', () => {
  it.each([
    [2560, 1600, 1280, 800],
    [1920, 1080, 1280, 720],
    [3000, 1000, 1280, 427],
    [100, 5000, 16, 800],
    [1, 8000, 1, 800],
    [1280, 800, 1280, 800],
    [300, 200, 300, 200],
  ])('fits %ix%i into %ix%i without scaling up', (width, height, outWidth, outHeight) => {
    const decoded = canonical(encodeTestPng({ width, height, depth: 8, colorType: 0, samples: new Uint32Array(width * height).fill(90) }));
    expect([decoded.width, decoded.height]).toEqual([outWidth, outHeight]);
    expect(decoded.width).toBeLessThanOrEqual(SHOT_MAX_WIDTH);
    expect(decoded.height).toBeLessThanOrEqual(SHOT_MAX_HEIGHT);
    expect(decoded.rgba.every((v, i) => v === (i % 4 === 3 ? 255 : 90))).toBe(true);
  });

  it('averages whole source pixels, weighting colour by alpha', () => {
    // 2560×1600 → 1280×800: each target pixel is one 2×2 block. Left half: opaque red/blue checker columns.
    const width = 2560;
    const height = 1600;
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = x < width / 2
          ? (x % 2 === 0 ? [255, 0, 0, 255] : [0, 0, 255, 255])
          : (y % 2 === 0 ? [255, 0, 0, 0] : [0, 200, 0, 255]);
        rgba.set(pixel, (y * width + x) * 4);
      }
    }
    const decoded = canonical(rgbaPng(width, height, rgba));
    expect(Array.from(decoded.rgba.subarray(0, 4))).toEqual([128, 0, 128, 255]);
    // A fully transparent red row and an opaque green row: colour comes from the opaque pixels only.
    expect(Array.from(decoded.rgba.subarray(decoded.rgba.length - 4))).toEqual([0, 200, 0, 128]);
  });

  it('scales noise down by 3/4 steps until the canonical PNG fits SHOT_MAX_BYTES', () => {
    const random = prng(7);
    const rgba = Uint8Array.from({ length: 1280 * 800 * 4 }, (_, i) => (i % 4 === 3 ? 255 : Math.floor(random() * 256)));
    const shot = normalizeShot(rgbaPng(1280, 800, rgba), PNG)!;
    expect([shot.width, shot.height]).toEqual([960, 600]);
    expect(shot.png.length).toBeLessThanOrEqual(SHOT_MAX_BYTES);
    decodeCanonicalPng(shot.png);
  });

  it('emits exactly IHDR, IDAT*, IEND for a large image split over several IDATs', () => {
    const random = prng(3);
    const rgba = Uint8Array.from({ length: 600 * 400 * 4 }, () => Math.floor(random() * 256));
    const decoded = canonical(rgbaPng(600, 400, rgba));
    expect(decoded.chunkTypes[0]).toBe('IHDR');
    expect(decoded.chunkTypes.filter(type => type === 'IDAT').length).toBeGreaterThan(1);
    expect(decoded.chunkTypes.at(-1)).toBe('IEND');
    expect(decoded.rgba).toEqual(rgba);
  });
});

describe('normalizeShot: rejection', () => {
  const valid = encodeTestPng(testImage(8, 6, 8, 2));
  const text = (s: string) => new TextEncoder().encode(s);

  it('accepts only PNG or JPEG by magic bytes, with an agreeing MIME type', () => {
    const svg = text('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    expect(normalizeShot(svg, 'image/svg+xml')).toBeUndefined();
    expect(normalizeShot(svg, PNG)).toBeUndefined();
    expect(normalizeShot(text('GIF89a\x01\x00\x01\x00\x00\x00\x00;'), 'image/gif')).toBeUndefined();
    expect(normalizeShot(text('RIFF\x1a\x00\x00\x00WEBPVP8 '), 'image/webp')).toBeUndefined();
    expect(normalizeShot(valid, JPEG)).toBeUndefined();
    expect(normalizeShot(valid, 'image/svg+xml')).toBeUndefined();
    expect(normalizeShot(valid, '')).toBeUndefined();
    expect(normalizeShot(new Uint8Array(0), PNG)).toBeUndefined();
    expect(normalizeShot(valid, PNG)).toBeDefined();
  });

  it('drops oversized input unread', () => {
    const big = new Uint8Array(16 * 1024 * 1024 + 1); // one byte over normalize.ts's input limit
    big.set(valid);
    expect(normalizeShot(big, PNG)).toBeUndefined();
  });

  it.each([
    [100_000, 100_000],
    [8193, 1],
    [1, 8193],
    [8192, 8192],
    [7000, 6000],
    [0, 10],
    [2 ** 31, 1],
  ])('drops a header declaring %ix%i before decoding', (width, height) => {
    expect(normalizeShot(declaring(width, height), PNG)).toBeUndefined();
  });

  it('drops truncated input and bad CRCs', () => {
    for (let length = 0; length < valid.length; length += 1) expect(normalizeShot(valid.subarray(0, length), PNG)).toBeUndefined();
    const chunks = chunksOf(valid);
    chunks.forEach((_, index) => expect(normalizeShot(pngFile(chunks, { [index]: 0xdeadbeef }), PNG)).toBeUndefined());
    expect(normalizeShot(Uint8Array.of(...valid, 0), PNG)).toBeUndefined();
  });

  it('drops malformed chunk structure', () => {
    const chunks = chunksOf(valid);
    const [header, text, ...rest] = chunks as [Chunk, Chunk, ...Chunk[]];
    const idat = rest.filter(c => c.type === 'IDAT') as [Chunk, ...Chunk[]];
    const end = chunk('IEND');
    const variants: Array<[string, Uint8Array]> = [
      ['duplicate IHDR', pngFile([header, header, ...idat, end])],
      ['IHDR not first', pngFile([text, header, ...idat, end])],
      ['no IDAT', pngFile([header, end])],
      ['no IEND', pngFile([header, ...idat])],
      ['IDAT split by another chunk', pngFile([header, ...splitIdat(idat[0]).flatMap((c, i) => (i === 0 ? [c, text] : [c])), end])],
      ['unknown critical chunk', pngFile([header, chunk('ABCD', [1]), ...idat, end])],
      ['PLTE in greyscale', pngFile([ihdr(8, 6, 8, 0), chunk('PLTE', [0, 0, 0]), ...idat, end])],
      ['IEND with data', pngFile([header, ...idat, chunk('IEND', [0])])],
      ['bad bit depth', pngFile([ihdr(8, 6, 4, 2), ...idat, end])],
      ['bad compression method', pngFile([{ type: 'IHDR', data: Uint8Array.from([...header.data.subarray(0, 10), 1, 0, 0]) }, ...idat, end])],
      ['chunk length beyond the file', patchLength(valid, 33 + 12 + text.data.length, 0x7ffffff0)],
      ['chunk length over 2^31', patchLength(valid, 33, 0x80000010)],
      ['interlaced', pngFile([ihdr(8, 6, 8, 2, 1), ...idat, end])],
    ];
    for (const [name, bytes] of variants) expect(normalizeShot(bytes, PNG), name).toBeUndefined();
  });

  it('drops pixel data that disagrees with the header', () => {
    const image = testImage(8, 6, 8, 2);
    const raw = rawScanlines(image);
    const build = (data: Uint8Array) =>
      pngFile([ihdr(8, 6, 8, 2), chunk('IDAT', deflateSync(data)), chunk('IEND')]);
    expect(normalizeShot(build(raw), PNG)).toBeDefined();
    expect(normalizeShot(build(raw.subarray(0, raw.length - 1)), PNG)).toBeUndefined();
    expect(normalizeShot(build(Uint8Array.of(...raw, 0)), PNG)).toBeUndefined();
    // A zlib bomb: far more data than the header's raw size.
    expect(normalizeShot(build(new Uint8Array(64 * 1024 * 1024)), PNG)).toBeUndefined();
    const badFilter = Uint8Array.from(raw);
    badFilter[0] = 5;
    expect(normalizeShot(build(badFilter), PNG)).toBeUndefined();
    const notZlib = pngFile([ihdr(8, 6, 8, 2), chunk('IDAT', raw), chunk('IEND')]);
    expect(normalizeShot(notZlib, PNG)).toBeUndefined();
    // Palette: an index past the last entry, a missing PLTE, and tRNS longer than the palette.
    const indexed = { width: 2, height: 1, depth: 8, colorType: 3, samples: Uint32Array.of(0, 2), palette: Uint8Array.of(1, 2, 3, 4, 5, 6) };
    expect(normalizeShot(encodeTestPng(indexed), PNG)).toBeUndefined();
    const indexedChunks = chunksOf(encodeTestPng({ ...indexed, samples: Uint32Array.of(0, 1) }));
    expect(normalizeShot(pngFile(indexedChunks), PNG)).toBeDefined();
    expect(normalizeShot(pngFile(indexedChunks.filter(c => c.type !== 'PLTE')), PNG)).toBeUndefined();
    const longTrns = [...indexedChunks];
    longTrns.splice(3, 0, chunk('tRNS', [1, 2, 3]));
    expect(normalizeShot(pngFile(longTrns), PNG)).toBeUndefined();
  });
});

function splitIdat(idat: Chunk): Chunk[] {
  const half = Math.floor(idat.data.length / 2);
  return [chunk('IDAT', idat.data.subarray(0, half)), chunk('IDAT', idat.data.subarray(half))];
}

function patchLength(png: Uint8Array, at: number, length: number): Uint8Array {
  const out = Uint8Array.from(png);
  new DataView(out.buffer).setUint32(at, length);
  return out;
}
