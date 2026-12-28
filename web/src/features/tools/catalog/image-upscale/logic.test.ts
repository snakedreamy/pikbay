import { describe, expect, it } from 'vitest';
import { cpuConvolution, decodeModel } from './cnn';
import { fits, MAX_BYTES, MODES, rasterType, SCALES, upscale, type Mode, type Scale } from './logic';
import { weights } from './weights';

function fixture(width: number, height: number, color: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(color(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

const input = fixture(13, 9, (x, y) => [0, 1, 2, 3].map(c => c === 3 ? 255 : (x * 31 + y * 29 + x * y * 3 + c * 67) % 256));
const models = { art: cpuConvolution(decodeModel(weights.art)), photo: cpuConvolution(decodeModel(weights.photo)) };

function render(mode: Mode, scale: Scale, tileSize = 192, source = input) {
  const data = new Uint8ClampedArray(source.width * source.height * scale * scale * 4);
  const model = mode === 'art' || mode === 'photo' ? models[mode] : undefined;
  let written = 0;
  for (const tile of upscale(source, mode, scale, model, tileSize)) {
    const row = tile.width * 4;
    for (let y = 0; y < tile.height; y++) {
      data.set(tile.data.subarray(y * row, (y + 1) * row), ((tile.y + y) * source.width * scale + tile.x) * 4);
      written += row;
    }
  }
  expect(written).toBe(data.length);
  return data;
}

describe('image-upscale', () => {
  it('enforces file, side and area limits before allocating an output', () => {
    expect(MAX_BYTES).toBe(134217728);
    expect(fits(6144, 1, 2)).toBe(true);
    expect(fits(1, 4097, 3)).toBe(false);
    expect(fits(2000, 2000, 4)).toBe(true);
    expect(fits(2000, 2001, 4)).toBe(false);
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

  it('matches the original unfused FP32 checkpoints at both borders and all shuffle phases', () => {
    const reference = {
      art: [[0, 68, 135], [9, 79, 140], [76, 144, 231], [207, 35, 82], [155, 206, 59], [105, 188, 217], [124, 191, 2]],
      photo: [[0, 67, 134], [10, 77, 144], [70, 141, 226], [219, 33, 82], [164, 212, 58], [109, 180, 222], [124, 186, 2]],
    };
    for (const mode of ['art', 'photo'] as const) {
      const result = render(mode, 2);
      [0, 27, 106, 188, 223, 356, 467].forEach((p, i) => {
        for (let c = 0; c < 3; c++) expect(Math.abs(result[p * 4 + c] - reference[mode][i][c])).toBeLessThanOrEqual(1);
      });
    }
  });

  for (const mode of MODES) {
    it.each(SCALES)(`${mode} %i×: tiled and single-pass reconstruction differ by at most 1 LSB`, scale => {
      const full = render(mode, scale);
      const tiled = render(mode, scale, 7);
      let max = 0;
      for (let i = 0; i < full.length; i++) max = Math.max(max, Math.abs(full[i] - tiled[i]));
      expect(max).toBeLessThanOrEqual(1);
    });

    it(`${mode} preserves constant color, including subpixel phases and corners`, () => {
      const color = [43, 108, 225, 255];
      const out = render(mode, 4, 8, fixture(5, 3, () => color));
      expect(out.every((v, i) => v === color[i % 4])).toBe(true);
    });

    it(`${mode} does not ring outside the edge envelope or expose hidden RGB`, () => {
      const edge = render(mode, 2, 8, fixture(8, 2, x => Array(3).fill(x < 4 ? 39 : 201).concat(255)));
      expect(edge.every((v, i) => i % 4 === 3 || (v >= 39 && v <= 201))).toBe(true);
      const pixels = render(mode, 3, 8, fixture(5, 2, x => x === 0 ? [255, 0, 0, 255] : [0, 255, 255, 0]));
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] > 0) expect([...pixels.subarray(i, i + 3)]).toEqual([255, 0, 0]);
      }
    });
  }

  it('replicates pixel art exactly and stops on generator cancellation', () => {
    const src = fixture(2, 1, x => x ? [50, 42, 0, 48] : [127, 10, 33, 255]);
    const result = render('pixel', 3, 1, src);
    expect([...result]).toEqual(Array.from({ length: 18 }, (_, i) => i % 6 < 3 ? [127, 10, 33, 255] : [50, 42, 0, 48]).flat());
    const job = upscale(input, 'photo', 2, models.photo, 6);
    expect(job.next().done).toBe(false);
    job.return(undefined);
    expect(job.next().done).toBe(true);
  });
});
