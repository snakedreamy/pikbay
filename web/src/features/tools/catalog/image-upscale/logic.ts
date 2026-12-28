import { double, RADIUS, type Convolve } from './cnn';
import { reduceToTriple, spatial, SPATIAL_HALO } from './spatial';

export const MODES = ['art', 'photo', 'spatial', 'pixel'] as const;
export const SCALES = [2, 3, 4] as const;
export type Mode = typeof MODES[number];
export type Scale = typeof SCALES[number];
export type Raster = { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
export type Tile = Raster & { x: number; y: number };
export const MAX_BYTES = 128 * 1024 * 1024;
export const MAX_SIDE = 12_288;
export const MAX_PIXELS = 64_000_000;
export const TILE = 192;

/** Checked before canvas allocation and inside the worker entry point to reject malformed buffers or unsafe scales. */
export function fits(width: number, height: number, scale: Scale): boolean {
  return SCALES.includes(scale) && [width, height].every((v) => Number.isInteger(v) && v > 0 && v * scale <= MAX_SIDE)
    && width * height * scale * scale <= MAX_PIXELS;
}

/** Sniffs magic bytes for supported bitmap formats rather than trusting caller-supplied MIME types or extensions. */
export function rasterType(header: Uint8Array): string | undefined {
  const tag = String.fromCharCode(...header.subarray(0, 12));
  if (tag.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (tag.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (tag.startsWith('RIFF') && tag.slice(8) === 'WEBP') return 'image/webp';
}

function padded(src: Raster, x: number, y: number, width: number, height: number, halo: number) {
  const pixels = new Float32Array(width * height * 4);
  let dest = 0;
  for (let j = 0; j < height; j++) {
    const row = Math.min(src.height - 1, Math.max(0, y + j - halo)) * src.width;
    for (let i = 0; i < width; i++) {
      const p = (row + Math.min(src.width - 1, Math.max(0, x + i - halo))) * 4;
      const alpha = src.data[p + 3] / 255;
      for (let c = 0; c < 3; c++) pixels[dest++] = src.data[p + c] * alpha / 255;
      pixels[dest++] = alpha;
    }
  }
  return pixels;
}

function reconstruct(src: Raster, x: number, y: number, w: number, h: number, scale: Scale, convolve?: Convolve) {
  // Each valid 8-layer pass consumes 8 border pixels; pass-2 maps to 4 source pixels, plus 1 for 3× Lanczos-3 downsampling.
  const halo = !convolve ? SPATIAL_HALO : RADIUS + (scale === 2 ? 0 : RADIUS / 2) + (scale === 3 ? 1 : 0);
  const width = w + halo * 2, height = h + halo * 2;
  const input = padded(src, x, y, width, height, halo);
  if (!convolve) return spatial(input, width, height, scale);
  const first = double(input, width, height, convolve);
  if (scale === 2) return first;
  const second = double(first, (width - 2 * RADIUS) * 2, (height - 2 * RADIUS) * 2, convolve);
  return scale === 3 ? reduceToTriple(second, w, h) : second;
}

/** Yields tile-by-tile RGBA buffers ready for canvas putImageData without retaining full-frame float intermediates. */
export function* upscale(src: Raster, mode: Mode, scale: Scale, convolve?: Convolve, tileSize = TILE): Generator<Tile> {
  if (!fits(src.width, src.height, scale) || src.data.length !== src.width * src.height * 4
      || !MODES.includes(mode) || !Number.isInteger(tileSize) || tileSize < 1 || tileSize > TILE
      || (mode === 'art' || mode === 'photo') !== Boolean(convolve)) {
    throw new RangeError('Invalid upscale request');
  }
  for (let y = 0; y < src.height; y += tileSize) {
    for (let x = 0; x < src.width; x += tileSize) {
      const w = Math.min(tileSize, src.width - x), h = Math.min(tileSize, src.height - y);
      const width = w * scale, height = h * scale;
      const data = new Uint8ClampedArray(width * height * 4);
      if (mode === 'pixel') {
        const from = new Uint32Array(src.data.buffer, src.data.byteOffset, src.data.length / 4);
        const to = new Uint32Array(data.buffer);
        for (let j = 0; j < height; j++) {
          const row = (y + Math.floor(j / scale)) * src.width + x;
          for (let i = 0; i < width; i++) to[j * width + i] = from[row + Math.floor(i / scale)];
        }
      } else {
        const pixels = reconstruct(src, x, y, w, h, scale, convolve);
        for (let i = 0; i < pixels.length; i += 4) {
          const a = pixels[i + 3];
          data[i + 3] = a * 255;
          if (data[i + 3]) {
            for (let c = 0; c < 3; c++) data[i + c] = pixels[i + c] * 255 / a;
          }
        }
      }
      yield { x: x * scale, y: y * scale, width, height, data };
    }
  }
}
