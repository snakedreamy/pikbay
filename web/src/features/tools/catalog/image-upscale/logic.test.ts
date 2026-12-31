import { rasterType } from '../../../../lib/raster-type';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cpuConvolution, decodeModel, RADIUS, reconstructNative, type Convolve } from './cnn';
import { SIDE } from './gpu';
import {
  cnnSourceHalo,
  fits,
  fitsCanvas,
  MAX_BYTES,
  maxTileForScale,
  MODES,
  SCALES,
  upscale,
  type Mode,
  type Scale,
} from './logic';
import { createStreamingPngWriter } from './png';
import { weights } from './weights';

function fixture(width: number, height: number, color: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

const input = fixture(7, 5, (x, y) =>
  [0, 1, 2, 3].map((c) => (c === 3 ? 255 : (x * 31 + y * 29 + x * y * 3 + c * 67) % 256))
);
const models = {
  art: cpuConvolution(decodeModel(weights.art)),
  photo: cpuConvolution(decodeModel(weights.photo)),
};

function render(mode: Mode, scale: Scale, tileSize = maxTileForScale(scale), source = input) {
  const data = new Uint8ClampedArray(source.width * source.height * scale * scale * 4);
  const model = mode === 'art' || mode === 'photo' ? models[mode] : undefined;
  let written = 0;
  for (const tile of upscale(source, mode, scale, model, tileSize)) {
    const row = tile.width * 4;
    for (let y = 0; y < tile.height; y++) {
      data.set(
        tile.data.subarray(y * row, (y + 1) * row),
        ((tile.y + y) * source.width * scale + tile.x) * 4
      );
      written += row;
    }
  }
  expect(written).toBe(data.length);
  return data;
}

describe('image-upscale', () => {
  it('enforces 256 MiB file cap, 16K/200MP canvas tier, and 32K/400MP streaming PNG ceiling', () => {
    expect(MAX_BYTES).toBe(256 * 1024 * 1024);
    expect(SCALES).toEqual([2, 3, 4, 8, 16]);

    // 4K screenshot (3840x2160) at 4x (15360x8640 = 132.7 MP) fits directly in native canvas tier
    expect(fitsCanvas(3840, 2160, 4)).toBe(true);
    // 12MP phone photo (4032x3024) at 4x (16128x12096 = 195.1 MP) fits directly in native canvas tier
    expect(fitsCanvas(4032, 3024, 4)).toBe(true);

    // 3000x2000 at 8x (24000x16000 = 384 MP) exceeds canvas tier but fits in 32K/400MP streaming PNG tier
    expect(fitsCanvas(3000, 2000, 8)).toBe(false);
    expect(fits(3000, 2000, 8)).toBe(true);

    // 2048x1024 at 16x (32768x16384 -> 536 MP) exceeds 400 MP ceiling; 1024x1024 at 16x (16384x16384 = 268 MP) fits
    expect(fits(2048, 1024, 16)).toBe(false);
    expect(fits(1024, 1024, 16)).toBe(true);
    expect(fits(32769, 1, 2)).toBe(false);

    for (const n of [0, -1, 1.5, NaN, Infinity]) expect(fits(n, 1, 2)).toBe(false);
    expect(() => upscale(input, 'art', 2).next()).toThrow();
    expect(() => upscale(input, 'pixel', 2, undefined, 0).next()).toThrow();
    expect(() => upscale({ ...input, width: 1 }, 'pixel', 2).next()).toThrow();
    expect(() => decodeModel(weights.art.slice(0, -4))).toThrow();
  });

  it('recognizes only supported raster signatures', () => {
    expect(rasterType(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10))).toBe('image/png');
    expect(rasterType(Uint8Array.of(255, 216, 255))).toBe('image/jpeg');
    expect(rasterType(new TextEncoder().encode('RIFF1234WEBP'))).toBe('image/webp');
    expect(rasterType(new TextEncoder().encode('<svg/>'))).toBeUndefined();
  });

  it.each([2, 4] as const)('matches the PyTorch FP32 checkpoints at %i× including every shuffle phase', (scale) => {
    const sample = fixture(13, 9, (x, y) =>
      [0, 1, 2, 3].map((c) => (c === 3 ? 255 : (x * 31 + y * 29 + x * y * 3 + c * 67) % 256))
    );
    const reference = {
      art: {
        2: [
          [0, 67, 134], [124, 186, 2], [51, 115, 183], [61, 141, 206],
          [61, 149, 203], [85, 172, 218],
        ],
        4: [
          [1, 68, 136], [124, 191, 2], [60, 127, 182], [45, 129, 193],
          [39, 137, 211], [39, 145, 231], [40, 127, 189], [49, 131, 203],
          [58, 142, 224], [61, 156, 249], [30, 128, 203], [54, 132, 219],
          [70, 146, 238], [77, 166, 252], [33, 135, 229], [59, 140, 247],
          [78, 155, 252], [90, 177, 252],
        ],
      },
      photo: {
        2: [
          [0, 67, 134], [124, 191, 2], [60, 115, 176], [73, 135, 211],
          [75, 143, 216], [93, 156, 228],
        ],
        4: [
          [0, 67, 134], [124, 188, 2], [70, 103, 174], [59, 113, 183],
          [57, 121, 192], [67, 130, 206], [58, 113, 183], [64, 124, 194],
          [72, 134, 205], [80, 142, 220], [59, 125, 195], [74, 138, 206],
          [86, 149, 215], [95, 158, 222], [72, 140, 212], [87, 153, 224],
          [100, 165, 225], [112, 176, 214],
        ],
      },
    };
    const width = sample.width * scale;
    const indices = [0, width * sample.height * scale - 1];
    for (let y = 0; y < scale; y++) {
      for (let x = 0; x < scale; x++) indices.push((3 * scale + y) * width + 6 * scale + x);
    }
    for (const mode of ['art', 'photo'] as const) {
      const result = render(mode, scale, 192, sample);
      indices.forEach((p, i) => {
        for (let c = 0; c < 3; c++) {
          expect(Math.abs(result[p * 4 + c] - reference[mode][scale][i][c])).toBeLessThanOrEqual(2);
        }
      });
    }
  });

  it.each(SCALES)('routes %i× through the native heads and keeps packed alpha within the MRT surfaces', (scale) => {
    const routes = { 2: [2], 3: [4], 4: [4], 8: [4, 2], 16: [4, 4] };
    const calls: number[] = [];
    const side = maxTileForScale(scale);
    const source = fixture(side, side, (x, y) => [42, 110, 23, x < y ? 0 : 255]);
    const trace: Convolve = (pixels, width, height, factor) => {
      if (!calls.length) expect(width).toBe(side + 2 * cnnSourceHalo(scale));
      expect(width).toBeLessThanOrEqual(SIDE);
      expect(height).toBe(2 * width);
      expect(height).toBeLessThanOrEqual(2 * SIDE);
      expect(pixels.length).toBe(width * height * 4);
      calls.push(factor);
      return new Float32Array((width - 2 * RADIUS) * (height - 2 * RADIUS) * 3 * factor ** 2);
    };
    const tiles = [...upscale(source, 'art', scale, trace)];
    expect(tiles).toHaveLength(1);
    expect(tiles[0].data.at(-1)).toBe(255);
    expect(tiles[0].data.at(3 - 4 * side * scale)).toBe(0);
    expect(calls).toEqual(routes[scale]);
  });

  it.each([2, 4] as const)('allows only bounded two-sided stroke recovery at native %i×', (scale) => {
    const side = 2 * RADIUS + 1;
    const pixels = new Float32Array(side * side * 4).fill(1);
    const p = (side * RADIUS + RADIUS) * 4;
    const residual: Convolve = () => new Float32Array(3 * scale ** 2).fill(-2);
    pixels[p] = 0.5;
    const dark = reconstructNative(pixels, side, side, scale, residual);
    expect(dark[0]).toBeCloseTo(0.5 - 0.5 * 0.35);
    expect(dark[1]).toBe(1);
    pixels[p - 4] = pixels[p - side * 4] = 0.5;
    const flatSide = reconstructNative(pixels, side, side, scale, residual);
    expect(flatSide[0]).toBe(0.5);
  });

  for (const mode of MODES) {
    it.each(SCALES)(
      `${mode} %i×: tiled and single-pass reconstruction differ by at most 1 LSB`,
      (scale) => {
        const full = render(mode, scale);
        const tiled = render(mode, scale, 4);
        let max = 0;
        for (let i = 0; i < full.length; i++) max = Math.max(max, Math.abs(full[i]! - tiled[i]!));
        expect(max).toBeLessThanOrEqual(1);
      }
    );

    it(`${mode} preserves constant color, including subpixel phases and corners`, () => {
      const color = [43, 108, 225, 255];
      const out = render(mode, 8, 4, fixture(4, 3, () => color));
      expect(out.every((v, i) => v === color[i % 4])).toBe(true);
    });

    it(`${mode} does not ring outside the edge envelope or expose hidden RGB`, () => {
      const edge = render(
        mode,
        2,
        8,
        fixture(8, 2, (x) => Array(3).fill(x < 4 ? 39 : 201).concat(255))
      );
      expect(edge.every((v, i) => i % 4 === 3 || (v >= 39 && v <= 201))).toBe(true);
      const pixels = render(
        mode,
        3,
        8,
        fixture(5, 2, (x) => (x === 0 ? [255, 0, 0, 255] : [0, 255, 255, 0]))
      );
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3]! > 0) expect([...pixels.subarray(i, i + 3)]).toEqual([255, 0, 0]);
      }
    });
  }

  it.each(SCALES)('keeps transparent icon coverage seam-free at %i× without hidden color bleed', (scale) => {
    const icon = fixture(5, 3, (x, y) => (x + y < 4 ? [255, 0, 0, 255] : [0, 255, 255, 0]));
    const full = render('art', scale, 5, icon);
    const tiled = render('art', scale, 3, icon);
    let max = 0, partial = false;
    for (let i = 0; i < full.length; i += 4) {
      for (let c = 0; c < 4; c++) max = Math.max(max, Math.abs(full[i + c] - tiled[i + c]));
      if (full[i + 3] > 0 && full[i + 3] < 255) partial = true;
      if (full[i + 1] || full[i + 2]) throw new Error('Transparent cyan leaked into the red foreground');
    }
    expect(max).toBeLessThanOrEqual(1);
    expect(partial).toBe(true);
  });

  it('encodes multi-strip lossless PNG streams bit-accurately via CompressionStream(deflate)', async () => {
    const w = 19;
    const h = 11;
    const src = fixture(w, h, (x, y) => [
      (x * 17 + y * 5) & 0xff,
      (x * 9 + y * 31) & 0xff,
      (255 - x * 11) & 0xff,
      y % 3 === 0 ? 128 : 255,
    ]);

    const writer = createStreamingPngWriter(w, h);
    const rowBytes = w * 4;
    await writer.writeStrip(src.data.subarray(0, 4 * rowBytes), 4);
    await writer.writeStrip(src.data.subarray(4 * rowBytes, 9 * rowBytes), 5);
    await writer.writeStrip(src.data.subarray(9 * rowBytes, 11 * rowBytes), 2);
    const blob = await writer.finish();

    expect(blob.type).toBe('image/png');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    // Extract and concatenate all IDAT chunks, inflate RFC 1950 zlib stream, and unfilter Sub(1) scanlines
    const dv = new DataView(bytes.buffer);
    const idatChunks: Uint8Array[] = [];
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const len = dv.getUint32(pos, false);
      const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
      const payload = bytes.subarray(pos + 8, pos + 8 + len);
      if (type === 'IDAT') idatChunks.push(payload);
      pos += 12 + len;
      if (type === 'IEND') break;
    }

    const compressed = Buffer.concat(idatChunks);
    const inflated = zlib.inflateSync(compressed);
    const stride = 1 + rowBytes;
    expect(inflated.length).toBe(h * stride);

    const decoded = new Uint8ClampedArray(w * h * 4);
    for (let r = 0; r < h; r++) {
      expect(inflated[r * stride]).toBe(1); // Sub filter byte
      for (let i = 0; i < rowBytes; i++) {
        const left = i >= 4 ? decoded[r * rowBytes + i - 4]! : 0;
        decoded[r * rowBytes + i] = (inflated[r * stride + 1 + i]! + left) & 0xff;
      }
    }
    expect([...decoded]).toEqual([...src.data]);
  });

  it('replicates pixel art up to 16× exactly and stops on generator cancellation', () => {
    const src = fixture(2, 1, (x) => (x ? [50, 42, 0, 48] : [127, 10, 33, 255]));
    const result = render('pixel', 16, 1, src);
    expect(result.length).toBe(2 * 16 * 16 * 4);
    expect([...result.subarray(0, 4)]).toEqual([127, 10, 33, 255]);
    expect([...result.subarray(16 * 4, 16 * 4 + 4)]).toEqual([50, 42, 0, 48]);

    const job = upscale(input, 'photo', 2, models.photo, 6);
    expect(job.next().done).toBe(false);
    job.return(undefined);
    expect(job.next().done).toBe(true);
  });
});
