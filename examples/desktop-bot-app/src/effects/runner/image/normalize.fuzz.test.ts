/**
 * Seeded mutation fuzzing of `normalizeShot` (ADR-058 §4 item 10): whatever bytes a tool hands the runner, normalization
 * returns, never throws, and anything it returns is a canonical PNG within the D8 bounds. Mutations that re-seal the
 * CRC or re-compress the pixel data reach past the container checks into inflate, unfiltering and pixel conversion.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { encode as encodeJpeg } from 'jpeg-js';
import { expect, it } from 'vitest';
import { SHOT_MAX_BYTES, SHOT_MAX_HEIGHT, SHOT_MAX_WIDTH } from '../../protocol.ts';
import { normalizeShot } from './normalize.ts';
import { type Chunk, chunksOf, decodeCanonicalPng, encodeTestPng, pngFile, prng, testImage } from './png.test-support.ts';

const ITERATIONS = 10_000;
const SEED = 0x5eed_2714;

const pngSeeds: Uint8Array[] = ([
  [0, 1], [0, 16], [2, 8], [2, 16], [3, 2], [3, 8], [4, 8], [6, 8], [6, 16],
] as const).map(([colorType, depth], i) => encodeTestPng(testImage(9 + i, 7, depth, colorType, i + 1), { idatParts: 1 + (i % 2), filterSeed: i }));

const jpegSeeds: Uint8Array[] = [8, 3].map((size, i) => {
  const random = prng(i + 100);
  const data = Uint8Array.from({ length: 16 * size * 4 }, () => Math.floor(random() * 256));
  return Uint8Array.from(encodeJpeg({ width: 16, height: size, data }, 50 + 30 * i).data);
});

type Mutation = (input: Uint8Array, random: () => number) => Uint8Array;

const int = (random: () => number, below: number): number => Math.floor(random() * below);

const mutations: Mutation[] = [
  function flipBits(input, random) {
    const out = Uint8Array.from(input);
    for (let n = 1 + int(random, 8); n > 0; n -= 1) out[int(random, out.length)]! ^= 1 << int(random, 8);
    return out;
  },
  function setBytes(input, random) {
    const out = Uint8Array.from(input);
    for (let n = 1 + int(random, 4); n > 0; n -= 1) out[int(random, out.length)] = [0, 0xff, 0x7f, 0x80, int(random, 256)][int(random, 5)]!;
    return out;
  },
  function truncate(input, random) {
    return input.slice(0, int(random, input.length));
  },
  function insertBytes(input, random) {
    const at = int(random, input.length + 1);
    const extra = Uint8Array.from({ length: 1 + int(random, 16) }, () => int(random, 256));
    return Uint8Array.of(...input.subarray(0, at), ...extra, ...input.subarray(at));
  },
  function lieAboutChunkLength(input, random) {
    const chunks = chunksOf(input);
    if (chunks.length === 0) return input;
    const index = int(random, chunks.length);
    const length = chunks[index]!.data.length;
    const at = 8 + chunks.slice(0, index).reduce((sum, c) => sum + 12 + c.data.length, 0);
    const out = Uint8Array.from(input);
    const lies = [0, 1, length + 1, length - 1, 0x7fffffff, 0xffffffff, int(random, 2 ** 32)];
    new DataView(out.buffer).setUint32(at, lies[int(random, lies.length)]! >>> 0);
    return out;
  },
  function resealedChunkMutation(input, random) {
    // Mutate one chunk's data and recompute its CRC, so the decoder looks past the CRC check.
    const chunks = chunksOf(input);
    if (chunks.length === 0) return input;
    const index = int(random, chunks.length);
    const data = Uint8Array.from(chunks[index]!.data);
    if (data.length > 0) for (let n = 1 + int(random, 3); n > 0; n -= 1) data[int(random, data.length)] = int(random, 256);
    return pngFile(chunks.map((c, i) => (i === index ? { type: c.type, data } : c)));
  },
  function reorderChunks(input, random) {
    const chunks: Chunk[] = chunksOf(input);
    if (chunks.length < 2) return input;
    const from = int(random, chunks.length);
    const moved = chunks.splice(from, 1)[0]!;
    chunks.splice(int(random, chunks.length + 1), 0, ...(random() < 0.5 ? [moved] : [moved, moved]));
    return pngFile(chunks);
  },
  function recompressedPixelMutation(input, random) {
    // Mutate the inflated scanlines (filter bytes, palette indices, sample values) and deflate them again.
    const chunks = chunksOf(input);
    const idat = chunks.filter(c => c.type === 'IDAT');
    if (idat.length === 0) return input;
    let raw: Uint8Array;
    try {
      raw = Uint8Array.from(inflateSync(Buffer.concat(idat.map(c => c.data))));
    } catch {
      return input;
    }
    if (raw.length > 0) for (let n = 1 + int(random, 4); n > 0; n -= 1) raw[int(random, raw.length)] = int(random, 256);
    if (random() < 0.2) raw = raw.subarray(0, int(random, raw.length));
    const rest = chunks.filter(c => c.type !== 'IDAT' && c.type !== 'IEND');
    return pngFile([...rest, { type: 'IDAT', data: Uint8Array.from(deflateSync(raw)) }, { type: 'IEND', data: new Uint8Array(0) }]);
  },
  function randomBytes(input, random) {
    const prefix = input.subarray(0, int(random, 12));
    return Uint8Array.of(...prefix, ...Array.from({ length: int(random, 256) }, () => int(random, 256)));
  },
];

it(`never throws and only returns canonical PNGs within bounds (${ITERATIONS} seeded mutations)`, () => {
  const random = prng(SEED);
  const seeds = [...pngSeeds, ...jpegSeeds];
  const accepted: Record<string, number> = {};
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    const seed = seeds[int(random, seeds.length)]!;
    let input = seed;
    for (let rounds = 1 + int(random, 2); rounds > 0; rounds -= 1) input = mutations[int(random, mutations.length)]!(input, random);
    const mimeType = random() < 0.9 ? (seed[0] === 0x89 ? 'image/png' : 'image/jpeg') : ['image/svg+xml', 'image/gif', ''][int(random, 3)]!;
    let shot: ReturnType<typeof normalizeShot>;
    try {
      shot = normalizeShot(input, mimeType);
    } catch (error) {
      throw new Error(`normalizeShot threw at iteration ${iteration}`, { cause: error });
    }
    if (shot === undefined) continue;
    accepted[mimeType] = (accepted[mimeType] ?? 0) + 1;
    expect(shot.png.length).toBeLessThanOrEqual(SHOT_MAX_BYTES);
    expect(shot.width).toBeGreaterThanOrEqual(1);
    expect(shot.height).toBeGreaterThanOrEqual(1);
    expect(shot.width).toBeLessThanOrEqual(SHOT_MAX_WIDTH);
    expect(shot.height).toBeLessThanOrEqual(SHOT_MAX_HEIGHT);
    const decoded = decodeCanonicalPng(shot.png);
    expect([decoded.width, decoded.height]).toEqual([shot.width, shot.height]);
    expect(normalizeShot(input, mimeType)).toEqual(shot);
  }
  // The fuzzer must keep reaching the accepting paths of both decoders, not only the early rejections.
  expect(accepted['image/png']).toBeGreaterThan(ITERATIONS / 50);
  expect(accepted['image/jpeg']).toBeGreaterThan(ITERATIONS / 200);
  expect(accepted['image/svg+xml'] ?? 0).toBe(0);
}, 30_000);
